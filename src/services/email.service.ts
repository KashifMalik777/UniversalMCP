import { ImapFlow } from "imapflow";
import { simpleParser, ParsedMail } from "mailparser";
import nodemailer, { Transporter } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { sendLog, SendLogEntry } from "./send-log.service.js";
import { suppression } from "./suppression.service.js";
import { validation } from "./validation.service.js";
import { bounces, BounceInfo, OptOutInfo } from "./bounce.service.js";
import { queue } from "./queue.service.js";
import { withRetry } from "../util/retry.js";
import { render, findUnfilled } from "../util/template.js";

export interface AttachmentInput {
  filename: string;
  content_base64?: string;
  path?: string;
  contentType?: string;
}

export interface SendOptions {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  cc?: string;
  bcc?: string;
  idempotencyKey?: string;
  replyTo?: string;
  listUnsubscribe?: string;
  attachments?: AttachmentInput[];
  variables?: Record<string, string>;
  dryRun?: boolean;
  skipValidation?: boolean;
  recipientTimezone?: string;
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
  dryRun?: boolean;
  preview?: string;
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
  warnings: string[];
}

/** Thrown for conditions the caller must see as a structured error. */
export class SendBlockedError extends Error {
  constructor(
    public code: string,
    message: string,
    public data: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "SendBlockedError";
  }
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
      secure: port === 465,
      auth: {
        user: process.env.SMTP_USER || process.env.EMAIL!,
        pass: process.env.SMTP_PASSWORD || process.env.EMAIL_PASSWORD!,
      },
    });
  }

  /** Run an operation against a connected IMAP client, with retry. */
  private async withImap<T>(
    fn: (client: ImapFlow) => Promise<T>,
    label = "imap"
  ): Promise<T> {
    return withRetry(async () => {
      const client = this.createClient();
      try {
        await client.connect();
        return await fn(client);
      } finally {
        try {
          await client.logout();
        } catch {}
      }
    }, { label });
  }

  /** Run an operation inside a locked mailbox. */
  private async withMailbox<T>(
    mailbox: string,
    fn: (client: ImapFlow) => Promise<T>
  ): Promise<T> {
    return this.withImap(async (client) => {
      const lock = await client.getMailboxLock(mailbox);
      try {
        return await fn(client);
      } finally {
        lock.release();
      }
    }, `imap:${mailbox}`);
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

  private normalizeReferences(references: unknown): string {
    if (!references) return "";
    if (Array.isArray(references)) return references.filter(Boolean).join(" ");
    return String(references);
  }

  private fromField(): string | { name: string; address: string } {
    const name = process.env.FROM_NAME;
    const address = process.env.EMAIL!;
    return name ? { name, address } : address;
  }

  private splitAddresses(value?: string): string[] {
    if (!value) return [];
    return value.split(",").map((a) => a.trim()).filter(Boolean);
  }

  private newMessageId(): string {
    const domain =
      (process.env.EMAIL ?? "localhost").split("@")[1] ?? "localhost";
    return `<${randomUUID()}@${domain}>`;
  }

  private async buildAttachments(inputs?: AttachmentInput[]) {
    if (!inputs?.length) return undefined;

    return Promise.all(
      inputs.map(async (a) => {
        if (a.content_base64) {
          return {
            filename: a.filename,
            content: Buffer.from(a.content_base64, "base64"),
            contentType: a.contentType,
          };
        }
        if (a.path) {
          return {
            filename: a.filename,
            content: await readFile(a.path),
            contentType: a.contentType,
          };
        }
        throw new SendBlockedError(
          "VALIDATION_ERROR",
          `Attachment "${a.filename}" needs either content_base64 or path.`
        );
      })
    );
  }

  /** Compile the message to raw MIME bytes exactly once. */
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
    replyTo?: string;
    listUnsubscribe?: string;
    attachments?: AttachmentInput[];
  }): Promise<Buffer> {
    const headers: Record<string, string> = {};
    if (options.listUnsubscribe) {
      headers["List-Unsubscribe"] = options.listUnsubscribe.startsWith("<")
        ? options.listUnsubscribe
        : `<${options.listUnsubscribe}>`;
      headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
    }

    const composer = new MailComposer({
      from: this.fromField(),
      to: options.to,
      cc: options.cc,
      bcc: options.bcc,
      replyTo: options.replyTo || process.env.REPLY_TO || undefined,
      subject: options.subject,
      text: options.text,
      html: options.html,
      messageId: options.messageId,
      inReplyTo: options.inReplyTo,
      references: options.references,
      attachments: await this.buildAttachments(options.attachments),
      headers: Object.keys(headers).length ? headers : undefined,
    });

    return new Promise<Buffer>((resolve, reject) => {
      composer.compile().build((err: Error | null, message: Buffer) => {
        if (err) reject(err);
        else resolve(message);
      });
    });
  }

  private async findMailboxBySpecialUse(
    client: ImapFlow,
    specialUse: string
  ): Promise<string | null> {
    const list = await client.list();
    for (const box of list) {
      if (box.specialUse === specialUse) return box.path;
    }
    return null;
  }

  private async appendToSent(
    raw: Buffer
  ): Promise<{ mailbox: string; uid?: number }> {
    return this.withImap(async (client) => {
      const path =
        (await this.findMailboxBySpecialUse(client, "\\Sent")) ?? "Sent";
      const result = await client.append(path, raw, ["\\Seen"]);
      return {
        mailbox: path,
        uid: result && typeof result === "object" ? result.uid : undefined,
      };
    }, "imap:append-sent");
  }

  /**
   * The single send pipeline every outgoing message goes through:
   * template → validation → suppression → cap/window → idempotency →
   * SMTP → Sent copy → send log.
   */
  // In-process per-idempotency-key serializer. Two concurrent dispatches with
  // the same key run strictly one after another, so the second sees the
  // first's committed send-log record instead of racing the "already sent?"
  // check. Combined with the single-flight queue, this makes double-sends
  // impossible in the normal path.
  private static keyTail = new Map<string, Promise<void>>();

  private async withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prior = EmailService.keyTail.get(key) ?? Promise.resolve();
    let resolveMine!: () => void;
    const mine = new Promise<void>((r) => (resolveMine = r));
    const chained = prior.then(() => mine);
    EmailService.keyTail.set(key, chained);

    await prior.catch(() => {});
    try {
      return await fn();
    } finally {
      resolveMine();
      chained.finally(() => {
        if (EmailService.keyTail.get(key) === chained) {
          EmailService.keyTail.delete(key);
        }
      });
    }
  }

  private async dispatch(params: {
    to: string;
    subject: string;
    text?: string;
    html?: string;
    cc?: string;
    bcc?: string;
    inReplyTo?: string;
    references?: string;
    replyTo?: string;
    listUnsubscribe?: string;
    attachments?: AttachmentInput[];
    variables?: Record<string, string>;
    idempotencyKey?: string;
    dryRun?: boolean;
    skipValidation?: boolean;
    recipientTimezone?: string;
  }): Promise<SendResult> {
    const warnings: string[] = [];

    // 1. Template substitution + unfilled-placeholder guard.
    const subject = render(params.subject, params.variables) ?? params.subject;
    const text = render(params.text, params.variables);
    const html = render(params.html, params.variables);

    const unfilled = findUnfilled(subject, text, html);
    if (unfilled.length > 0) {
      throw new SendBlockedError(
        "UNFILLED_PLACEHOLDER",
        `Refusing to send: unfilled placeholders remain: ${unfilled
          .map((u) => `{{${u}}}`)
          .join(", ")}`,
        { unfilled }
      );
    }

    // 2. Suppression list — never email a suppressed address.
    const allRecipients = [params.to, params.cc, params.bcc]
      .filter(Boolean)
      .join(", ");
    const blocked = await suppression.checkList(allRecipients);
    if (blocked.length > 0) {
      throw new SendBlockedError(
        "SUPPRESSED_RECIPIENT",
        `Refusing to send: ${blocked
          .map((b) => `${b.email} (${b.reason})`)
          .join(", ")} on the suppression list.`,
        { suppressed: blocked }
      );
    }

    // 3. Pre-send validation (syntax + MX).
    if (!params.skipValidation && process.env.VALIDATE_BEFORE_SEND !== "false") {
      const results = await validation.validateList(params.to);
      const bad = results.filter((r) => !r.valid);
      if (bad.length > 0) {
        throw new SendBlockedError(
          "INVALID_RECIPIENT",
          `Refusing to send to invalid address(es): ${bad
            .map((b) => `${b.email} — ${b.reason}`)
            .join("; ")}`,
          { invalid: bad }
        );
      }
    }

    // 4. Daily cap.
    const cap = await queue.checkDailyCap();
    if (!cap.allowed) {
      throw new SendBlockedError(
        "DAILY_CAP_REACHED",
        `Daily send cap reached (${cap.sent}/${cap.cap}). Raise DAILY_SEND_CAP or schedule for tomorrow.`,
        { sent: cap.sent, cap: cap.cap }
      );
    }

    // 5. Send-window guard (warn by default, block if enforced).
    const window = queue.checkSendWindow(params.recipientTimezone);
    if (!window.inWindow) {
      const msg = `Outside send window: local time ${window.localHour}:00 in ${window.timezone}.`;
      if (window.enforced) {
        throw new SendBlockedError("OUTSIDE_SEND_WINDOW", msg, window);
      }
      warnings.push(msg);
    }

    // 6. Idempotency (serialized per key so the check-then-write can't race).
    const key = sendLog.buildKey(params.to, subject, params.idempotencyKey);

    return this.withKeyLock(key, async (): Promise<SendResult> => {
    const previous = await sendLog.findRecentSend(key);

    // Optional per-recipient cooldown (belt-and-suspenders; off by default).
    const cooldownMin = Number(process.env.RECIPIENT_COOLDOWN_MINUTES ?? 0);
    if (!previous && cooldownMin > 0) {
      const cutoff = Date.now() - cooldownMin * 60 * 1000;
      const recent = (await sendLog.readAll()).filter(
        (e) =>
          e.status === "sent" &&
          e.to.trim().toLowerCase() === params.to.trim().toLowerCase() &&
          new Date(e.timestamp).getTime() >= cutoff
      );
      if (recent.length > 0) {
        throw new SendBlockedError(
          "RECIPIENT_COOLDOWN",
          `Refusing to send: already emailed ${params.to} within the last ${cooldownMin} min.`,
          { last_sent: recent[recent.length - 1].timestamp }
        );
      }
    }
    if (previous) {
      await sendLog.record({
        timestamp: new Date().toISOString(),
        status: "duplicate_blocked",
        to: params.to,
        cc: params.cc,
        bcc: params.bcc,
        subject,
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
        subject,
        to: params.to,
        previous,
        warnings,
      };
    }

    const messageId = this.newMessageId();
    const raw = await this.buildRaw({
      ...params,
      subject,
      text,
      html,
      messageId,
    });

    // 7. Dry run — show exactly what would go out, send nothing.
    if (params.dryRun) {
      return {
        duplicate: false,
        dryRun: true,
        preview: raw.toString("utf8").slice(0, 4000),
        messageId,
        accepted: [],
        rejected: [],
        response: "DRY RUN — nothing was sent",
        savedToSent: false,
        idempotencyKey: key,
        subject,
        to: params.to,
        warnings,
      };
    }

    const envelopeTo = [
      ...this.splitAddresses(params.to),
      ...this.splitAddresses(params.cc),
      ...this.splitAddresses(params.bcc),
    ];

    const transport = this.createTransport();

    try {
      const info = await withRetry(
        () =>
          transport.sendMail({
            envelope: { from: process.env.EMAIL!, to: envelopeTo },
            raw,
          }),
        { label: "smtp:send" }
      );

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

      await sendLog.record({
        timestamp: new Date().toISOString(),
        status: "sent",
        to: params.to,
        cc: params.cc,
        bcc: params.bcc,
        subject,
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
        subject,
        to: params.to,
        warnings,
      };
    } catch (error) {
      await sendLog.record({
        timestamp: new Date().toISOString(),
        status: "failed",
        to: params.to,
        cc: params.cc,
        bcc: params.bcc,
        subject,
        messageId,
        idempotencyKey: key,
        detail: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      transport.close();
    }
    });
  }

  // ---------- Reading ----------

  async listInbox(limit = 10, mailbox = "INBOX") {
    return this.withMailbox(mailbox, async (client) => {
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
    });
  }

  async readEmail(uid: number, mailbox = "INBOX") {
    return this.withMailbox(mailbox, async (client) => {
      const message = await client.fetchOne(
        uid.toString(),
        { uid: true, envelope: true, source: true, flags: true },
        { uid: true }
      );

      if (!message || !message.source) return null;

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
        attachments: (parsed.attachments ?? []).map((a, i) => ({
          index: i,
          filename: a.filename ?? `attachment-${i}`,
          contentType: a.contentType,
          size: a.size,
        })),
      };
    });
  }

  async searchEmails(options: SearchOptions) {
    const { from, subject, keyword, unread, mailbox = "INBOX" } = options;
    const limit = options.limit ?? 20;

    return this.withMailbox(mailbox, async (client) => {
      const query: Record<string, unknown> = {};

      if (from) query.from = from;
      if (subject) query.subject = subject;
      if (keyword) query.body = keyword;
      if (unread) query.seen = false;
      if (Object.keys(query).length === 0) query.all = true;

      const uids = await client.search(query, { uid: true });
      if (!uids || uids.length === 0) return [];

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
    });
  }

  /** Pull a whole conversation rather than a single message. */
  async getThread(uid: number, mailbox = "INBOX") {
    const seed = await this.readEmail(uid, mailbox);
    if (!seed) return null;

    const base = seed.subject.replace(/^((re|fwd?|fw)\s*:\s*)+/i, "").trim();

    const related = await this.searchEmails({
      subject: base,
      mailbox,
      limit: 50,
    });

    // Also look in Sent so our own replies appear in the thread.
    let sent: Awaited<ReturnType<typeof this.searchEmails>> = [];
    try {
      sent = await this.searchEmails({ subject: base, mailbox: "Sent", limit: 50 });
    } catch {
      // Sent may not exist / be searchable; ignore.
    }

    const combined = [
      ...related.map((m) => ({ ...m, mailbox })),
      ...sent.map((m) => ({ ...m, mailbox: "Sent" })),
    ].sort((a, b) => {
      const at = a.date ? new Date(a.date).getTime() : 0;
      const bt = b.date ? new Date(b.date).getTime() : 0;
      return at - bt;
    });

    return { baseSubject: base, count: combined.length, messages: combined };
  }

  async listAttachments(uid: number, mailbox = "INBOX") {
    const email = await this.readEmail(uid, mailbox);
    return email?.attachments ?? [];
  }

  /** Download one attachment; optionally write it to disk on the server. */
  async downloadAttachment(
    uid: number,
    index: number,
    mailbox = "INBOX",
    savePath?: string
  ) {
    return this.withMailbox(mailbox, async (client) => {
      const message = await client.fetchOne(
        uid.toString(),
        { uid: true, source: true },
        { uid: true }
      );
      if (!message || !message.source) return null;

      const parsed: ParsedMail = await simpleParser(message.source);
      const att = parsed.attachments?.[index];
      if (!att) return null;

      if (savePath) {
        await writeFile(savePath, att.content);
      }

      return {
        filename: att.filename ?? `attachment-${index}`,
        contentType: att.contentType,
        size: att.size,
        savedTo: savePath,
        contentBase64: savePath
          ? undefined
          : att.content.toString("base64").slice(0, 2_000_000),
      };
    });
  }

  // ---------- Sending ----------

  async sendEmail(options: SendOptions): Promise<SendResult> {
    return this.dispatch({ ...options });
  }

  async replyEmail(
    uid: number,
    body: string,
    options: {
      html?: boolean;
      replyAll?: boolean;
      mailbox?: string;
      idempotencyKey?: string;
      variables?: Record<string, string>;
      dryRun?: boolean;
      attachments?: AttachmentInput[];
    } = {}
  ): Promise<SendResult | null> {
    const original = await this.readEmail(uid, options.mailbox ?? "INBOX");
    if (!original) return null;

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
      variables: options.variables,
      dryRun: options.dryRun,
      attachments: options.attachments,
    });
  }

  async saveDraft(options: SendOptions) {
    const raw = await this.buildRaw({
      to: options.to,
      subject: render(options.subject, options.variables) ?? options.subject,
      text: render(options.text, options.variables),
      html: render(options.html, options.variables),
      cc: options.cc,
      bcc: options.bcc,
      replyTo: options.replyTo,
      listUnsubscribe: options.listUnsubscribe,
      attachments: options.attachments,
      messageId: this.newMessageId(),
    });

    return this.withImap(async (client) => {
      const draftsPath =
        (await this.findMailboxBySpecialUse(client, "\\Drafts")) ?? "Drafts";
      const result = await client.append(draftsPath, raw, ["\\Draft"]);

      return {
        mailbox: draftsPath,
        uid: result && typeof result === "object" ? result.uid : undefined,
        subject: options.subject,
        to: options.to,
      };
    }, "imap:append-draft");
  }

  /** Send an existing draft, then remove it from Drafts. */
  async sendDraft(uid: number, deleteAfter = true) {
    const draftsPath = await this.withImap(
      async (client) =>
        (await this.findMailboxBySpecialUse(client, "\\Drafts")) ?? "Drafts",
      "imap:find-drafts"
    );

    const draft = await this.readEmail(uid, draftsPath);
    if (!draft) return null;

    if (!draft.to) {
      throw new SendBlockedError(
        "VALIDATION_ERROR",
        `Draft UID ${uid} has no recipient.`
      );
    }

    const result = await this.dispatch({
      to: draft.to,
      subject: draft.subject,
      text: draft.text || undefined,
      html: draft.html || undefined,
      cc: draft.cc || undefined,
    });

    let deleted = false;
    if (deleteAfter && !result.duplicate) {
      try {
        await this.deleteEmail(uid, draftsPath);
        deleted = true;
      } catch (err) {
        console.error("Failed to delete draft after send:", err);
      }
    }

    return { ...result, draftUid: uid, draftDeleted: deleted, draftsPath };
  }

  /** Queue a send for later. Backed by disk, survives restarts. */
  async scheduleSend(sendAt: Date, options: SendOptions) {
    if (Number.isNaN(sendAt.getTime())) {
      throw new SendBlockedError("VALIDATION_ERROR", "Invalid send_at date.");
    }
    if (sendAt.getTime() < Date.now() - 60_000) {
      throw new SendBlockedError(
        "VALIDATION_ERROR",
        `send_at (${sendAt.toISOString()}) is in the past.`
      );
    }

    // Fail fast on suppressed recipients rather than at delivery time.
    const blocked = await suppression.checkList(options.to);
    if (blocked.length > 0) {
      throw new SendBlockedError(
        "SUPPRESSED_RECIPIENT",
        `Cannot schedule: ${blocked.map((b) => b.email).join(", ")} suppressed.`,
        { suppressed: blocked }
      );
    }

    return queue.enqueue(sendAt, {
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
      cc: options.cc,
      bcc: options.bcc,
      replyTo: options.replyTo,
      idempotencyKey: options.idempotencyKey,
    });
  }

  // ---------- Mailbox management ----------

  async markRead(uid: number, mailbox = "INBOX") {
    return this.setSeen(uid, true, mailbox);
  }

  async markUnread(uid: number, mailbox = "INBOX") {
    return this.setSeen(uid, false, mailbox);
  }

  private async setSeen(uid: number, seen: boolean, mailbox: string) {
    return this.withMailbox(mailbox, async (client) => {
      const ok = seen
        ? await client.messageFlagsAdd(uid.toString(), ["\\Seen"], { uid: true })
        : await client.messageFlagsRemove(uid.toString(), ["\\Seen"], {
            uid: true,
          });
      return { uid, seen, updated: ok, mailbox };
    });
  }

  async deleteEmail(uid: number, mailbox = "INBOX") {
    return this.withMailbox(mailbox, async (client) => {
      const ok = await client.messageDelete(uid.toString(), { uid: true });
      return { uid, mailbox, deleted: ok };
    });
  }

  async moveEmail(uid: number, target: string, mailbox = "INBOX") {
    return this.withMailbox(mailbox, async (client) => {
      const res = await client.messageMove(uid.toString(), target, {
        uid: true,
      });
      return { uid, from: mailbox, to: target, moved: Boolean(res) };
    });
  }

  async listFolders() {
    return this.withImap(async (client) => {
      const list = await client.list();
      return list.map((box) => ({
        path: box.path,
        name: box.name,
        specialUse: box.specialUse ?? "",
        subscribed: box.subscribed ?? false,
      }));
    }, "imap:list-folders");
  }

  /**
   * Find and optionally remove duplicate copies in the Sent folder — messages
   * with the same recipient + subject. The earliest copy is always kept.
   * Defaults to a dry run; pass { apply: true } to actually delete.
   */
  async dedupeSent(options: { apply?: boolean } = {}) {
    const apply = options.apply ?? false;

    const sentPath = await this.withImap(
      async (client) =>
        (await this.findMailboxBySpecialUse(client, "\\Sent")) ?? "Sent",
      "imap:find-sent"
    );

    return this.withMailbox(sentPath, async (client) => {
      const groups = new Map<string, { uid: number; date: number; subject: string; to: string }[]>();

      for await (const msg of client.fetch("1:*", { envelope: true, uid: true })) {
        if (!msg.uid) continue;
        const to = (msg.envelope?.to?.[0]?.address ?? "").toLowerCase();
        const subject = msg.envelope?.subject ?? "";
        const key = `${to}|${subject}`;
        const date = msg.envelope?.date ? new Date(msg.envelope.date).getTime() : 0;
        const arr = groups.get(key) ?? [];
        arr.push({ uid: msg.uid, date, subject, to });
        groups.set(key, arr);
      }

      const duplicates: { uid: number; to: string; subject: string }[] = [];

      for (const arr of groups.values()) {
        if (arr.length < 2) continue;
        arr.sort((a, b) => a.date - b.date); // earliest first
        for (const dup of arr.slice(1)) {
          duplicates.push({ uid: dup.uid, to: dup.to, subject: dup.subject });
        }
      }

      let deleted = 0;
      if (apply && duplicates.length) {
        for (const d of duplicates) {
          try {
            await client.messageDelete(d.uid.toString(), { uid: true });
            deleted += 1;
          } catch (err) {
            console.error(`dedupeSent: failed to delete uid ${d.uid}:`, err);
          }
        }
      }

      return {
        mailbox: sentPath,
        applied: apply,
        duplicateCount: duplicates.length,
        deleted,
        duplicates,
      };
    });
  }

  // ---------- Bounces & opt-outs ----------

  /**
   * Scan a mailbox for delivery failures and opt-out replies.
   * Hard bounces and opt-outs are added to the suppression list.
   */
  async scanBouncesAndOptOuts(options: {
    mailbox?: string;
    limit?: number;
    autoSuppress?: boolean;
  } = {}) {
    const mailbox = options.mailbox ?? "INBOX";
    const limit = options.limit ?? 50;
    const autoSuppress = options.autoSuppress ?? true;

    const recent = await this.listInbox(limit, mailbox);

    const found: BounceInfo[] = [];
    const optOuts: OptOutInfo[] = [];
    const suppressed: string[] = [];

    for (const msg of recent) {
      if (!msg.uid) continue;

      const isBounce = bounces.isBounceMessage(msg.from, msg.subject);
      const full = await this.readEmail(msg.uid, mailbox);
      if (!full) continue;

      const body = full.text || full.html || "";

      if (isBounce) {
        const parsed = bounces.parseBounce(
          msg.uid,
          full.subject,
          body,
          full.date ?? undefined
        );
        if (parsed) {
          found.push(parsed);
          if (autoSuppress && parsed.hard) {
            await suppression.add(
              parsed.failedRecipient,
              "hard_bounce",
              `SMTP ${parsed.smtpCode} — ${parsed.subject}`
            );
            suppressed.push(parsed.failedRecipient);
          }
        }
        continue;
      }

      const opt = bounces.detectOptOut(
        msg.uid,
        full.from,
        full.subject,
        body,
        full.date ?? undefined
      );
      if (opt) {
        optOuts.push(opt);
        if (autoSuppress && opt.from) {
          await suppression.add(
            opt.from,
            "opt_out",
            `Matched "${opt.matchedPhrase}" in reply`
          );
          suppressed.push(opt.from);
        }
      }
    }

    return {
      scanned: recent.length,
      mailbox,
      bounces: found,
      optOuts,
      suppressed,
    };
  }

  // ---------- Health ----------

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
