# Roadmap

Do not start a phase until the one before it passes its test. Order differs from the MVP
spec: the glasses come early because they are the part with the most unknowns.

| # | Build | Passes when |
|---|---|---|
| 0 | Repo, schema, seed data, workflow file, tool contracts, database tests **(done in the first commit)** | `npm run check` passes |
| 1 | Backend: Next.js API, Supabase Auth, file storage, role-checked transitions, document search **(done 2026-11-30: `npm run smoke` passes on the Supabase project)** | A record with a photo can be created, linked to room and door, moved through the deficiency lifecycle by role, and every change is in History |
| 2 | **Glasses slice (Gen 2, no display):** iOS app + Device Access Toolkit. Voice and photo in, Whisper, backend, spoken reply. Fixed commands, no agent yet **(backend done: `npm run smoke:voice` passes locally and on Vercel, safe-sight-kappa.vercel.app, 2026-11-30; iOS app written, not yet built on the Mac)** | Say "capture this, the closer is missing" on the glasses: a draft record with photo and transcript appears, and you hear "Saved" |
| 3 | Dashboard: review queue, record page, approve, assign, request photo, verify, close **(built 2026-11-30; full lifecycle passes by hand in a browser on a local database: approve, rework, accept and close, request a photo, AI suggestion, role limits. To do: same run on Vercel with real sign-in)** | A reviewer runs a draft through the full lifecycle by hand |
| 4 | Agent in text, then connected to the voice path. 11 tools, rules, evals **(built 2026-11-30: `/agent` endpoint for text and voice, 12 tools, memory between turns, scripted-model tests pass. First real run 2026-12-01 with Claude Haiku 5.5: 33/34 turns, about 2 s a turn; the one failure (parallel tool calls) is fixed and tested. Haiku is the default model. To do: rerun the evals, `npm run smoke:agent` on Vercel; then the iOS app calls `/agent`)** | Typed demo conversations pass in `evals/`, then pass by voice |
| 5 | Full demo hands-free on Gen 2 (audio-first), two users on two visits | The whole door D214A scenario runs without touching a screen |
| 6 | Display glasses: Ray-Ban Display messages from the spec | Demo runs with the short display labels |
| 7 | Offline and sync **(built 2026-12-22: the iPhone keeps captures in an outbox with no signal (photo, voice note, time, room picked on the phone) and sends them when the signal is back; every part has its own id, so a retry never makes a second copy; "Import from glasses" turns glasses photos and videos from the Photos app into the same items (a video becomes a still and a voice note); Safi goes through them with the worker (`next_offline_capture`) and asks the room, never using the room the worker is in now; records keep the time the photo was taken; supervisors see what nobody filed under Work > Offline (migration 0013). Needs a test on site in airplane mode)** | Capture in airplane mode, reconnect: one copy of each item, correct times |
| 8 | Second workflow (safety observation) as new files only, then a step-based checklist (commissioning) **(built 2026-12-01: `safety_observation.json` with its own fields, no agent code for it; door commissioning checklist with readings, photos and failed steps that become deficiency drafts; dashboard Checklists tab; tests pass on PGlite and Postgres. Evals pass with Haiku: checklist 6/6 turns, safety observation 3/3, after one fix for a repeated answer on the photo turn)** | No agent code changes for the first; the step engine for the second |
| 9 | Repair by voice, more checklists, PDF reports, editing workflows and checklists in the dashboard **(built 2026-12-01: deficiency v3 lets the assignee submit a repair by voice after a read-back and a yes; fire door inspection and a room-level daily safety walk; PDF report for a record and for a checklist; Setup tab with versioned saves. 45 tests pass on PGlite and Postgres. To do: evals `repair` and `safety-walk` with the real model)** | A contractor finishes a repair hands-free; a supervisor changes a checklist without editing files |
| 10 | Project setup in the dashboard: new projects, places and any kind of item, spreadsheet import, QR labels, people and roles **(built 2026-12-01: 50 tests pass on PGlite and Postgres; tried in a browser: import, labels (all codes decode), adding a person, a new project)** | A new site is set up and its people can sign in, without editing files |
| 11 | Dashboard navigation in four sections: Today, Work (To review · Open work · All records), Checklists, Site (Places · Documents); Ask assistant button; Setup gear for supervisors and admins; contractors see only their work; phone menu **(built 2026-12-01; old addresses still work)** | Each person finds their work in one or two clicks |
| 12 | Alerts and Safi on the phone: the bell in the dashboard, email copies, urgent hazards to every supervisor at once; Safi's voice and face in the iPhone app **(built 2026-12-02: 59 tests pass. Alerts tried in a browser at laptop and phone sizes. To do: set `RESEND_API_KEY` and verify the safesight.ca sending domain; build the iPhone app on the Mac)** | A contractor hears about a new job, and a supervisor about a repair to check or a high-risk hazard, without opening the dashboard |
| 13 | Smarter document search **(built 2026-12-22: hybrid search, words + meaning merged by reciprocal rank fusion; each passage gets a vector on upload (`openai/text-embedding-3-small` through the AI Gateway); `npm run embed:documents` fills in older documents; spec sections split at their headings; `npm run eval:documents` asks 20 questions about a demo spec; tests use a fake embedder. Any embedding failure falls back to word search)** | "What fire rating does this door need?" finds the answer in the spec even when the words differ |
| 14 | Hazard identification in two modes (Quiet and Watch); the AI only suggests, a person decides. Plan: the Claude Doc "SafeSight hazard identification plan". Step 1 **(built 2026-12-22)**: hazard checks and suggestions tables (migration 0010), one answer format for every model, the Claude baseline, research model servers by setting, a background check on new photos (`HAZARD_CHECKS=on`), the AI check on the record page for supervisors, and the labelled-photo test (`npm run eval:hazards`). Step 2 **(built 2026-12-22)**: shadow mode: the AI suggestions list under Work (Accept makes a safety observation draft; Dismiss keeps a reason), the overnight check pulled by a worker on the Spark (`scripts/hazard-worker.mjs`, `/api/hazards/queue` and `/results`, `HAZARD_WORKER_TOKEN`), the Today tile, and the AI accuracy page with the Watch mode gate. Step 3 **(built 2026-12-22)**: Quiet mode in Safi: "check this area" (`check_area`, then `report_hazard` or `dismiss_hazard` on the worker's next reply; a "no" on high risk stays in the supervisors' list), a second opinion when a worker rates a hazard lower than the photo looks, and a "still a pass?" question before a doubtful checklist pass is saved. Works wherever Safi runs through the agent (Ask Safi); the iPhone app still uses its fixed commands. The iPhone app talks to Safi (2026-12-22): every press is an agent turn, and it keeps listening while Safi asks a question; the fixed commands remain behind a switch. Step 4 **(built 2026-12-22)**: research models on the Spark: `scripts/hazard-model-server.mjs` puts any vLLM or Ollama vision model (the fine-tuned Qwen3-VL, the small VLM, the multi-agent VLM) behind the hazard API, with a token; setup in `docs/hazard-models-on-spark.md`. Step 5 **(built 2026-12-22)**: Watch mode: an admin allows it per project in Setup > AI models (only after a model passes the gate, or on purpose "as a test"; migration 0012 logs it), each person turns it on by voice (`set_watch_mode`) or with the "Safety watch" switch on the phone (`/api/projects/:p/watch-mode`), and then, after a photo, Safi asks about at most one medium or high-risk hazard ("Should I report it?"; yes, no or later). She waits while she is asking something else, skips the hazard the worker is already reporting, and mentions only high risk after many "no"s. Next: step 6, live warnings (display glasses) | Supervisors see possible hazards on every photo, and we know how often the AI is right before workers ever hear it |

