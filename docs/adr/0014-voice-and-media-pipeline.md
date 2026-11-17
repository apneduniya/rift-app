# ADR-0014: Process voice notes, photos and PDFs in a media sub-workflow behind provider interfaces

- **Status:** Accepted (Adarsh, 2026-10-17 engine; 2026-10-18 as built). The gateway holds box access for media hand-off. It is already the most trusted service (it holds the WhatsApp session), and the alternative of routing media bytes through the worker adds a copy without reducing what a compromised gateway could reach. Supersedes §1, §2, §3 and §5 of the original decision; §4 and §4a still apply
- **Date:** 2026-10-11 (as built 2026-10-17)
- **Deciders:** Adarsh
- **Related:** RIFT-4 (no spoofed transcription headers), RIFT-36 (forwarded documents), RIFT-41 (voice notes in), PRD IN-1, FT-1

## Decision record (2026-10-17, Otie MVP)

Adarsh confirmed speech-to-text for voice notes:
- **Engine:** whisper.cpp (MIT), the multilingual **`small`** model (466 MiB disk, about 0.85 GB RAM). It runs in the household box on CPU, so it costs Otie nothing per note and audio never leaves the family's box.
- **Why not smaller:** the scope needs English, Mandarin, Malay, Tamil and Hindi, which the tiny and base models handle poorly.
- **Worst case:** one Whisper process per box, with notes queued one at a time (RAM stays at about 0.85 GB however many arrive). "typing…" shows while a note waits. Notes over 10 minutes are declined with "can you split it?". The `base` model is a fallback when memory is tight. Transcription is slower, but still correct, on Boat's fallback hosts.

## As built (2026-10-17)

**Boundary: the gateway downloads and hands over; the box stores and transcribes; the worker only reads.**
- Only the gateway can download. It holds the channel's media handles: Baileys keeps recent messages in memory and WhatsApp's media links expire within minutes. DBOS workflow arguments live in Postgres, so they can't carry the bytes to the worker either.
- So the gateway downloads and uploads the file straight into the household box over the box agent API. The box has no database access, so the transcript comes back to the gateway in the HTTP response, and the gateway writes it.
- **Accepted cost (security boundary):** the gateway now resolves and starts boxes like the worker. It needs the same `BOX_*` settings: the box secret key (KMS in production) and Boat access (ADR-0016 §8). Audio and files never go to S3 or Postgres. They stay in the family's box, as decided.

**Flow.**
1. **Known users' messages to Otie only.** That means private messages from a linked user, and group messages that @-mention Otie from a member who is a user. Group chatter is never downloaded. View-once media is never opened (the channel adapter already drops it).
2. **Recording.** The gateway records each attachment in `messages.media` as `pending`, or as `rejected` when the sender's metadata already breaks a limit. Turns stop before a `pending` message, so a text sent right after a voice note waits for it.
3. **Hand-off.** A detached step does the rest, because a cold box start or a long note must never hold up the shard's inbound queue. "typing…" shows meanwhile. The whole step has a 15-minute deadline (box start and queue wait included; hanging up also drops the note from the box's queue or stops it). The step:
   - downloads the file and checks its real size;
   - uploads it to `POST /media/upload` into the turn folder's inbox: `members/<user id>/inbox/<message id>.<ext>`, or `groups/<group id>/inbox/…` for a group;
   - for audio, calls `POST /media/transcribe`.
4. **Writing back.** `gw_set_message_media` (migration 0044) records the state and box path, and puts the transcript in the message text. Media bytes are never stored in Postgres.
5. **What happens next.** Either:
   - **a fixed reply,** when the message has nothing else to answer (zero Otie tokens, never silent). The note is over 10 minutes ("can you split it?"), Otie couldn't make it out, the file is too big, or it couldn't be opened. `addressed_to_rift` is then cleared, so no turn runs. Locally, a missing whisper.cpp gets a dev-only hint instead;
   - **a turn of its own,** with a keyed DBOS dedup id so it can't merge into a turn that is just finishing.
6. **Turns** see:
   - `[voice note, 0:42] <transcript>`;
   - `[photo: inbox/<id>.jpg]` and `[document: inbox/<id>.pdf]`, with a rule to open them with the file-reading tool;
   - markers for anything not opened.

   Text from forwarded and group messages stays fenced, transcripts included. Saved photos and PDFs taint the turn (ADR-0010), since a circular or screenshot can carry anyone's words.

**Limits** (`@rift/core` `MEDIA_LIMITS`):

| Type | Limits | Formats |
|---|---|---|
| Audio | 10 minutes and 16 MB | ogg/opus, webm, m4a, mp3, aac, amr, wav |
| Images | 10 MB | jpg, png, webp, gif |
| PDFs | 20 MB and 50 pages | |

- Video and stickers stay markers.
- The gateway checks limits on the sender's metadata before downloading, then on the real file.
- The box checks size again, sniffs the file signature for images and PDFs, and measures a note's length on the decoded audio.

