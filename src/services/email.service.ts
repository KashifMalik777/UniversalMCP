import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer, { Transporter } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { randomUUID } from "node:crypto";
import { sendLog, SendLogEntry } from "./send-log.service.js";

export interface SendOptions {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  cc?: string;
  bcc?: string;
  idempotencyKey?: string;
}

export interface SearchOptions {
  from?: string;
  subject?: string;
  keyword?: string;
  unread?: boolean;
  limit?: number;
  mailbox?: string;
}

export interface SendResult {
  duplicate: boolean;
  messageId: string;
  accepted: string[];
  rejected: string[];
  response: string;
  savedToSent: boolean;
  sentMailbox?: string;
  sentCopyError?: string;
  idempotencyKey: string;
  subject: string;
  to: string;
  previous?: SendLogEntry;
}

export class EmailService {
  private createClient() {
    return new ImapFlow({
      host: process.env.IMAP_HOST!,
      port: Number(process.env.IMAP_PORT),
      secure: true,

      auth: {
        user: process.env.EMAIL!,
        pass: process.env.EMAIL_PASSWORD!,
      },

      logger: false,
    });
  }

  private createTransport(): Transporter {
    const port = Number(process.env.SMTP_PORT ?? 465);

    return nodemailer.createTransport({
      host: process.env.SMTP_HOST!,
      port,
      // Port 465 uses implicit TLS; 587/25 use STARTTLS.
      secure: port === 465,

      auth: {
        user: process.env.SMTP_USER || process.env.EMAIL!,
        pass: process.env.SMTP_PASSWORD || process.env.EMAIL_PASSWORD!,
      },
    });
  }

  private formatAddresses(addresses: any): string {
    if (!addresses) return "";

    if (Array.isArray(addresses)) {
      return addresses
        .flatMap((group: any) => group.value ?? [])
        .map((addr: any) => addr.address)
        .filter(Boolean)
        .join(", ");
    }

    return (addresses.value ?? [])
      .map((addr: any) => addr.address)
      .filter(Boolean)
      .join(", ");
  }

  /**
   * Normalise the References header into a single space-delimited string.
   * mailparser can return this as a string or an array of strings.
   */
  private normalizeReferences(references: unknown): string {
    if (!references) return "";
    if (Array.isArray(references)) return references.filter(Boolean).join(" ");
    return String(references);
  }

  /**
   * Build the From field. When FROM_NAME is set, mail clients show a friendly
   * display name (e.g. "Kashif Malik") instead of a bare address.
   */
  private fromField(): string | { name: string; address: string } {
    const name = process.env.FROM_NAME;
    const address = process.env.EMAIL!;
    return name ? { name, address } : address;
  }

