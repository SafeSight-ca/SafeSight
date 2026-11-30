# apps/web: backend API (phase 1) and dashboard (phase 3)

Next.js on Vercel. The API is done; the dashboard comes in phase 3.

## How it is built

```
app/api/...        thin route files: sign-in check, input check (zod), call a service
lib/services/      the real logic: places, evidence, records, tasks, documents
lib/workflow.ts    workflow engine: every rule comes from the workflow definition
lib/db.ts          tiny database interface (Supabase Postgres in production, PGlite in tests)
lib/storage.ts     file storage behind one interface (Supabase Storage now, R2 possible later)
lib/voice/         speech-to-text (Whisper, behind an interface), fixed voice commands, spoken replies
test/              acceptance tests: the D214A demo, edge cases, permissions, HTTP
```

Rules that hold everywhere:

- Every request needs `Authorization: Bearer <Supabase access token>`.
- Roles come from `project_members` and are checked in the services, never in the client.
- Every change runs in one transaction with the acting user set, so History records who did it.
  The agent (phase 4) calls the services directly with `actorType: 'ai'` and can only run
  events with `"agent_allowed": true`.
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
```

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
`DATABASE_URL` (transaction pooler, port 6543), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.
Then `API_URL=https://<your-app>.vercel.app npm run smoke` from your computer.