**Box agent.**
- **Upload:** file names are Rift's message UUID plus an extension from a fixed list, so nothing the sender chose reaches a path. Folders must be `members/<uuid>` or `groups/<uuid>`, and symlinked inboxes are refused. Files are size-capped while streaming, written 0600 to a temp file, then renamed.
- **Transcription:** ffmpeg converts the note to 16 kHz mono WAV, cut just past 10 minutes. Then `whisper-cli -l auto` runs on the `small` model, or `base` when free memory is under 1.5 GB.
  - One note at a time per box, in a queue of at most 20, with one process per note, so memory stays at one model and is freed between notes.
  - Timeout: 60 s plus twice the note's length.
  - Non-speech tags (`[BLANK_AUDIO]`) are dropped.
  - The response is NDJSON, with keep-alive lines every 15 s.
- **Retention (§5, built 2026-10-18):** the box agent deletes inbox files (`members/*/inbox/*`, `groups/*/inbox/*`) 30 days after they arrived, by modification time, when it starts and then daily. It never follows a symlink and touches nothing outside the inboxes (not `accounts/`). It logs counts only (`inbox_sweep`). A stopped box sweeps at its next start. The transcript stays in Postgres and follows message retention.
- **Text documents (OT-108, 2026-11-13):** \.txt, \.md and \.csv are a fourth class, `text`, capped at 1 MB. They come in as `text/plain`, `text/markdown`, `text/x-markdown` or `text/csv`. With a generic type (`application/octet-stream`), a `.md`, `.markdown`, `.txt` or `.csv` file name is enough; the stored name still takes Rift's own extension. The box stores one only if it is text: UTF-8 with no NUL bytes is kept as sent; UTF-16 with a byte-order mark (Notepad) and anything else that isn't UTF-8 (read as Windows-1252, Excel's Windows CSV) is stored as UTF-8 when it has no control characters, so the agent's file tool reads it like any other. Other documents (Word, spreadsheets, zips) stay unopened, and the prompt now says `a file type you can't open` with the file's short ending, so Otie asks for the text or a PDF instead of asking them to send it again.
- **Word and Excel (ADR-0037 §8, 2026-11-13):** `.docx` and `.xlsx` are a fifth class, `office`, capped at 10 MB. They come in by type, or by name when the phone sends a generic type. The box checks the zip signature, keeps the file, and turns it into text next to it (`<id>.docx` → `<id>.docx.md`, `apps/box/src/office.ts`). The upload answers with the text file's path, so Otie opens the text with its file tool. Word: paragraphs, tabs, breaks and tables (nested ones too, flattened past 8 levels); tracked deletions are left out. Excel: each sheet as CSV under its name, formulas by their saved value, never evaluated; dates, times and percentages as the sheet shows them (from `styles.xml`; dates as ISO, times with their seconds when the format has them, elapsed `[h]` times as total hours), other numbers as stored; 5,000 rows per sheet and 500,000 characters at most, counted while the text is built; a cell past column XFD refuses the file. Elements are matched by local name, so any namespace prefix reads the same; UTF-16 parts and CDATA text are read; a workbook whose sheets can't be found is refused, not turned into an empty file. The zip is read with yauzl, its limits (5,000 entries, 30 MB per entry, 60 MB in all) are checked from the central directory before anything is inflated, and the XML is parsed with saxes. A file that isn't a real document is removed and refused; the gateway records a Word or Excel file the box refused as `unreadable`, and the prompt shows it as "a Word or Excel file you can't open, maybe password-protected", so Otie asks for a copy without a password or a PDF instead of asking them to send it again. PowerPoint and other formats stay unopened.
- **Image:** whisper.cpp v1.9.5 is built from source (portable CPU build). Both models are pinned by SHA-256. The image adds ffmpeg, plus poppler-utils so Claude Code can read PDFs over 10 pages in page ranges. It is the same in `apps/box/Dockerfile` and `deploy/boat/bootstrap.sh`.
  - **Licences:** whisper.cpp and the models are MIT. Debian's ffmpeg and poppler-utils are GPL builds. They run as separate programs and are never linked or copied into Rift's code, the same "separate program" footing as ADR-0020. `pnpm check:licences` covers npm only, so this note is the record.

**Models.**
- **Claude Code** reads images and PDFs with its own Read tool. Inside the turn's working folder this needs no permission (Claude Code permissions docs: read-only tools are allowed in the working directory). Checked with a real CLI run on a relative `inbox/…jpg` path. Other members' folders stay denied (ADR-0016 §1a).
- **Codex** gets photos as `localImage` input on `turn/start`. The box agent only accepts paths inside the turn's folder.
- **Codex reads documents through the box (2026-11-13):** Codex runs without a shell, so it can't open files. For a Codex turn, the worker passes the turn's saved documents (`documentsOf`) and the box adds their text to the prompt: each under its inbox path, inside `<untrusted source="document">`. PDFs go through `pdftotext` (first 50 pages); text and the box's Word/Excel text are read as UTF-8; 60,000 characters a document and 150,000 a turn, cut with a note, and nothing past the turn's cap is read. **Who reads a document (review bot on #117):** with separate users (ADR-0026) the root helper's `read-document` verb opens every document, text and PDF alike, as the folder's own Unix user (the member, or the group), as it runs that folder's CLI, never as the box agent `rift`, which owns every folder and holds the box token. Poppler parses an untrusted PDF, and the folder's user can rename its inbox or plant a link at a saved name, so neither the parse nor the open may happen as `rift`. The helper takes only `<members|groups> <id> <name>`, where the name is `<message id>(-n).pdf|txt|md|csv` or the box's `.docx.md`/`.xlsx.md`. It builds the inbox path itself, refuses symlinks, and runs `pdftotext` (or `head -c 4 MiB` for text) with no new privileges or capabilities, an empty environment, CPU, memory and file limits (`prlimit`), and no network where the kernel allows a new network namespace (the box's VM; elsewhere the egress firewall's default-deny for members' users applies). A link then reaches only what that user could read anyway, and a poppler exploit only the sender's own folder. With isolation off (development and tests) the box reads as the agent's user, as the CLIs run there. A box whose helper predates the verb skips the documents; it never falls back to reading as `rift`. A box whose agent predates the `documents` field (still running since a deploy, or whose update failed: ADR-0037 §5-6) answers 400 before the turn starts; the worker then sends the same turn once more without it, and Codex answers from the path lines as before. The worker picks documents by the saved name (a photo sent as a WhatsApp "Document" is saved as `.jpg` and isn't read as text) and sends at most 10 documents and 10 photos a turn, the box's limit. The box counts the turn as open while it reads them, so a resize never stops it mid-read. The file never leaves the box and nothing is stored. Claude turns are unchanged: Claude opens the files itself.

**Measured** on an M2 Mac with synthetic notes (macOS `say`; no real audio), CPU only, 4 threads, `small`:
- A 64 s note took 25.6 s, about 0.4× real time.
- 5–11 s notes took 9–16 s each: Whisper always processes a 30 s window, and Hindi and Tamil were the slowest.
- Peak memory was 0.79–1.04 GB.
- Language detection was right for English, Mandarin, Malay, Hindi and Tamil.
- Boat's x86 vCPUs are still to be measured (runbook spike items).

**Not built / follow-ups:**
- §4a's per-user daily voice cap: there is only a per-box queue cap.
- PDF page count is checked on the sender's metadata only.
- A group member in another household mentioning Otie runs in their own box, where the uploader's file isn't.
- **A gateway restart mid-hand-off:** the note stays `pending`, and later messages in that chat wait behind it. Each minute the gateway's stale sweep (`gw_fail_stale_media`, migration 0045) marks attachments still pending after 16 minutes as failed and starts a turn for each, which sees "couldn't open it". Turns themselves stop waiting after 20 minutes. So the worst case is about 16 minutes of silence in that one chat after a crash.
- "typing…" stops after 2 minutes even if a long note is still being transcribed.

## Context

Voice notes, photos (meals, circulars) and PDFs (school schedules) are core inputs. WhatsApp voice notes arrive as OGG/Opus; incoming media IDs expire after 7 days and download URLs after 5 minutes on the official API (Baileys downloads directly from the message). The previous build transcribed by spoofing a vendor CLI's headers (RIFT-4), which must not recur. Users speak Singapore and Indian English, often code-switching.

## Decision

1. The gateway downloads media immediately, stores it in S3 (SSE-KMS) and records a `media_object`; it never processes content.
2. A `media` sub-workflow handles each object:
   - **Voice:** speech-to-text via a `Transcriber` interface; the transcript becomes the message text, linked to the audio.
   - **Images:** sent to the `vision` model role with a task-specific prompt (meal estimate, document read).
   - **PDFs:** text extraction first; model document input for layout-heavy files; page limit per file.
3. **STT vendor:** chosen by a short evaluation on 30 real-style voice notes (Singapore/Indian English, code-switching, noise) measuring word error rate, latency and cost. Candidates: OpenAI transcription models, Deepgram, ElevenLabs Scribe, AssemblyAI. Only official, paid API access — no client spoofing.
4. Extracted content from forwarded media is **untrusted** (ADR-0010) and produces *proposed* events/tasks that the user confirms.
4a. **Voice cap (worst-case protection):** transcription is capped per user per day (default 20 minutes); above it Rift asks the user to type or send a shorter note. Usage is metered per user.
5. Raw audio is deleted 30 days after transcription by default (S3 lifecycle); transcripts follow message retention.

## Consequences

- Positive: vendor swappable; consistent untrusted handling; clean cost attribution per media type.
- Follow-ups: STT bake-off (M1); size limits and polite errors for oversized files.

## References

- [platform-constraints.md §2c](../research/platform-constraints.md) (media formats and limits)
