export interface BounceInfo {
  uid: number;
  failedRecipient: string;
  smtpCode: string;
  hard: boolean;
  subject: string;
  date?: Date;
  snippet: string;
}

export interface OptOutInfo {
  uid: number;
  from: string;
  subject: string;
  date?: Date;
  matchedPhrase: string;
}

// 5.x.x = permanent (hard). 4.x.x = transient (soft, retryable).
const ENHANCED = /\b([245])\.(\d{1,3})\.(\d{1,3})\b/;
const BASIC = /\b([245]\d{2})\b/;

const RECIPIENT_PATTERNS = [
  /final-recipient:\s*rfc822;\s*([^\s<>]+@[^\s<>]+)/i,
  /original-recipient:\s*rfc822;\s*([^\s<>]+@[^\s<>]+)/i,
  /(?:failed|undelivered|not delivered) (?:to|recipient)[:\s]+<?([^\s<>]+@[^\s<>]+)>?/i,
  /<([^\s<>]+@[^\s<>]+)>:?\s*(?:host|550|551|553|554)/i,
];

const OPT_OUT_PHRASES = [
  "unsubscribe",
  "remove me",
  "take me off",
  "opt out",
  "opt-out",
  "not interested",
  "stop emailing",
  "stop contacting",
  "do not contact",
  "don't contact me",
];

const DSN_SENDERS = [
  "mailer-daemon",
  "postmaster",
  "mail delivery",
  "no-reply",
];

const DSN_SUBJECTS = [
  "undeliverable",
  "delivery status notification",
  "delivery failure",
  "returned mail",
  "mail delivery failed",
  "failure notice",
  "delivery incomplete",
];

/**
 * Parse bounce (DSN) messages and detect opt-out replies.
 *
 * Reading the mailbox is EmailService's job; this class is pure parsing so it
 * stays easy to reason about and test.
 */
export class BounceService {
  isBounceMessage(from: string, subject: string): boolean {
    const f = (from ?? "").toLowerCase();
    const s = (subject ?? "").toLowerCase();
    return (
      DSN_SENDERS.some((d) => f.includes(d)) ||
      DSN_SUBJECTS.some((d) => s.includes(d))
    );
  }

  parseBounce(
    uid: number,
    subject: string,
    body: string,
    date?: Date
  ): BounceInfo | null {
    let failedRecipient = "";

    for (const pattern of RECIPIENT_PATTERNS) {
      const m = body.match(pattern);
      if (m?.[1]) {
        failedRecipient = m[1].replace(/[<>,;]/g, "").toLowerCase();
        break;
      }
    }

    if (!failedRecipient) return null;

    let smtpCode = "";
    let hard = false;

    const enhanced = body.match(ENHANCED);
    if (enhanced) {
      smtpCode = enhanced[0];
      hard = enhanced[1] === "5";
    } else {
      const basic = body.match(BASIC);
      if (basic) {
        smtpCode = basic[1];
        hard = basic[1].startsWith("5");
      }
    }

    return {
      uid,
      failedRecipient,
      smtpCode: smtpCode || "unknown",
      hard,
      subject,
      date,
      snippet: body.replace(/\s+/g, " ").slice(0, 300),
    };
  }

  detectOptOut(
    uid: number,
    from: string,
    subject: string,
    body: string,
    date?: Date
  ): OptOutInfo | null {
    // Only look at the top of the reply, so quoted footers of our own
    // emails don't trigger a false positive.
    const head = body.split(/^\s*(?:>|On .+wrote:)/m)[0] ?? body;
    const haystack = `${subject}\n${head}`.toLowerCase();

    for (const phrase of OPT_OUT_PHRASES) {
      if (haystack.includes(phrase)) {
        return { uid, from, subject, date, matchedPhrase: phrase };
      }
    }

    return null;
  }
}

export const bounces = new BounceService();
