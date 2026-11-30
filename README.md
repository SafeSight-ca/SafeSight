# SafeSight

Smart-glasses field assistant for construction crews: look up project information, capture
site issues, and follow checklists hands-free. The first workflow is reporting a deficiency
(door D214A) and tracking it through repair and supervisor approval.

## Layout

```
apps/web/            backend API + dashboard (Next.js on Vercel)           not created yet
apps/ios/            iOS app that drives the Meta glasses                  not created yet
packages/tools/      contracts for the 11 agent tools (TypeScript)
config/workflows/    task rules: statuses, transitions, roles, prompts (JSON)
supabase/            database migration + demo seed data
seed/                script that creates the demo users
scripts/             workflow validator, workflow-to-SQL loader, database tests
evals/               fixed test conversations for the agent
docs/                ARCHITECTURE.md, ROADMAP.md
```

## First run

```bash
npm install
npm run check        # validates workflows, tests the schema in a local Postgres, type-checks
```

## Set up Supabase

1. Create a Supabase project. Copy `.env.example` to `.env` and fill in the keys.
2. Run `supabase/migrations/0001_core_schema.sql` in the SQL editor (or with the Supabase CLI).
3. Run `supabase/seed.sql`, then load the workflows:
   `node scripts/workflows-to-sql.mjs | psql "$DATABASE_URL"` (or paste the output in the SQL editor).
4. Create the demo users: `node --env-file=.env seed/create-demo-users.mjs`.
5. Create a **private** storage bucket named `evidence`.

Seed data is made up: Demo Tower, Level 2, Rooms 214 and 216, doors D214A / D214B / D216A,
and a hardware schedule (Rev C current, Rev B superseded).

## Changing a workflow

Edit or add a file in `config/workflows/`, run `npm run validate:workflows`, then reload it.
A published version is never overwritten (records pin the version they followed): raise
`"version"` in the file for any change that should apply to new records.

See `docs/ARCHITECTURE.md` and `docs/ROADMAP.md`.
