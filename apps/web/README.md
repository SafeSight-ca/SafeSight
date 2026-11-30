# apps/web: backend API and dashboard (build phases 1 and 3)

Next.js on Vercel. One home for the API and the dashboard. Not created yet.

Planned structure:

```
app/api/        REST routes: records, evidence, locations, assets, actions, history, sync
app/api/agent/  agent endpoint (Vercel AI SDK ToolLoopAgent calling @safesight/tools)
app/(dashboard) review queue, action tracker, locations, shift summary, field record page
lib/transitions role-checked status changes, driven by config/workflows/*.json
lib/storage     one small file-storage module (Supabase Storage or Cloudflare R2)
```

Rules: every write is checked against the user's role here, never in the client or the
agent prompt. Set `app.current_user_id` inside each transaction so History is attributed.
