import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export type SuppressionReason =
  | "hard_bounce"
  | "opt_out"
  | "complaint"
  | "manual";

export interface SuppressionEntry {
  email: string;
  reason: SuppressionReason;
  detail?: string;
  timestamp: string;
}

/**
 * Permanent do-not-email list.
 *
 * Every hard bounce and opt-out lands here automatically, and every send is
 * checked against it. This is what stops us re-emailing dead addresses.
 */
export class SuppressionService {
  private readonly file: string;
  private cache: Map<string, SuppressionEntry> | null = null;

  constructor() {
    this.file =
      process.env.SUPPRESSION_PATH ??
      resolve(__dirname, "../../data/suppression.jsonl");
  }

  get path(): string {
    return this.file;
  }

  private norm(email: string): string {
    return email.trim().toLowerCase();
  }

  private async load(): Promise<Map<string, SuppressionEntry>> {
    if (this.cache) return this.cache;

    const map = new Map<string, SuppressionEntry>();

    try {
      const raw = await readFile(this.file, "utf8");
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as SuppressionEntry;
          map.set(this.norm(entry.email), entry);
        } catch {
          // skip malformed line
        }
      }
    } catch {
      // no file yet
    }

    this.cache = map;
    return map;
  }

  async add(
    email: string,
    reason: SuppressionReason,
    detail?: string
  ): Promise<SuppressionEntry> {
    const entry: SuppressionEntry = {
      email: this.norm(email),
      reason,
      detail,
      timestamp: new Date().toISOString(),
    };

    const map = await this.load();
    map.set(entry.email, entry);

    await mkdir(dirname(this.file), { recursive: true });
    await appendFile(this.file, JSON.stringify(entry) + "\n", "utf8");

    return entry;
  }

  /** Returns the suppression entry if this address is blocked, else null. */
  async check(email: string): Promise<SuppressionEntry | null> {
    const map = await this.load();
    return map.get(this.norm(email)) ?? null;
  }

  /** Check a comma-separated recipient string; returns all blocked matches. */
  async checkList(recipients: string): Promise<SuppressionEntry[]> {
    const blocked: SuppressionEntry[] = [];

    for (const addr of recipients.split(",").map((a) => a.trim())) {
      if (!addr) continue;
      const bare = addr.includes("<")
        ? addr.slice(addr.indexOf("<") + 1, addr.indexOf(">"))
        : addr;
      const hit = await this.check(bare);
      if (hit) blocked.push(hit);
    }

    return blocked;
  }

  async list(): Promise<SuppressionEntry[]> {
    const map = await this.load();
    return [...map.values()].sort((a, b) =>
      a.timestamp < b.timestamp ? 1 : -1
    );
  }

  /** Remove an address (writes a tombstone and drops it from cache). */
  async remove(email: string): Promise<boolean> {
    const map = await this.load();
    const key = this.norm(email);
    if (!map.has(key)) return false;

    map.delete(key);

    // Rewrite the file without this entry.
    const remaining = [...map.values()]
      .map((e) => JSON.stringify(e))
      .join("\n");
    await mkdir(dirname(this.file), { recursive: true });
    const { writeFile } = await import("node:fs/promises");
    await writeFile(this.file, remaining ? remaining + "\n" : "", "utf8");

    return true;
  }
}

export const suppression = new SuppressionService();
