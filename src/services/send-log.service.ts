import { appendFile, mkdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export type SendStatus = "sent" | "failed" | "duplicate_blocked";

export interface SendLogEntry {
  timestamp: string;
  status: SendStatus;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  messageId?: string;
  smtpResponse?: string;
  accepted?: string[];
  rejected?: string[];
  idempotencyKey: string;
  savedToSent?: boolean;
  sentCopyError?: string;
  errorCode?: string;
  detail?: string;
}

/**
 * Append-only record of every outgoing send attempt.
 *
 * This is our own source of truth, independent of the mail server: if the
 * IMAP "Sent" copy fails, or the provider hides something, the log still
 * shows exactly what we tried to send and what the server said.
 *
 * It also backs idempotency — we refuse to re-send the same key twice.
 */
export class SendLogService {
  private readonly file: string;

  constructor() {
    this.file =
      process.env.SEND_LOG_PATH ??
      resolve(__dirname, "../../data/send-log.jsonl");
  }

  get path(): string {
    return this.file;
  }

  /**
   * Deterministic key for a send. If the caller supplies no explicit key we
   * hash recipient + subject + calendar day, so an accidental repeat of the
   * same message on the same day is caught.
   */
  buildKey(
    to: string,
    subject: string,
    explicit?: string,
    now: Date = new Date()
  ): string {
    if (explicit && explicit.trim()) return explicit.trim();

    const day = now.toISOString().slice(0, 10); // YYYY-MM-DD
    return createHash("sha256")
      .update(`${to.trim().toLowerCase()}|${subject.trim()}|${day}`)
      .digest("hex")
      .slice(0, 32);
  }

  async record(entry: SendLogEntry): Promise<void> {
    try {
      await mkdir(dirname(this.file), { recursive: true });
      await appendFile(this.file, JSON.stringify(entry) + "\n", "utf8");
    } catch (err) {
      // Logging must never break a send; surface on stderr instead.
      console.error("send-log write failed:", err);
    }
  }

  async readAll(): Promise<SendLogEntry[]> {
    try {
      const raw = await readFile(this.file, "utf8");
      return raw
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => {
          try {
            return JSON.parse(line) as SendLogEntry;
          } catch {
            return null;
          }
        })
        .filter((e): e is SendLogEntry => e !== null);
    } catch {
      return []; // no log yet
    }
  }

  /**
   * Find a *successful* send with this key inside the window (default 24h).
   * Used to block duplicate sends.
   */
  async findRecentSend(
    key: string,
    windowHours = Number(process.env.IDEMPOTENCY_WINDOW_HOURS ?? 24)
  ): Promise<SendLogEntry | null> {
    const cutoff = Date.now() - windowHours * 60 * 60 * 1000;
    const entries = await this.readAll();

    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e.idempotencyKey !== key) continue;
      if (e.status !== "sent") continue;
      if (new Date(e.timestamp).getTime() >= cutoff) return e;
    }

    return null;
  }

  /** Most recent entries, newest first — for a future `send_history` tool. */
  async recent(limit = 20): Promise<SendLogEntry[]> {
    const entries = await this.readAll();
    return entries.slice(-limit).reverse();
  }
}

export const sendLog = new SendLogService();
