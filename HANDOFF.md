# UniversalMCP — Project Handoff
Version: 2.0
Status: Core Email Roadmap Complete
Last updated: 2026-07-16

---

## Overview

UniversalMCP is a custom MCP (Model Context Protocol) server for Claude Desktop
that gives Claude control over a Titan/GoDaddy (secureserver) business mailbox,
acting as an executive assistant for an Influencer Marketing Agency.

Architecture is unchanged and stable. The rules from v1.0 still apply:
- One tool per file.
- `server.ts` only registers tools (no business logic).
- `EmailService` owns all IMAP/SMTP; no MCP formatting lives in the service.
- Always return complete files.
- Strict TypeScript must compile (`npm run build`) before work is "done".

---

## Registered Tools (10)

| Tool           | Purpose                                                        |
|----------------|----------------------------------------------------------------|
| `ping`         | Health check → "Pong!"                                          |
| `list_emails`  | Latest inbox messages (UID, from, subject, date)               |
| `read_email`   | Full email by UID (headers, body, threading, unread state)     |
| `search_emails`| Search by sender / subject / keyword / unread (any combination)|
| `send_email`   | Send new mail via SMTP (text and/or HTML, CC, BCC)             |
| `reply_email`  | Reply by UID, preserving In-Reply-To / References threading    |
| `draft_email`  | Compose and save to the Drafts folder (does NOT send)          |
| `mark_read`    | Add the \Seen flag to a message                                |
| `mark_unread`  | Remove the \Seen flag from a message                           |
| `list_folders` | List all mailboxes with special-use flags                      |

---

## Roadmap status

- [x] Priority 1 — Search Emails
- [x] Priority 2 — Send Email (SMTP, plain text + HTML)
- [x] Priority 3 — Reply Email (Message-ID / References / In-Reply-To preserved)
- [x] Priority 4 — Draft Email (Claude drafts → user reviews → send)
- [x] Priority 5 — Mark Read
- [x] Priority 6 — Mark Unread
- [x] Priority 7 — Folder Support (list_folders + `mailbox` params on read paths)

The entire core roadmap is complete. Deferred features (attachments, embedded
images, scheduling, calendar, contacts, Titan Premium) remain intentionally out
of scope.

---

## New EmailService methods

`searchEmails`, `sendEmail`, `replyEmail`, `saveDraft`, `markRead`,
`markUnread`, `listFolders`, plus private helpers `createTransport`,
`normalizeReferences`, `findMailboxBySpecialUse`, `setSeen`.

Design notes:
- SMTP uses Nodemailer. A fresh transport is created per send and closed after,
  mirroring the "new client per operation" rule established for ImapFlow.
- `SMTP_USER` / `SMTP_PASSWORD` fall back to `EMAIL` / `EMAIL_PASSWORD`.
- Drafts are located by the `\Drafts` special-use flag, falling back to
  a mailbox literally named "Drafts".
- Reply threading joins the original `References` + `Message-ID` and sets
  `In-Reply-To`; subject is prefixed "Re:" only if not already present.

---

## Environment variables

```
EMAIL=
EMAIL_PASSWORD=
IMAP_HOST=imap.secureserver.net
IMAP_PORT=993
SMTP_HOST=smtpout.secureserver.net
SMTP_PORT=465                 # 465 = implicit TLS; use 587 for STARTTLS
SMTP_USER=                    # optional; defaults to EMAIL
SMTP_PASSWORD=                # optional; defaults to EMAIL_PASSWORD
```

If mail fails to send, the most common cause is the SMTP host/port. For
GoDaddy/secureserver mailboxes, `smtpout.secureserver.net:465` is correct; some
accounts require port 587 instead.

---

## Dependencies added this session

- `@types/nodemailer` (devDependency) — required for strict-mode typing of the
  now-active Nodemailer integration.

---

## Build & run

```
npm run build   # tsc, strict mode — must pass (currently green)
npm run mcp     # launch the STDIO MCP server for Claude Desktop
```

Claude Desktop should now discover all 10 tools listed above.

---

## Bugs fixed (v2.0 session)

**Bug 4 — read_email fetched by sequence, not UID.** The original `readEmail`
passed `uid: true` inside the fetch *query* object instead of the *options*
argument of `fetchOne`, so it looked messages up by sequence number. It only
worked when sequence and UID happened to coincide. Fixed by adding the
`{ uid: true }` options argument. This also unblocked `reply_email`, which reads
the original message before replying.

**Bug 5 — MCP stdout pollution.** dotenv v17 prints an "injected env" banner to
stdout, which corrupted the MCP JSON-RPC stream ("Unexpected token" errors in
Claude Desktop). Fixed by loading dotenv with `quiet: true`. Additionally,
`.env` is now loaded by absolute path (derived from the module location) so it
resolves regardless of the working directory Claude Desktop launches from.

All 10 tools have been tested live end-to-end against the real mailbox and a
Gmail account: ping, list_folders, list_emails, search_emails, read_email,
send_email, reply_email (threaded), draft_email, mark_read, mark_unread.

---

## Suggested next steps (post-core, previously approved)

Professional HTML formatting + signatures, conversation/thread summaries,
client summaries, forward email, archive/delete/move, templates. Do not start
these until reviewing them against current priorities.
