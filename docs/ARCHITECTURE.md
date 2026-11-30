# Architecture

Source of truth for the long version: "Smart glasses field AI build spec (MVP)" in the
SafeSight-Development project. This file keeps the decisions that shape the code.

## Parts

Field client (iOS app + Meta glasses) → Backend API (Next.js on Vercel) → Supabase Postgres
(+ pgvector) and file storage. Agent service (Vercel AI SDK) calls the backend through the 11
tools in `packages/tools`. Dashboard (Next.js) uses the same backend.

## Stack

| Need | Choice |
|---|---|
| Glasses | Meta Ray-Ban Display (target). Gen 2 without display for now (camera, mic, speaker). |
| Phone app | Native iOS, Swift, Device Access Toolkit |
| API and dashboard | Next.js on Vercel |
| Database and auth | Supabase Postgres + Supabase Auth, roles: worker, reviewer, assignee, admin |
| Files | Supabase Storage or Cloudflare R2 (decide in phase 1; hide it behind one module) |
| Document search | pgvector + Postgres full-text, filter by current revision first |
| Speech to text | Whisper (OpenAI API, called by the backend; the key never reaches the phone) |
| Spoken replies | iOS speech synthesis, through the glasses speakers over Bluetooth HFP |
| Agent | Vercel AI SDK `ToolLoopAgent`, model switchable through the AI Gateway |

## Design rules

1. Capture first. Save the photo and note even if the asset or room is unclear, then ask one short question.
2. Ask one question at a time. The worker may answer later.
3. The AI only drafts. A person confirms every record that matters.
4. AI suggestions are marked as such until a person accepts them.
5. Keep originals. Never overwrite photos, notes, suggestions, edits or decisions.
6. Task rules live in `config/workflows/*.json`, not in code.
7. **Audio-first.** Every message has a spoken version. The display text is optional and nothing important appears only on the display.
8. Never delete a record. Dismiss it with a reason.

## Where the rules are enforced

- **Database** (`supabase/migrations/0001_core_schema.sql`): append-only History, no deletes,
  frozen evidence, automatic History for status changes and relinks, row-level security (read only).
- **Backend** (phase 1): role checks, status transitions from the workflow file, all writes.
- **Agent**: only the tools. It has no database access and cannot run reviewer-only events.

## Differences from the MVP spec (and why)

| Spec | Here | Reason |
|---|---|---|
| `Checklist` table with required fields | `workflow_definitions` with statuses, transitions, roles, steps | The second and third workflows (safety observation, commissioning) need steps and their own statuses, not only required fields. |
| `work_status` is a fixed list | Plain text, validated by the workflow file | Each workflow has its own statuses. |
| `Evidence.record_id` | `record_evidence` link table; evidence has its own location/asset context | Capture-first means evidence exists before a record. A relink keeps the old link. |
| `Evidence.transcript` | Same column, but may be filled once | Whisper runs after the audio is saved. Everything else on evidence is frozen. |
| `needs_evidence` → ? | New event `evidence_added`: needs_evidence → draft | The spec lists no way back after the worker sends the photo. Check this is what you want. |
| (not in spec) | `evidence_requests` table | Stores the "send a clearer photo" request shown to the worker. |
| (not in spec) | `Message { speak, display? }` on every tool result | Audio-first for glasses without a display. |

## Voice turn (phase 2)

1. Capture button (or phone button) -> the glasses take a photo while the phone says "Go ahead".
2. The phone records from the glasses microphone (HFP) until the wearer stops talking.
3. Photo and voice note are uploaded and saved as evidence FIRST (capture first).
4. `POST /api/projects/:p/voice` transcribes the note (Whisper, with the room's door tags as
   a hint), then creates the draft, answers the question, or fills the one missing field.
5. The reply `{speak, display}` is spoken on the glasses and shown on the phone.

Whisper sometimes "hears" words in silence ("Thank you."); those are treated as nothing said.
