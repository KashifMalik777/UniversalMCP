import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { sendLog } from "./send-log.service.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export interface QueuedSend {
  id: string;
  sendAt: string; // ISO
  status: "pending" | "processing" | "sent" | "failed" | "cancelled";
  createdAt: string;
  claimedAt?: string; // ISO — set when a worker claims it
  attempts: number;
  lastError?: string;
  messageId?: string;
  payload: {
    to: string;
    subject: string;
    text?: string;
    html?: string;
    cc?: string;
    bcc?: string;
    replyTo?: string;
    idempotencyKey?: string;
  };
}

/**
 * Local scheduled-send queue + sending-rate governor.
 *
 * The queue lives on disk so a restart never loses scheduled mail, and it
 * removes any dependence on an external scheduler that can silently pause.
 *
 * Concurrency safety (fixes the 2026-07-28 duplicate-send bug):
 *   - single-flight: only ONE tick runs at a time (self-scheduling setTimeout
 *     + `running` flag), so overlapping ticks can't both drain the queue;
 *   - atomic claim: an item is flipped `pending -> processing` and persisted
 *     BEFORE its SMTP send, so no second worker (or post-restart worker) can
 *     pick up the same row;
 *   - the send log's idempotency guard remains the final backstop.
 */
export class QueueService {
  private readonly file: string;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastSendAt = 0;

  constructor() {
    this.file =
      process.env.SEND_QUEUE_PATH ??
      resolve(__dirname, "../../data/send-queue.json");
  }

  get path(): string {
    return this.file;
  }

