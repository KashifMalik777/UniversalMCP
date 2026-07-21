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
  status: "pending" | "sent" | "failed" | "cancelled";
  createdAt: string;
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
 */
export class QueueService {
  private readonly file: string;
  private timer: NodeJS.Timeout | null = null;
  private lastSendAt = 0;

  constructor() {
    this.file =
      process.env.SEND_QUEUE_PATH ??
      resolve(__dirname, "../../data/send-queue.json");
  }

  get path(): string {
    return this.file;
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

    const items = await this.readQueue();
    items.push(item);
    await this.writeQueue(items);

    return item;
  }

  async list(status?: QueuedSend["status"]): Promise<QueuedSend[]> {
    const items = await this.readQueue();
    return status ? items.filter((i) => i.status === status) : items;
  }

  async cancel(id: string): Promise<boolean> {
    const items = await this.readQueue();
    const item = items.find((i) => i.id === id);
    if (!item || item.status !== "pending") return false;

    item.status = "cancelled";
    await this.writeQueue(items);
    return true;
  }

  private async update(item: QueuedSend): Promise<void> {
    const items = await this.readQueue();
    const idx = items.findIndex((i) => i.id === item.id);
    if (idx >= 0) {
      items[idx] = item;
      await this.writeQueue(items);
    }
  }

  /** How many emails were successfully sent today (UTC day). */
  async sentToday(): Promise<number> {
    const today = new Date().toISOString().slice(0, 10);
    const entries = await sendLog.readAll();
    return entries.filter(
      (e) => e.status === "sent" && e.timestamp.slice(0, 10) === today
    ).length;
  }

  /** Enforce the configured daily cap. Throws nothing; returns a verdict. */
  async checkDailyCap(): Promise<{
    allowed: boolean;
    sent: number;
    cap: number;
  }> {
    const cap = Number(process.env.DAILY_SEND_CAP ?? 30);
    const sent = await this.sentToday();
    return { allowed: sent < cap, sent, cap };
  }

  /**
   * Recipient-timezone send window (default 08:00–18:00).
   * Returns whether we're inside the window and a human explanation.
   */
  checkSendWindow(timezone?: string): {
    inWindow: boolean;
    localHour: number;
    timezone: string;
    enforced: boolean;
  } {
    const tz =
      timezone || process.env.SEND_WINDOW_TZ || "Asia/Kolkata";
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

  /** Random 30–90s gap used between queued sends to look human. */
  private throttleMs(): number {
    const min = Number(process.env.THROTTLE_MIN_SECONDS ?? 30);
    const max = Number(process.env.THROTTLE_MAX_SECONDS ?? 90);
    return (min + Math.random() * Math.max(0, max - min)) * 1000;
  }

  /**
   * Start the background worker. Called only by the HTTP transport, which is
   * the long-lived process under pm2.
   */
  start(sender: (payload: QueuedSend["payload"]) => Promise<{ messageId: string }>) {
    if (this.timer) return;

    const intervalMs = Number(process.env.QUEUE_POLL_SECONDS ?? 30) * 1000;

    this.timer = setInterval(async () => {
      try {
        const items = await this.readQueue();
        const now = Date.now();

        const due = items.filter(
          (i) => i.status === "pending" && new Date(i.sendAt).getTime() <= now
        );
        if (due.length === 0) return;

        for (const item of due) {
          // Respect the daily cap.
          const cap = await this.checkDailyCap();
          if (!cap.allowed) {
            console.error(
              `[queue] daily cap reached (${cap.sent}/${cap.cap}); deferring`
            );
            return;
          }

          // Respect the throttle gap between sends.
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
            this.lastSendAt = Date.now();
            console.error(`[queue] sent ${item.id} -> ${item.payload.to}`);
          } catch (err) {
            item.lastError = err instanceof Error ? err.message : String(err);
            if (item.attempts >= 3) {
              item.status = "failed";
              console.error(`[queue] permanently failed ${item.id}: ${item.lastError}`);
            } else {
              console.error(`[queue] attempt ${item.attempts} failed for ${item.id}: ${item.lastError}`);
            }
          }

          await this.update(item);
        }
      } catch (err) {
        console.error("[queue] worker error:", err);
      }
    }, intervalMs);

    // Don't hold the process open purely for the timer.
    this.timer.unref?.();
    console.error(
      `[queue] worker started (poll every ${intervalMs / 1000}s)`
    );
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const queue = new QueueService();
