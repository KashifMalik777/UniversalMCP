import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer, { Transporter } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";

export interface SendOptions {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  cc?: string;
  bcc?: string;
}

export interface SearchOptions {
  from?: string;
  subject?: string;
  keyword?: string;
  unread?: boolean;
  limit?: number;
  mailbox?: string;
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
   * display name (e.g. "Kashif — Perplexion Media") instead of a bare address.
   */
  private fromField(): string | { name: string; address: string } {
    const name = process.env.FROM_NAME;
    const address = process.env.EMAIL!;
    return name ? { name, address } : address;
  }

  async listInbox(limit = 10) {
    const client = this.createClient();

    try {
      await client.connect();

      const lock = await client.getMailboxLock("INBOX");

      try {
        const messages = [];

        for await (const msg of client.fetch("1:*", {
          envelope: true,
          uid: true,
        })) {
          messages.push({
            uid: msg.uid,
            from: msg.envelope?.from?.[0]?.address ?? "",
            subject: msg.envelope?.subject ?? "",
            date: msg.envelope?.date,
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

  async readEmail(uid: number) {
    const client = this.createClient();

    try {
      await client.connect();

      const lock = await client.getMailboxLock("INBOX");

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
   * Send a new email via SMTP. Supports plain text and/or HTML bodies.
   */
  async sendEmail(options: SendOptions) {
    const transport = this.createTransport();

    try {
      const info = await transport.sendMail({
        from: this.fromField(),
        to: options.to,
        cc: options.cc,
        bcc: options.bcc,
        subject: options.subject,
        text: options.text,
        html: options.html,
      });

      return {
        messageId: info.messageId,
        accepted: info.accepted,
        rejected: info.rejected,
        response: info.response,
      };
    } finally {
      transport.close();
    }
  }

  /**
   * Reply to an existing email, preserving conversation threading
   * (In-Reply-To / References) and prefixing the subject with "Re:".
   */
  async replyEmail(
    uid: number,
    body: string,
    options: { html?: boolean; replyAll?: boolean } = {}
  ) {
    const original = await this.readEmail(uid);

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

    const transport = this.createTransport();

    try {
      const info = await transport.sendMail({
        from: this.fromField(),
        to: original.from,
        cc,
        subject,
        text: options.html ? undefined : body,
        html: options.html ? body : undefined,
        inReplyTo: original.messageId || undefined,
        references: references || undefined,
      });

      return {
        messageId: info.messageId,
        accepted: info.accepted,
        rejected: info.rejected,
        response: info.response,
        subject,
        to: original.from,
      };
    } finally {
      transport.close();
    }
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
   * Compose an RFC 822 message and store it in the Drafts mailbox with the
   * \\Draft flag so the user can review it in their mail client before sending.
   */
  async saveDraft(options: SendOptions) {
    const composer = new MailComposer({
      from: this.fromField(),
      to: options.to,
      cc: options.cc,
      bcc: options.bcc,
      subject: options.subject,
      text: options.text,
      html: options.html,
    });

    const raw: Buffer = await new Promise((resolve, reject) => {
      composer.compile().build((err: Error | null, message: Buffer) => {
        if (err) reject(err);
        else resolve(message);
      });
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

  /**
   * Mark a message as read (adds the \\Seen flag).
   */
  async markRead(uid: number, mailbox = "INBOX") {
    return this.setSeen(uid, true, mailbox);
  }

  /**
   * Mark a message as unread (removes the \\Seen flag).
   */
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

        return { uid, seen, updated: ok };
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
}

export const emailService = new EmailService();
