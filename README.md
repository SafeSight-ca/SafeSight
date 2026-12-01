# SafeSight

Smart-glasses field assistant for construction crews: look up project information, capture
site issues, and follow checklists hands-free. The first workflow is reporting a deficiency
(door D214A) and tracking it through repair and supervisor approval.

## Layout

```
apps/web/            backend API (done) + dashboard (phase 3), Next.js on Vercel
apps/ios/            iOS app that drives the Meta glasses                  not created yet
packages/tools/      contracts for the agent tools (TypeScript)
config/workflows/    record types: statuses, transitions, roles, fields (JSON)
config/checklists/   step-by-step checklists, for example door commissioning (JSON)
supabase/            database migration + demo seed data
seed/                script that creates the demo users
scripts/             workflow validator, workflow-to-SQL loader, database tests
evals/               fixed test conversations for the agent
docs/                ARCHITECTURE.md, ROADMAP.md
```

## First run

```bash
npm install
npm run check        # validates workflows, tests schema + API in a local Postgres, type-checks
```

## Set up Supabase

1. Create a Supabase project and a **private** storage bucket named `evidence`.
2. Copy `.env.example` to `.env` and fill in the keys.
3. `npm run db:setup`: runs the migrations, loads the demo data and the workflows. Safe to run again.
4. `npm run db:users`: creates the four demo users (passwords in `seed/.demo-users.json`, git-ignored).
5. `npm run dev`, then `npm run smoke` in a second terminal: runs the whole D214A demo
   against your real Supabase.

Seed data is made up: Demo Tower, Level 2, Rooms 214 and 216, doors D214A / D214B / D216A,
and a hardware schedule (Rev C current, Rev B superseded).

## Setting up a real project

In the dashboard, **Setup** (supervisors and admins):

1. Top-bar menu: **New project…** (you become its admin; checklists and record types are copied in).
2. **Places and items**: add buildings, levels, rooms, areas and the items in them (doors, windows,
   panels, equipment), or import a CSV (download the template there). Then **Download labels** and
   put the QR labels up.
3. **People**: add each person with their email and role. Give them the temporary password shown.

## Changing a workflow

In the dashboard: **Setup** tab, then the record type. Or edit or add a file in
`config/workflows/`, run `npm run validate:workflows`, then `npm run db:setup`.
A published version is never overwritten (records pin the version they followed): raise
`"version"` in the file for any change that should apply to new records.

## Changing a checklist

In the dashboard: **Setup** tab (reviewers and admins). A save is a new version; checklists
already started keep the version they began with. Use "Download JSON" to keep `config/` in step.

Or in files: edit or add a file in `config/checklists/`, run `npm run validate:checklists`, then
`npm run db:setup` to load it. Raise `"version"` for a change. Both ways use the same rules
(`packages/tools/src/config-check.js`).

See `docs/ARCHITECTURE.md` and `docs/ROADMAP.md`.
