# SafeSight usage analytics

PostHog project: https://us.posthog.com/project/785914

The free project receives events from safesight.ca and app.safesight.ca, separated
by the `surface` property (`website` or `app`). Preview deployments and localhost
do not send events. The public project token is an ingestion-only token, not an
account credential. No new private API key is needed.

The browser loader uses PostHog's asynchronous snippet queue and official CDN.
The matching shared loader is also tracked in the app's `apps/web/public/` folder.
Keep both copies in sync. Each app emits a pageview after the loader is ready and
when its Next.js pathname changes.

Website events: `$pageview`, `app_opened`, `contact_clicked`, `inquiry_prepared`,
`inquiry_copied`, `inquiry_downloaded`, `inquiry_email_opened`.
An inquiry action is not proof that an email was sent.

App events: `$pageview`, `sign_in_started`, `assistant_turn_started`,
`assistant_turn_completed`, `evidence_saved`, `report_started`, `report_submitted`,
`record_decision_completed`. Milestones are recorded after successful tool/action
results. The first version covers browser interactions; it does not instrument
separate glasses/mobile API clients or backend model usage.

Errors use `$exception` with a fixed category and page template. Error messages,
stack contents and request bodies are excluded. This limits detailed debugging
but identifies which workflow needs investigation.

Privacy: cookieless server hashing is enabled in the project and SDK. No person
profiles, replay, heatmaps, autocapture, surveys or feature flags are enabled by
this code. A strict property allowlist removes content, IDs, form values, query
strings and URL fragments. App paths become templates. DNT/GPC prevent loading.
Cookieless daily IDs cannot support reliable cross-day retention analysis. IP and
user agent reach the US ingestion endpoint for hashing; they are not eliminated
from the network request itself. See the published privacy notice.

Run `node --test scripts/analytics.test.cjs` for the privacy boundary checks.
GitHub Pages CI also runs them before type checking and building the website.
Verify live delivery in PostHog Activity after deployments. Ad blockers and
privacy signals can intentionally prevent collection.