## After the MVP: toward the full product

- Handover workflow; project-wide exports. (Shift summary, and PDF reports for a record or a checklist, are in the dashboard.)
- Workflow editor as a form (today: JSON with a plain-language view; checklists already have a form).
- Integrations with a company's issue register and document system.
- Several companies in one installation; Android.
- AI-suggested hazards from photos (links to the VLM research); indoor positioning; overlays.
- Local model option on the DGX Spark if a customer needs data to stay in-house.

## Smarter document search (built, phase 13)

Today document search matches words (Postgres full-text). It misses answers that use other
words: "fire rating" vs "FRR 45 min", "closer" vs "door operator". The plan:

1. Choose an embedding model. The schema already has a 1536-dimension vector column on
   `document_chunks`, so a 1536-dimension model fits without a migration (for example
   OpenAI `text-embedding-3-small` through the AI Gateway). A local model on the DGX Spark
   is the in-house option.
2. When a document is uploaded, embed each passage and store the vector (`ingestDocument`).
   A one-off script embeds the documents already uploaded.
3. Search with both: full-text and vector similarity, merged (hybrid search, reciprocal rank
   fusion), filtered by project, and by room or door when known. Exact tags like D214A still
   win through full-text.
4. Safi's `search_documents` tool stays the same; answers keep the document name and page.
5. Passes when: a set of 20 real questions about the demo spec finds the right passage in the
   top 3 for at least 18, and full-text-only questions do not get worse.

Later: text recognition (OCR) for scanned PDFs; drawings.

## Open decisions

- [ ] File storage: Supabase Storage or Cloudflare R2.
- [x] Text-to-speech: Fish Audio (Safi's voice, `FISH_API_KEY`) for the dashboard and the iPhone app; the device's own voice when it is not set up or not reachable (2026-12-02).
- [x] Agent model: Claude Haiku 5.5 through the AI Gateway (passed the first eval run; fast and cheap). Sonnet 5.5 stays an option (`AGENT_MODEL`) if the evals show Haiku missing rules.
- [x] The agent may submit a repair when the assignee says so and confirms (decided 2026-12-01; deficiency v3).
- [ ] Who may change workflows and checklists in the dashboard: today reviewers and admins.
- [ ] Which records workers may file directly.
- [x] How an urgent hazard reaches a supervisor at once: `urgent_when` in the workflow file (safety observation v2: risk level high) alerts every supervisor in the app and by email (2026-12-02). Phone push notifications later.
- [ ] Photo and voice-note retention period.
- [ ] Embedding model (the schema assumes 1536 dimensions). Search is full-text until this is chosen. See "Planned: smarter document search".
- [x] Document upload and chunking: dashboard upload (PDF, text), one passage per door, new revision supersedes the old one (2026-12-01). Scanned PDFs (no text) are refused until text recognition is added.
