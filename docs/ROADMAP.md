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
| 7 | Offline and sync | Capture in airplane mode, reconnect: one copy of each item, correct times |
| 8 | Second workflow (safety observation) as new files only, then a step-based checklist (commissioning) **(built 2026-12-01: `safety_observation.json` with its own fields, no agent code for it; door commissioning checklist with readings, photos and failed steps that become deficiency drafts; dashboard Checklists tab; tests pass on PGlite and Postgres. Evals pass with Haiku: checklist 6/6 turns, safety observation 3/3, after one fix for a repeated answer on the photo turn)** | No agent code changes for the first; the step engine for the second |
| 9 | Repair by voice, more checklists, PDF reports, editing workflows and checklists in the dashboard **(built 2026-12-01: deficiency v3 lets the assignee submit a repair by voice after a read-back and a yes; fire door inspection and a room-level daily safety walk; PDF report for a record and for a checklist; Setup tab with versioned saves. 45 tests pass on PGlite and Postgres. To do: evals `repair` and `safety-walk` with the real model)** | A contractor finishes a repair hands-free; a supervisor changes a checklist without editing files |
| 10 | Project setup in the dashboard: new projects, places and any kind of item, spreadsheet import, QR labels, people and roles **(built 2026-12-01: 50 tests pass on PGlite and Postgres; tried in a browser: import, labels (all codes decode), adding a person, a new project)** | A new site is set up and its people can sign in, without editing files |
| 11 | Dashboard navigation in four sections: Today, Work (To review · Open work · All records), Checklists, Site (Places · Documents); Ask assistant button; Setup gear for supervisors and admins; contractors see only their work; phone menu **(built 2026-12-01; old addresses still work)** | Each person finds their work in one or two clicks |

## After the MVP: toward the full product

- Handover workflow; project-wide exports. (Shift summary, and PDF reports for a record or a checklist, are in the dashboard.)
- Workflow editor as a form (today: JSON with a plain-language view; checklists already have a form).
- Integrations with a company's issue register and document system.
- Several companies in one installation; Android.
- AI-suggested hazards from photos (links to the VLM research); indoor positioning; overlays.
- Local model option on the DGX Spark if a customer needs data to stay in-house.

## Open decisions

- [ ] File storage: Supabase Storage or Cloudflare R2.
- [x] Text-to-speech: iOS AVSpeechSynthesizer for now (no service needed). Revisit for a more natural voice.
- [x] Agent model: Claude Haiku 5.5 through the AI Gateway (passed the first eval run; fast and cheap). Sonnet 5.5 stays an option (`AGENT_MODEL`) if the evals show Haiku missing rules.
- [x] The agent may submit a repair when the assignee says so and confirms (decided 2026-12-01; deficiency v3).
- [ ] Who may change workflows and checklists in the dashboard: today reviewers and admins.
- [ ] Which records workers may file directly; how an urgent hazard reaches a supervisor at once.
- [ ] Photo and voice-note retention period.
- [ ] Embedding model (the schema assumes 1536 dimensions). Search is full-text until this is chosen.
- [x] Document upload and chunking: dashboard upload (PDF, text), one passage per door, new revision supersedes the old one (2026-12-01). Scanned PDFs (no text) are refused until text recognition is added.
