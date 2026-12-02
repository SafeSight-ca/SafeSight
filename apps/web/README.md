# apps/web: backend API (phase 1) and dashboard (phase 3)

Next.js on Vercel. One app serves the API (for the phone and glasses) and the dashboard (for reviewers).

## How it is built

```
app/api/...        thin route files: sign-in check, input check (zod), call a service
app/p/, app/records/, app/login/   dashboard pages (server components that call the services)
app/actions.ts     dashboard server actions: sign in/out, workflow decisions, corrections
components/        dashboard UI pieces; decision forms are built from the workflow definition
lib/session.ts     dashboard sign-in: Supabase tokens in httpOnly cookies; proxy.ts refreshes them
lib/dev.ts         development-only shortcuts (see "Dashboard without Supabase" below)
lib/services/      the real logic: places, evidence, records, tasks, documents
lib/workflow.ts    workflow engine: every rule comes from the workflow definition
lib/db.ts          tiny database interface (Supabase Postgres in production, PGlite in tests)
lib/storage.ts     file storage behind one interface (Supabase Storage now, R2 possible later)
lib/voice/         speech-to-text (Whisper, behind an interface), fixed voice commands, spoken replies
public/brand/      logo artwork and app icons from the SafeSight brand pack (01-Brand); styles in app/globals.css
lib/agent/         the agent: tools over the services, rules (prompt.ts), memory between turns (session.ts)
test/              acceptance tests: the D214A demo, edge cases, permissions, HTTP
```

Rules that hold everywhere:

- Every API request needs `Authorization: Bearer <Supabase access token>`. Dashboard pages use
  the same Supabase sign-in, kept in httpOnly cookies, and call the same services.
- Roles come from `project_members` and are checked in the services, never in the client.
- Every change runs in one transaction with the acting user set, so History records who did it.
  The agent calls the same services with `actorType: 'ai'` (History shows "AI, for Worker A")
  and can only run events with `"agent_allowed": true`.
- Errors come back as `{ "error": { "code", "message", "details" } }` with status
  401 UNAUTHENTICATED, 403 NOT_ALLOWED, 404 NOT_FOUND, 400 INVALID, 409 CONFLICT.

## API

| Method | Path | What it does |
|---|---|---|
| GET | `/api/health` | No sign-in. Checks the deployment. |
| GET | `/api/me` | The signed-in user and their projects, with role. |
| GET | `/api/projects/:p/locations?q=` | Find a room by spoken name or QR value. Without `q`: the whole location tree and assets. |
| GET | `/api/projects/:p/assets?q=&locationId=` | Find a door or panel. Each match says if it is in the active room. |
| POST | `/api/projects/:p/evidence/upload-url` | `{clientId, contentType}` -> signed URL to upload a photo or audio file. |
| POST | `/api/projects/:p/evidence` | Save evidence. Works before any record exists. Same `clientId` again returns the same item. |
| POST | `/api/evidence/:id/transcript` | Add the Whisper transcript once. |
| GET | `/api/projects/:p/records?status=&locationId=&assetId=&open=1` | Records for the dashboard, with `needsDecision` and `delayedSeconds`. |
| POST | `/api/projects/:p/records` | Create a draft. Returns `missingFields` and `existingOpen` (open records on the same door). |
| GET | `/api/projects/:p/open-items?locationId=` | "What is still open here?" with the original photo URL. |
| GET | `/api/projects/:p/my-tasks?locationId=` | "What do I need to do here?": my open actions and photo requests. |
| POST | `/api/projects/:p/documents/search` | `{question, locationId?, assetId?}` -> passages from current documents, with revision. Empty = no approved source. |
| GET | `/api/records/:id` | The field record: evidence with signed URLs, actions, requests, History, `availableEvents`. |
| PATCH | `/api/records/:id` | Edit title, description, fields; `acceptAiSuggestion: true` (people only). |
| POST | `/api/records/:id/transitions` | `{event, reason?, instruction?, ownerId?, dueDate?, evidenceId?, assignedTo?}` |
| POST | `/api/records/:id/evidence` | Link saved evidence `{evidenceId, purpose}`. |
| POST | `/api/records/:id/evidence/unlink` | Remove evidence from a record (reviewers). History keeps the old link. |
| POST | `/api/records/:id/relink` | Move the record to another door or room. |
| POST | `/api/records/:id/submit` | Check the draft is complete and log the submission. |
| GET | `/api/alerts` | The signed-in person's alerts (all projects), new first, and `unread`. `?unread=1&limit=` |
| POST | `/api/alerts/read` | `{ids?}`: mark those alerts read, or all when `ids` is left out. |
| POST | `/api/tts` | `{text}` -> MP3 in Safi's voice (Fish Audio). 503 when no voice service is set up: use the device's voice. |
| POST | `/api/projects/:p/agent` | One turn with the agent: `{text}` typed, or `{voiceEvidenceId, photoEvidenceId?, qrCode?}` from the glasses; `newSession: true` for a new visit. Returns `{message: {speak, display?}, transcript?, state, toolCalls, sessionId}`. |
| POST | `/api/projects/:p/voice` | Phase 2 fixed commands (capture / ask / answer), kept as a fallback without the model. |
| POST | `/api/projects/:p/voice` | One voice turn from the glasses (phase 2): `{mode: capture\|ask\|answer, voiceEvidenceId, photoEvidenceId?, locationId, assetId?, recordClientId?, recordId?}`. Transcribes the saved voice note (Whisper), then creates the draft / answers the question / fills the missing field. Returns `{transcript, intent, message: {speak, display}, recordId?, missingFields?}`. |

