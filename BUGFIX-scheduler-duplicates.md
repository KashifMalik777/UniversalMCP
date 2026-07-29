# Fix — Scheduler Duplicate-Send Bug (2026-07-28)

## Was
The scheduled-send worker used `setInterval` with an async callback. Because a
tick can run far longer than the 30s poll (the 30–90s throttle wait alone does
this), ticks overlapped and re-read the same `pending` rows. The idempotency
guard was check-then-write, so all copies passed the "already sent?" check
before the first committed — ~5s race → 2–3 real SMTP sends.

## Now (all fixes from the report)
1. **Single-flight worker** — `setInterval` replaced with a self-scheduling
   `setTimeout` + a `running` flag. Only one tick ever executes at a time.
2. **Atomic claim** — an in-process mutex serializes every read-modify-write on
   the queue file. `claimNextDue` flips `pending -> processing` and persists it
   inside the lock, so a concurrent worker reads `processing` and gets nothing.
   The claim is written BEFORE the SMTP send.
3. **Per-key idempotency lock** — `EmailService.dispatch` serializes by
   idempotency key, so two same-key sends can never both pass the check
   (no check-then-send in app code).
4. **Status committed after 250** — `status='sent'` + the send-log record are
   written immediately after SMTP accepts.
5. **Regression tests** — 1 item / 3 workers → exactly 1 send; 10 items /
   5 workers → exactly 10 sends, 0 duplicates. Both pass.

## Also added
- **Stale recovery** — items stuck in `processing` (crash mid-send) are marked
  `failed` for review after `QUEUE_STALE_MINUTES` (default 10), never silently
  re-sent.
- **cleanup_sent_duplicates** tool — finds/deletes duplicate Sent copies
  (same recipient+subject), keeps the earliest. Dry run by default.
- **RECIPIENT_COOLDOWN_MINUTES** (default 0 / off) — optional belt-and-suspenders
  block on emailing the same address twice within N minutes.

`send_at` is safe to resume.