  // Serializes read-modify-write on the queue file so concurrent claims can
  // never both grab the same row (the atomic-claim requirement).
  private chain: Promise<unknown> = Promise.resolve();
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async readQueue(): Promise<QueuedSend[]> {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) as QueuedSend[];
    } catch {
      return [];
    }
  }

  private async writeQueue(items: QueuedSend[]): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(items, null, 2), "utf8");
  }

  async enqueue(
    sendAt: Date,
    payload: QueuedSend["payload"]
  ): Promise<QueuedSend> {
    const item: QueuedSend = {
      id: randomUUID(),
      sendAt: sendAt.toISOString(),
      status: "pending",
      createdAt: new Date().toISOString(),
      attempts: 0,
      payload,
    };

    await this.locked(async () => {
      const items = await this.readQueue();
      items.push(item);
      await this.writeQueue(items);
    });

    return item;
  }

  async list(status?: QueuedSend["status"]): Promise<QueuedSend[]> {
    const items = await this.readQueue();
    return status ? items.filter((i) => i.status === status) : items;
  }

  async cancel(id: string): Promise<boolean> {
    return this.locked(async () => {
      const items = await this.readQueue();
      const item = items.find((i) => i.id === id);
      if (!item || item.status !== "pending") return false;

      item.status = "cancelled";
      await this.writeQueue(items);
      return true;
    });
  }

  private async update(item: QueuedSend): Promise<void> {
    await this.locked(async () => {
      const items = await this.readQueue();
      const idx = items.findIndex((i) => i.id === item.id);
      if (idx >= 0) {
        items[idx] = item;
        await this.writeQueue(items);
      }
    });
  }

  /**
   * Atomically claim the next due, pending item: flip it to `processing` and
   * persist before returning it. Because the whole tick is single-flighted,
   * this read-modify-write is never interleaved with another claimer.
   */
  private async claimNextDue(): Promise<QueuedSend | null> {
    return this.locked(async () => {
      const items = await this.readQueue();
      const now = Date.now();

      const item = items.find(
        (i) => i.status === "pending" && new Date(i.sendAt).getTime() <= now
      );
      if (!item) return null;

      item.status = "processing";
      item.claimedAt = new Date().toISOString();
      await this.writeQueue(items);

      // Return a copy so callers can't mutate the row outside the lock.
      return { ...item };
    });
  }

  /**
   * Recover items stuck in `processing` (e.g. a crash mid-send). To avoid ever
   * re-sending a message that may have already gone out, stale rows are marked
   * `failed` for human review rather than silently retried.
   */
  private async reclaimStale(): Promise<void> {
    const staleMs =
      Number(process.env.QUEUE_STALE_MINUTES ?? 10) * 60 * 1000;

    await this.locked(async () => {
      const items = await this.readQueue();
      let changed = false;

      for (const item of items) {
        if (item.status !== "processing") continue;
        const claimed = item.claimedAt ? new Date(item.claimedAt).getTime() : 0;
        if (Date.now() - claimed > staleMs) {
          item.status = "failed";
          item.lastError = "Stale in processing — marked failed for review (possible crash mid-send).";
          changed = true;
        }
      }

      if (changed) await this.writeQueue(items);
    });
  }

  async sentToday(): Promise<number> {
    const today = new Date().toISOString().slice(0, 10);
    const entries = await sendLog.readAll();
    return entries.filter(
      (e) => e.status === "sent" && e.timestamp.slice(0, 10) === today
    ).length;
  }

  async checkDailyCap(): Promise<{ allowed: boolean; sent: number; cap: number }> {
    const cap = Number(process.env.DAILY_SEND_CAP ?? 30);
    const sent = await this.sentToday();
    return { allowed: sent < cap, sent, cap };
  }

  checkSendWindow(timezone?: string): {
    inWindow: boolean;
    localHour: number;
    timezone: string;
    enforced: boolean;
  } {
    const tz = timezone || process.env.SEND_WINDOW_TZ || "Asia/Kolkata";
    const startH = Number(process.env.SEND_WINDOW_START ?? 8);
    const endH = Number(process.env.SEND_WINDOW_END ?? 18);
    const enforced = process.env.SEND_WINDOW_ENFORCE === "true";

    let localHour: number;
    try {
      localHour = Number(
        new Intl.DateTimeFormat("en-GB", {
          hour: "numeric",
          hour12: false,
          timeZone: tz,
        }).format(new Date())
      );
    } catch {
      localHour = new Date().getHours();
    }

    return {
      inWindow: localHour >= startH && localHour < endH,
      localHour,
      timezone: tz,
      enforced,
    };
  }

  private throttleMs(): number {
    const min = Number(process.env.THROTTLE_MIN_SECONDS ?? 30);
    const max = Number(process.env.THROTTLE_MAX_SECONDS ?? 90);
    return (min + Math.random() * Math.max(0, max - min)) * 1000;
  }

  /** Drain all currently-due items, one atomic claim at a time. */
  async processDue(
    sender: (payload: QueuedSend["payload"]) => Promise<{ messageId: string }>
  ): Promise<void> {
    await this.reclaimStale();

    let item: QueuedSend | null;
    while ((item = await this.claimNextDue())) {
      // Daily cap: release the claim back to pending and stop for now.
      const cap = await this.checkDailyCap();
      if (!cap.allowed) {
        item.status = "pending";
        item.claimedAt = undefined;
        await this.update(item);
        console.error(`[queue] daily cap reached (${cap.sent}/${cap.cap}); deferring`);
        return;
      }

      // Throttle gap between sends.
      const gap = this.throttleMs();
      const since = Date.now() - this.lastSendAt;
      if (this.lastSendAt && since < gap) {
        await new Promise((r) => setTimeout(r, gap - since));
      }

      item.attempts += 1;

      try {
        const res = await sender(item.payload);
        item.status = "sent";
        item.messageId = res.messageId;
        item.claimedAt = undefined;
        this.lastSendAt = Date.now();
        console.error(`[queue] sent ${item.id} -> ${item.payload.to}`);
      } catch (err) {
        item.lastError = err instanceof Error ? err.message : String(err);
        if (item.attempts >= 3) {
          item.status = "failed";
          console.error(`[queue] permanently failed ${item.id}: ${item.lastError}`);
        } else {
          // Back to pending for a later retry.
          item.status = "pending";
          item.claimedAt = undefined;
          console.error(`[queue] attempt ${item.attempts} failed for ${item.id}: ${item.lastError}`);
        }
      }

      await this.update(item);
    }
  }

  /**
   * Start the background worker. Self-scheduling setTimeout + `running` flag
   * guarantees only one tick executes at a time — no overlapping drains.
   */
  start(
    sender: (payload: QueuedSend["payload"]) => Promise<{ messageId: string }>
  ) {
    if (this.timer) return;

    const intervalMs = Number(process.env.QUEUE_POLL_SECONDS ?? 30) * 1000;

    const tick = async () => {
      if (this.running) {
        // A previous tick is still draining; skip this one entirely.
        this.timer = setTimeout(tick, intervalMs);
        this.timer.unref?.();
        return;
      }

      this.running = true;
      try {
        await this.processDue(sender);
      } catch (err) {
        console.error("[queue] worker error:", err);
      } finally {
        this.running = false;
        this.timer = setTimeout(tick, intervalMs);
        this.timer.unref?.();
      }
    };

    this.timer = setTimeout(tick, intervalMs);
    this.timer.unref?.();
    console.error(`[queue] worker started (single-flight, poll every ${intervalMs / 1000}s)`);
  }

  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

export const queue = new QueueService();