Deficiency events (from `config/workflows/deficiency.json`):
`request_evidence`, `evidence_added`, `dismiss`, `approve`, `submit_repair`, `accept_repair`, `request_rework`, `reopen`.

## Run it

From the repo root, with `.env` filled in:

```bash
npm install
npm run db:setup     # migrations + demo data + workflows (safe to run again)
npm run db:users     # four demo users; passwords go to seed/.demo-users.json
npm run dev          # API on http://localhost:3000
npm run smoke        # in a second terminal: the whole D214A demo against your real Supabase
npm run smoke:voice  # phase 2: does what the iPhone does, with a recorded sentence and real Whisper
npm run smoke:agent  # phase 4: typed turns + a voice turn with the real model (needs AI_GATEWAY_API_KEY)
npm run evals        # phase 4: the agent test conversations (in-memory database, real model)
```

## Dashboard

Open http://localhost:3000 (or the Vercel URL) and sign in with a demo user from
`seed/.demo-users.json`. Use the Supervisor to review.

| Page | What it shows |
|---|---|
| `/p/<project>/review` | Review queue: what needs your decision, what waits on the field. Photo, place, late-arrival and AI badges |
| `/records/<id>` | Before and after photos, what was said, the decisions you may take now, details, corrections, full History |
| `/p/<project>/actions` | Action tracker: assigned work, overdue first |
| `/p/<project>/places` | Location tree with open counts; click to filter the queue |
| `/p/<project>/shift` | Shift summary: everything that happened in the last 12 h / 24 h / 3 / 7 days |
| `/p/<project>/documents` | Project documents and revisions. Reviewers upload PDFs or text; a new revision supersedes the old one for search |
| `/p/<project>/assistant` | Talk to the same agent as the glasses: type, record your voice, add a photo, or pick a room code |

The decision forms come from the workflow file: each event shows only the inputs it `requires`
(reason, instruction, person, due date). Steps that need a new photo from the field (submit repair,
add the requested photo) are done from the glasses or phone, not the dashboard. Assignees see only
their own work; a record that is not theirs is a 404.

### Dashboard without Supabase (development only)

To work on the pages with a local Postgres and no Supabase, add to `.env`:

```bash
SAFESIGHT_DEV_LOGIN=1                        # sign-in page offers "use this demo user"
SAFESIGHT_DEV_STORAGE_DIR=/tmp/safesight-files  # photos from a local folder
```

Both work only under `next dev`. In a production build (and on Vercel) they are ignored.

## Tests

`npm test` (in this folder) or `npm run check` (repo root) runs everything in an in-memory
Postgres. To run the same tests on a real Postgres 16 server with pgvector:

```bash
createdb safesight_template
psql -d safesight_template -c "create schema auth; create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as \$\$ select null::uuid \$\$; create role authenticated;"
DATABASE_URL=postgres://localhost/safesight_template node ../../scripts/setup-db.mjs
npx tsx -e "import('./test/helpers.ts').then(m => console.log(m.templateUsersSql()))" | psql -d safesight_template
TEST_PG_URL=postgres://localhost/postgres npm test
```

## Deploy on Vercel

New project from the GitHub repo, **Root Directory** `apps/web`. Add the environment variables
`DATABASE_URL` (transaction pooler, port 6543), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
and (recommended, for dashboard sign-in) `SUPABASE_ANON_KEY`. For voice and the agent:
`OPENAI_API_KEY` and `AI_GATEWAY_API_KEY` (optional `AGENT_MODEL`).
Safi's voice: `FISH_API_KEY`. Alert emails: `RESEND_API_KEY` (and `ALERTS_FROM` if the sender is not
`SafeSight <alerts@safesight.ca>`); without it, alerts show only in the app.
Then `API_URL=https://<your-app>.vercel.app npm run smoke` from your computer.