  private splitAddresses(value?: string): string[] {
    if (!value) return [];
    return value
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean);
  }

  private newMessageId(): string {
    const domain = (process.env.EMAIL ?? "localhost").split("@")[1] ?? "localhost";
    return `<${randomUUID()}@${domain}>`;
  }

  /**
   * Compile the message to raw MIME bytes ONCE. We then hand the exact same
   * bytes to SMTP and to the IMAP "Sent" append, so the stored copy is
   * byte-identical to what the recipient received.
   */
  private async buildRaw(options: {
    to: string;
    subject: string;
    text?: string;
    html?: string;
    cc?: string;
    bcc?: string;
    messageId: string;
    inReplyTo?: string;
    references?: string;
  }): Promise<Buffer> {
    const composer = new MailComposer({
      from: this.fromField(),
      to: options.to,
      cc: options.cc,
      bcc: options.bcc,
      subject: options.subject,
      text: options.text,
      html: options.html,
      messageId: options.messageId,
      inReplyTo: options.inReplyTo,
      references: options.references,
    });

    return new Promise<Buffer>((resolve, reject) => {
      composer.compile().build((err: Error | null, message: Buffer) => {
        if (err) reject(err);
        else resolve(message);
      });
    });
  }

  /**
   * Locate a mailbox path by its IMAP special-use flag (e.g. "\\Drafts",
   * "\\Sent"). Returns null if the server exposes no such mailbox.
   */
  private async findMailboxBySpecialUse(
    client: ImapFlow,
    specialUse: string
  ): Promise<string | null> {
    const list = await client.list();

    for (const box of list) {
      if (box.specialUse === specialUse) {
        return box.path;
      }
    }

    return null;
  }

  /**
   * Store a copy of an outgoing message in the Sent folder, flagged \\Seen.
   * Without this there is no record on the mail server of anything we send.
   */
  private async appendToSent(
    raw: Buffer
  ): Promise<{ mailbox: string; uid?: number }> {
    const client = this.createClient();

    try {
      await client.connect();

      const path =
        (await this.findMailboxBySpecialUse(client, "\\Sent")) ?? "Sent";

      const result = await client.append(path, raw, ["\\Seen"]);

      return {
        mailbox: path,
        uid: result && typeof result === "object" ? result.uid : undefined,
      };
    } finally {
      try {
        await client.logout();
      } catch {}
    }
  }

  /**
   * Shared send pipeline: idempotency guard → SMTP → Sent copy → send log.
   */
  private async dispatch(params: {
    to: string;
    subject: string;
    text?: string;
    html?: string;
    cc?: string;
    bcc?: string;
    inReplyTo?: string;
    references?: string;
    idempotencyKey?: string;
  }): Promise<SendResult> {
    const key = sendLog.buildKey(
      params.to,
      params.subject,
      params.idempotencyKey
    );

    // 1. Refuse a duplicate send inside the window.
    const previous = await sendLog.findRecentSend(key);
    if (previous) {
      await sendLog.record({
        timestamp: new Date().toISOString(),
        status: "duplicate_blocked",
        to: params.to,
        cc: params.cc,
        bcc: params.bcc,
        subject: params.subject,
        idempotencyKey: key,
        detail: `Blocked: already sent at ${previous.timestamp}`,
      });

      return {
        duplicate: true,
        messageId: previous.messageId ?? "",
        accepted: previous.accepted ?? [],
        rejected: previous.rejected ?? [],
        response: previous.smtpResponse ?? "",
        savedToSent: previous.savedToSent ?? false,
        idempotencyKey: key,
        subject: params.subject,
        to: params.to,
        previous,
      };
    }

    const messageId = this.newMessageId();
    const raw = await this.buildRaw({ ...params, messageId });

    const envelopeTo = [
      ...this.splitAddresses(params.to),
      ...this.splitAddresses(params.cc),
      ...this.splitAddresses(params.bcc),
    ];

    const transport = this.createTransport();

    try {
      // 2. Send the exact raw bytes.
      const info = await transport.sendMail({
        envelope: { from: process.env.EMAIL!, to: envelopeTo },
        raw,
      });

      // 3. Save a copy to Sent. A failure here must NOT fail the send —
      //    the mail is already gone — but it is recorded loudly.
      let savedToSent = false;
      let sentMailbox: string | undefined;
      let sentCopyError: string | undefined;

      try {
        const appended = await this.appendToSent(raw);
        savedToSent = true;
        sentMailbox = appended.mailbox;
      } catch (err) {
        sentCopyError = err instanceof Error ? err.message : String(err);
        console.error("Sent-copy append failed:", sentCopyError);
      }

      // 4. Record it in our own log.
      await sendLog.record({
        timestamp: new Date().toISOString(),
        status: "sent",
        to: params.to,
        cc: params.cc,
        bcc: params.bcc,
        subject: params.subject,
        messageId,
        smtpResponse: info.response,
        accepted: (info.accepted ?? []).map(String),
        rejected: (info.rejected ?? []).map(String),
        idempotencyKey: key,
        savedToSent,
        sentCopyError,
      });

      return {
        duplicate: false,
        messageId,
        accepted: (info.accepted ?? []).map(String),
        rejected: (info.rejected ?? []).map(String),
        response: info.response,
        savedToSent,
        sentMailbox,
        sentCopyError,
        idempotencyKey: key,
        subject: params.subject,
        to: params.to,
      };
    } catch (error) {
      await sendLog.record({
        timestamp: new Date().toISOString(),
        status: "failed",
        to: params.to,
        cc: params.cc,
        bcc: params.bcc,
        subject: params.subject,
        messageId,
        idempotencyKey: key,
        detail: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      transport.close();
    }
  }

  /**
   * List the most recent messages in a mailbox (INBOX by default).
   */
  async listInbox(limit = 10, mailbox = "INBOX") {
    const client = this.createClient();

    try {
      await client.connect();

      const lock = await client.getMailboxLock(mailbox);

      try {
        const messages = [];

        for await (const msg of client.fetch("1:*", {
          envelope: true,
          uid: true,
          flags: true,
        })) {
          messages.push({
            uid: msg.uid,
            from: msg.envelope?.from?.[0]?.address ?? "",
            to: msg.envelope?.to?.[0]?.address ?? "",
            subject: msg.envelope?.subject ?? "",
            date: msg.envelope?.date,
            unread: !(msg.flags?.has("\\Seen") ?? false),
          });
        }

        return messages.slice(-limit).reverse();
      } finally {
        lock.release();
      }
    } finally {
      try {
        await client.logout();
      } catch {}
    }
  }

  async readEmail(uid: number, mailbox = "INBOX") {
    const client = this.createClient();

    try {
      await client.connect();

      const lock = await client.getMailboxLock(mailbox);

      try {
        const message = await client.fetchOne(
          uid.toString(),
          {
            uid: true,
            envelope: true,
            source: true,
            flags: true,
          },
          { uid: true }
        );

        if (!message || !message.source) {
          return null;
        }

        const parsed = await simpleParser(message.source);

        return {
          uid: message.uid,
          mailbox,
          from: this.formatAddresses(parsed.from),
          to: this.formatAddresses(parsed.to),
          cc: this.formatAddresses(parsed.cc),
          subject: parsed.subject ?? "",
          date: parsed.date,
          text: parsed.text ?? "",
          html: typeof parsed.html === "string" ? parsed.html : "",
          unread: !(message.flags?.has("\\Seen") ?? false),
          messageId: parsed.messageId ?? "",
          inReplyTo: parsed.inReplyTo ?? "",
          references: parsed.references ?? [],
        };
      } finally {
        lock.release();
      }
    } finally {
      try {
        await client.logout();
      } catch {}
    }
  }

  /**
   * Search a mailbox by sender, subject, free-text keyword and/or unread state.
   * Any combination of criteria may be supplied; with none, the most recent
   * messages are returned. Newest results come first.
   */
  async searchEmails(options: SearchOptions) {
    const { from, subject, keyword, unread, mailbox = "INBOX" } = options;
    const limit = options.limit ?? 20;

    const client = this.createClient();

    try {
      await client.connect();

      const lock = await client.getMailboxLock(mailbox);

      try {
        const query: Record<string, unknown> = {};

        if (from) query.from = from;
        if (subject) query.subject = subject;
        if (keyword) query.body = keyword;
        if (unread) query.seen = false;

        if (Object.keys(query).length === 0) query.all = true;

        const uids = await client.search(query, { uid: true });

        if (!uids || uids.length === 0) {
          return [];
        }

        // Take the most recent matches (highest UIDs) and cap to the limit.
        const selected = uids.slice(-limit);

        const messages = [];

        for await (const msg of client.fetch(
          selected,
          { envelope: true, uid: true, flags: true },
          { uid: true }
        )) {
          messages.push({
            uid: msg.uid,
            from: msg.envelope?.from?.[0]?.address ?? "",
            to: msg.envelope?.to?.[0]?.address ?? "",
            subject: msg.envelope?.subject ?? "",
            date: msg.envelope?.date,
            unread: !(msg.flags?.has("\\Seen") ?? false),
          });
        }

        return messages.reverse();
      } finally {
        lock.release();
      }
    } finally {
      try {
        await client.logout();
      } catch {}
    }
  }

  /**
   * Send a new email: idempotency-guarded, saved to Sent, and logged.
   */
  async sendEmail(options: SendOptions): Promise<SendResult> {
    return this.dispatch({
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
      cc: options.cc,
      bcc: options.bcc,
      idempotencyKey: options.idempotencyKey,
    });
  }

  /**
   * Reply to an existing email, preserving conversation threading
   * (In-Reply-To / References) and prefixing the subject with "Re:".
   */
  async replyEmail(
    uid: number,
    body: string,
    options: {
      html?: boolean;
      replyAll?: boolean;
      mailbox?: string;
      idempotencyKey?: string;
    } = {}
  ): Promise<SendResult | null> {
    const original = await this.readEmail(uid, options.mailbox ?? "INBOX");

    if (!original) {
      return null;
    }

    const subject = /^re:/i.test(original.subject)
      ? original.subject
      : `Re: ${original.subject}`;

    const references = [
      this.normalizeReferences(original.references),
      original.messageId,
    ]
      .filter(Boolean)
      .join(" ")
      .trim();

    // Reply to the original sender; when replyAll is set, also copy the
    // original recipients and Cc list (minus our own address).
    const self = (process.env.EMAIL ?? "").toLowerCase();
    let cc: string | undefined;

    if (options.replyAll) {
      cc = [original.to, original.cc]
        .filter(Boolean)
        .join(", ")
        .split(",")
        .map((a) => a.trim())
        .filter((a) => a && a.toLowerCase() !== self)
        .join(", ");
      if (!cc) cc = undefined;
    }

    return this.dispatch({
      to: original.from,
      subject,
      text: options.html ? undefined : body,
      html: options.html ? body : undefined,
      cc,
      inReplyTo: original.messageId || undefined,
      references: references || undefined,
      idempotencyKey: options.idempotencyKey,
    });
  }

  /**
   * Compose an RFC 822 message and store it in the Drafts mailbox with the
   * \\Draft flag so the user can review it before sending.
   */
  async saveDraft(options: SendOptions) {
    const raw = await this.buildRaw({
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
      cc: options.cc,
      bcc: options.bcc,
      messageId: this.newMessageId(),
    });

    const client = this.createClient();

    try {
      await client.connect();

      const draftsPath =
        (await this.findMailboxBySpecialUse(client, "\\Drafts")) ?? "Drafts";

      const result = await client.append(draftsPath, raw, ["\\Draft"]);

      return {
        mailbox: draftsPath,
        uid: result && typeof result === "object" ? result.uid : undefined,
        subject: options.subject,
        to: options.to,
      };
    } finally {
      try {
        await client.logout();
      } catch {}
    }
  }

  async markRead(uid: number, mailbox = "INBOX") {
    return this.setSeen(uid, true, mailbox);
  }

  async markUnread(uid: number, mailbox = "INBOX") {
    return this.setSeen(uid, false, mailbox);
  }

  private async setSeen(uid: number, seen: boolean, mailbox: string) {
    const client = this.createClient();

    try {
      await client.connect();

      const lock = await client.getMailboxLock(mailbox);

      try {
        const ok = seen
          ? await client.messageFlagsAdd(uid.toString(), ["\\Seen"], {
              uid: true,
            })
          : await client.messageFlagsRemove(uid.toString(), ["\\Seen"], {
              uid: true,
            });

        return { uid, seen, updated: ok, mailbox };
      } finally {
        lock.release();
      }
    } finally {
      try {
        await client.logout();
      } catch {}
    }
  }

  /**
   * List all mailboxes/folders on the account with any special-use flags.
   */
  async listFolders() {
    const client = this.createClient();

    try {
      await client.connect();

      const list = await client.list();

      return list.map((box) => ({
        path: box.path,
        name: box.name,
        specialUse: box.specialUse ?? "",
        subscribed: box.subscribed ?? false,
      }));
    } finally {
      try {
        await client.logout();
      } catch {}
    }
  }

  /**
   * Verify SMTP auth, IMAP auth and folder listing in one call.
   */
  async healthCheck() {
    const result = {
      imap: { ok: false, detail: "", folders: 0 },
      smtp: { ok: false, detail: "" },
    };

    try {
      const folders = await this.listFolders();
      result.imap = { ok: true, detail: "connected", folders: folders.length };
    } catch (err) {
      result.imap.detail = err instanceof Error ? err.message : String(err);
    }

    const transport = this.createTransport();
    try {
      await transport.verify();
      result.smtp = { ok: true, detail: "authenticated" };
    } catch (err) {
      result.smtp.detail = err instanceof Error ? err.message : String(err);
    } finally {
      transport.close();
    }

    return result;
  }
}

export const emailService = new EmailService();
