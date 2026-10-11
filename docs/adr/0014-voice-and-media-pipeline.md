# ADR-0014: Process voice notes, photos and PDFs in a media sub-workflow behind provider interfaces

- **Status:** Proposed — STT vendor to be chosen by evaluation
- **Date:** 2026-10-11
- **Deciders:** Harshith
- **Related:** RIFT-4 (no spoofed transcription headers), RIFT-36 (forwarded documents), RIFT-41 (voice notes in), PRD IN-1, FT-1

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
