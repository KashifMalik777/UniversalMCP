import { promises as dns } from "node:dns";

export interface ValidationResult {
  email: string;
  valid: boolean;
  syntaxOk: boolean;
  mxOk: boolean;
  mxHosts: string[];
  hunter?: { status: string; score?: number };
  reason?: string;
}

// Deliberately pragmatic, not RFC-exhaustive.
const SYNTAX = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

/**
 * Pre-send validation: reject bad addresses before they ever hit SMTP,
 * so we don't burn sender reputation on guaranteed bounces.
 */
export class ValidationService {
  async validate(email: string): Promise<ValidationResult> {
    const addr = email.trim().toLowerCase();

    const result: ValidationResult = {
      email: addr,
      valid: false,
      syntaxOk: false,
      mxOk: false,
      mxHosts: [],
    };

    if (!SYNTAX.test(addr)) {
      result.reason = "Invalid email syntax";
      return result;
    }
    result.syntaxOk = true;

    const domain = addr.split("@")[1];

    try {
      const mx = await dns.resolveMx(domain);
      if (mx.length > 0) {
        result.mxOk = true;
        result.mxHosts = mx
          .sort((a, b) => a.priority - b.priority)
          .map((m) => m.exchange);
      } else {
        result.reason = `Domain ${domain} has no MX records`;
      }
    } catch (err) {
      result.reason = `MX lookup failed for ${domain}: ${
        err instanceof Error ? err.message : String(err)
      }`;
      return result;
    }

    // Optional deeper verification via Hunter, if a key is configured.
    if (process.env.HUNTER_API_KEY) {
      try {
        const res = await fetch(
          `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(
            addr
          )}&api_key=${process.env.HUNTER_API_KEY}`
        );
        if (res.ok) {
          const body = (await res.json()) as {
            data?: { status?: string; score?: number };
          };
          if (body.data?.status) {
            result.hunter = {
              status: body.data.status,
              score: body.data.score,
            };
            if (["undeliverable", "disposable"].includes(body.data.status)) {
              result.reason = `Hunter marked address as ${body.data.status}`;
              return result;
            }
          }
        }
      } catch (err) {
        // Hunter is best-effort; never block a send because it was down.
        console.error("Hunter verification failed (ignored):", err);
      }
    }

    result.valid = result.syntaxOk && result.mxOk;
    return result;
  }

  /** Validate every address in a comma-separated list. */
  async validateList(recipients: string): Promise<ValidationResult[]> {
    const out: ValidationResult[] = [];

    for (const raw of recipients.split(",").map((a) => a.trim())) {
      if (!raw) continue;
      const bare = raw.includes("<")
        ? raw.slice(raw.indexOf("<") + 1, raw.indexOf(">"))
        : raw;
      out.push(await this.validate(bare));
    }

    return out;
  }
}

export const validation = new ValidationService();
