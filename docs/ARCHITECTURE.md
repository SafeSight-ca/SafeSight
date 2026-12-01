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

## Agent turn (phase 4)

`POST /api/projects/:p/agent` with typed `text`, or with the glasses' `voiceEvidenceId` (+ photo, QR).

1. Photo and voice note are already saved (capture first). The voice note is transcribed once.
2. The conversation for this person and project is loaded from `agent_sessions`: the messages and
   the state (confirmed room, active door, record being worked on, evidence not yet on a record).
   After 3 hours without a turn, a new conversation starts (a new visit).
3. A QR scan confirms the room before the model runs (`location_source = qr_scanned`).
4. The model (AI Gateway, `AGENT_MODEL`, default `anthropic/claude-haiku-5.5`) gets the rules
   (`lib/agent/prompt.ts`) plus the facts of this turn, and calls the tools. Tools change the
   state; the model never sets it directly. Every tool goes through the services as `actorType: 'ai'`.
5. The reply is spoken; it is also the display text when it fits a glance (40 characters).
6. If the model fails, the evidence is still saved and the reply says so (`degraded: true`).

What the model cannot do, whatever it says: run an event the workflow does not mark
`agent_allowed` (approve, dismiss, assign, request a photo, accept or close), accept its own
suggestion, confirm a room the worker was not asked about, or put a record on a door in another room.
These are enforced in the tools and the services, and tested with a scripted model
(`apps/web/test/agent.test.ts`). How well the real model follows the conversation rules is
measured by the evals (`npm run evals`).

## More record types and checklists (phase 8)

**Record types.** Each file in `config/workflows/` is a record type. A workflow can describe
its own fields (`fields`: choice, text or number), for example `safety_observation` with
`hazard_type` and `risk_level`. The services check the values, the dashboard shows them, and
the agent learns the types and their fields from the files at the start of each turn. Adding
the safety observation needed no agent code: only `safety_observation.json`.

**Checklists.** Each file in `config/checklists/` is a step-by-step checklist for one kind of
asset (`door_commissioning`: six steps). Answer types: pass/fail, pass/fail/not applicable,
a reading with limits (pass or fail is worked out from the number), and a photo.

- A run is one checklist on one asset. Only one open run per checklist and asset: a second
  person who starts it continues the same run.
- Answers are append-only. A correction is a new answer; the latest one counts and the step
  is marked "corrected".
- A failed step with `on_fail.create` makes a draft of that record type on the same door,
  with the step, the reading and the note as its description, and the photo if there is one
  (capture first: without a photo the draft is still saved and asks for it).
- The agent has two tools, `start_checklist` and `answer_checklist_step`. Each turn's
  instructions carry the next step's question, so the model asks one step at a time.
- The dashboard has a Checklists tab: progress, failures, and each step with its reading,
  photo, and a link to the deficiency it made.

## Repair by voice, more checklists, reports, setup (phase 9)

**Repair by voice.** In deficiency v3, `submit_repair` is `agent_allowed`. The tool `submit_repair`
needs a photo of the finished repair, then reads the repair back ("Mark the repair on D214A as done,
with this photo?"). Only a yes in the worker's next reply submits it; a yes in the same turn is refused,
and a read-back with no answer is dropped after one turn. The service still checks that the person is
the one assigned the work. Records made under v1 or v2 keep the old rule (phone screen only).

**Room checklists.** A checklist has `"scope": "location"` for a room or area (the daily safety walk),
or is done on one asset (default). One open run per checklist and door, or per checklist and room
(migration 0006). A failed step can set field values on the record it makes (`on_fail.fields`, for
example `hazard_type: fall`); anything not set is asked. Checklists now: door commissioning, fire door
inspection, daily safety walk.

**Reports.** `GET /records/:id/report` and `GET /checklists/:id/report` return a PDF (pdf-lib, no
browser needed): summary, photos (JPEG and PNG), work, the full History; or every checklist step, the
records failed steps made, and their photos. Same access as the page. Times are in the reader's time zone
(the link sends it; `SAFESIGHT_TIME_ZONE` or UTC otherwise).

**Setup (dashboard editing).** Reviewers and admins change checklists (a form) and record types (JSON
with a plain-language view and "the assistant may do this" switches) on the Setup tab. A save never
changes a version: it adds the next one, with who saved it and a note (migration 0007). Records and runs
keep the version they started with. The rules are in `packages/tools/src/config-check.js`, used both by
the dashboard and by `npm run check`, so a change refused by one is refused by the other. Edits live in
the database: "Download JSON" gives the file to put in `config/`, and `npm run db:setup` says when a file
and the database differ.

## Project setup (phase 10)

Setup has four parts: **Project** (name, time zone for reports, camera switch, a checklist of what
is left to do), **People**, **Places and items**, and **Checklists and record types**.

- **New project.** Any supervisor or admin can start one (top-bar menu, "New project…"). They become
  its admin, and the latest record types and checklists of a project they choose are copied in as
  version 1. Documents are not copied.
- **Places and items.** Places are buildings, levels, rooms and areas, in a tree. Items are anything
  with a tag: doors, windows, panels, extinguishers, equipment; the type is free text. Each place
  and item gets its own QR code (`SS-L-…`, `SS-A-…`; older codes stay). A place or item that records,
  checklists, evidence or documents point to cannot be removed, only renamed or moved.
- **Spreadsheet import.** CSV with the columns building, level, room, area, tag, type, description,
  commas or semicolons. "Check" runs the whole import and rolls it back, so the preview is exactly
  what "Import" will do. A tag that exists is moved or updated; bad rows are listed by line and
  skipped. "Export" writes the same columns (plus the QR codes), so a round trip changes nothing.
- **QR labels.** A PDF of 4 × 2 inch labels, 10 a page (Avery 5163), for rooms, items, or both,
  for the whole project or one part of it. Scanning a room's label sets the room; scanning an
  item's label sets its room and the item (`location_source = qr_scanned`).
- **People.** Add a person by name, email and role (worker, supervisor, contractor, admin). A new
  account gets a temporary password, shown once to the person who added them; someone with an
  account already just joins. Only an admin can make or remove an admin. A project always keeps
  at least one supervisor or admin. Anyone can change their own password (click your name).
  Accounts are Supabase Auth users made with the service key (`lib/accounts.ts`); in local
  development without Supabase a stand-in keeps them in the database.

## Safi (the assistant's name and face)

The assistant is Safi, the SafeSight dragon (`01-Brand/Safi`, Character and Voice Guide: 80% trusted
safety assistant, 20% mascot). To keep it from being overused, Safi appears in three places only:
the **Ask Safi** button, the **chat** (a small face beside Safi's replies, a thinking face while it
works, a wave on an empty chat), and **"via Safi"** in History for what Safi did for a person. Not in
reports, labels, records or warnings. On the glasses Safi says its name only when asked or when it
greets someone at the start of a visit; no jokes or emoji, and when someone may be in danger the
action comes first, in plain words (`lib/agent/prompt.ts`). Images: `apps/web/public/safi/`.

**Safi's voice.** `POST /api/tts { text }` returns MP3 (`lib/voice/speech.ts`): Fish Audio with
Safi's own voice when `FISH_API_KEY` and `SAFI_VOICE_ID` are set, else OpenAI `gpt-4o-mini-tts`
with a calm, warm delivery (OpenAI plans to retire that model on January 6, 2027), else 503 and
the device speaks. The dashboard's "Read replies aloud" uses it; the iPhone app should too
(it uses the robotic iOS voice today).
