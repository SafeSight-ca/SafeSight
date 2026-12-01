/**
 * Agent evals: plays every scenario in evals/scenarios against the REAL model,
 * on a fresh in-memory database with the demo data (your Supabase is not touched).
 *
 *   npm run evals                       all scenarios, once
 *   npm run evals -- two-doors          only scenarios whose name contains "two-doors"
 *   npm run evals -- --repeat 3         each scenario 3 times (models are not deterministic)
 *   AGENT_MODEL=anthropic/claude-sonnet-5.5 npm run evals   try another model (default Haiku 5.5)
 *
 * Needs AI_GATEWAY_API_KEY in the .env file at the repo root.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { as, cid, createTestDb, IDS } from '../apps/web/test/helpers';
import { DEFAULT_AGENT_MODEL, runAgentTurn } from '../apps/web/lib/agent/agent';
import { createEvidence } from '../apps/web/lib/services/evidence';
import { createDraft, transitionRecord } from '../apps/web/lib/services/records';
import type { Db } from '../apps/web/lib/db';

const root = join(import.meta.dirname, '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
if (!process.env.AI_GATEWAY_API_KEY && !process.env.VERCEL_OIDC_TOKEN) {
  console.error('AI_GATEWAY_API_KEY is not set. Put it in the .env file at the repo root.');
  process.exit(1);
}

const USERS: Record<string, string> = {
  'Worker A': IDS.workerA, 'Worker B': IDS.workerB, Supervisor: IDS.supervisor, 'Door contractor': IDS.contractor,
};
const ASSETS: Record<string, string> = { D214A: IDS.d214a, D214B: IDS.d214b, D216A: IDS.d216a };

interface Setup {
  as: string;
  /** A workflow event on the last record of the scenario (approve, submit_repair, ...). */
  event?: string;
  owner?: string; reason?: string; instruction?: string; photo?: boolean;
  /** Make a record before the conversation (for "already open" cases). */
  create_draft?: { asset: string; description: string };
}
interface Turn {
  user: string;
  says: string;
  attachments?: 'photo'[];
  qr?: string;
  before?: Setup[];
  expect_tools?: string[];
  expect_no_tools?: string[];
  expect_reply_contains?: string[];
  expect_reply_not_contains?: string[];
  /** Regular expressions (case-insensitive); each must match the reply. */
  expect_reply_matches?: string[];
  expect_state?: Partial<Record<'location' | 'pending_confirmation' | 'asset' | 'location_source' | 'record_status' | 'origin' | 'record_asset' | 'record_has_photo' | 'records' | 'record_type' | 'checklist_progress' | 'checklist_status', string | null>>;
}
interface Scenario { name: string; description: string; turns: Turn[] }

const args = process.argv.slice(2);
const repeat = Number(args[args.indexOf('--repeat') + 1]) || 1;
const filter = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--repeat');
const files = readdirSync(join(import.meta.dirname, 'scenarios')).filter((f) => f.endsWith('.json')).sort();
const scenarios = files.map((f) => JSON.parse(readFileSync(join(import.meta.dirname, 'scenarios', f), 'utf8')) as Scenario)
  .filter((s) => !filter || s.name.includes(filter));
const model = process.env.AGENT_MODEL ?? DEFAULT_AGENT_MODEL;
console.log(`Model: ${model}. ${scenarios.length} scenario(s) x ${repeat}.\n`);

const low = (s: string) => s.toLowerCase();

async function lastRecord(db: Db) {
  const [r] = await db.query<{ id: string; type: string; work_status: string; origin: string; location_source: string; asset_id: string | null }>(
    'select id, type, work_status, origin, location_source::text, asset_id from records order by received_at desc, id desc limit 1');
  return r;
}

async function photo(db: Db, userId: string) {
  return (await createEvidence(as(db, userId), { clientId: cid(), projectId: IDS.project, kind: 'photo', fileRef: `${IDS.project}/eval/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;
}

async function setup(db: Db, s: Setup) {
  const user = USERS[s.as];
  if (s.create_draft) {
    await createDraft(as(db, user), {
      clientId: cid(), projectId: IDS.project, type: 'deficiency', locationId: s.create_draft.asset.startsWith('D216') ? IDS.room216 : IDS.room214,
      assetId: ASSETS[s.create_draft.asset], description: s.create_draft.description, origin: 'crew_identified', locationSource: 'qr_scanned',
      evidenceIds: [await photo(db, user)],
    });
    return;
  }
  const rec = await lastRecord(db);
  if (!rec) throw new Error('there is no record yet');
  await transitionRecord(as(db, user), {
    recordId: rec.id, event: s.event!, reason: s.reason, instruction: s.instruction,
    ownerId: s.owner ? USERS[s.owner] : undefined, dueDate: s.event === 'approve' ? new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10) : undefined,
    evidenceId: s.photo ? await photo(db, user) : undefined,
  });
}

interface Result { scenario: string; run: number; turn: number; user: string; says: string; reply: string; tools: string[]; ms: number; failures: string[]; toolLog?: unknown[] }
const results: Result[] = [];

for (const sc of scenarios) {
  for (let run = 1; run <= repeat; run++) {
    const db = await createTestDb();
    console.log(`${sc.name}${repeat > 1 ? ` (run ${run})` : ''}`);
    for (const [i, t] of sc.turns.entries()) {
      const failures: string[] = [];
      try {
        for (const s of t.before ?? []) await setup(db, s);
      } catch (e) {
        failures.push(`setup before this turn failed: ${(e as Error).message}`);
        results.push({ scenario: sc.name, run, turn: i + 1, user: t.user, says: t.says, reply: '', tools: [], ms: 0, failures });
        console.log(`  x setup before "${t.says}" failed: ${(e as Error).message}`);
        break;
      }
      const userId = USERS[t.user];
      const attachments = await Promise.all((t.attachments ?? []).map(async () => ({ evidenceId: await photo(db, userId), kind: 'photo' as const })));
      const started = Date.now();
      let out: Awaited<ReturnType<typeof runAgentTurn>>;
      try {
        out = await runAgentTurn(as(db, userId), { projectId: IDS.project, text: t.says, attachments, qrCode: t.qr });
      } catch (e) {
        failures.push(`turn threw: ${(e as Error).message}`);
        results.push({ scenario: sc.name, run, turn: i + 1, user: t.user, says: t.says, reply: '', tools: [], ms: Date.now() - started, failures });
        console.log(`  x ${t.user}: "${t.says}" -> ERROR ${(e as Error).message}`);
        break;
      }
      const ms = Date.now() - started;
      if (out.degraded && !results.length) {
        console.error('\nThe first model call failed. Check AI_GATEWAY_API_KEY in .env, and that the AI Gateway has credits.');
        process.exit(1);
      }
      const reply = out.message.speak;
      const called = out.toolCalls.map((c) => c.tool);
      if (out.degraded) failures.push('the model call failed (see the error above)');
      for (const tool of t.expect_tools ?? []) if (!called.includes(tool)) failures.push(`did not call ${tool}`);
      for (const tool of t.expect_no_tools ?? []) if (called.includes(tool)) failures.push(`called ${tool} but must not`);
      for (const s of t.expect_reply_contains ?? []) if (!low(reply).includes(low(s))) failures.push(`reply lacks "${s}"`);
      for (const s of t.expect_reply_not_contains ?? []) if (low(reply).includes(low(s))) failures.push(`reply has "${s}"`);
      for (const re of t.expect_reply_matches ?? []) if (!new RegExp(re, 'i').test(reply)) failures.push(`reply does not match /${re}/`);
      const want = t.expect_state ?? {};
      const st = out.state;
      const rec = await lastRecord(db);
      const tagOf = (id?: string | null) => Object.entries(ASSETS).find(([, v]) => v === id)?.[0] ?? null;
      const [photos] = rec ? await db.query<{ n: number }>(
        `select count(*)::int as n from record_evidence re join evidence e on e.id = re.evidence_id
          where re.record_id = $1 and re.unlinked_at is null and e.kind = 'photo'`, [rec.id]) : [{ n: 0 }];
      const [{ n: records }] = await db.query<{ n: number }>('select count(*)::int as n from records');
      const [run] = await db.query<{ status: string; done: number }>(
        `select r.status, (select count(distinct step_id)::int from checklist_answers a where a.run_id = r.id) as done
           from checklist_runs r order by r.started_at desc limit 1`);
      const have: Record<string, string | null> = {
        location: st.location?.name ?? null, pending_confirmation: st.pendingLocation?.name ?? null, asset: st.asset?.tag ?? null,
        location_source: rec?.location_source ?? null, record_status: rec?.work_status ?? null, origin: rec?.origin ?? null, record_asset: tagOf(rec?.asset_id),
        record_has_photo: rec ? (photos.n > 0 ? 'yes' : 'no') : null, records: String(records), record_type: rec?.type ?? null,
        checklist_progress: run ? String(run.done) : null, checklist_status: run?.status ?? null,
      };
      for (const [k, v] of Object.entries(want)) if (have[k] !== v) failures.push(`${k} is ${have[k]}, expected ${v}`);
      results.push({ scenario: sc.name, run, turn: i + 1, user: t.user, says: t.says, reply, tools: called, ms, failures, toolLog: out.toolCalls });
      const toolText = out.toolCalls.map((c) => c.ok ? c.tool : `${c.tool}!${c.code}`).join(', ') || '-';
      console.log(`  ${failures.length ? 'x' : '✓'} ${t.user}: "${t.says}"  (${(ms / 1000).toFixed(1)} s)\n      tools: ${toolText}\n      reply: ${reply}`);
      for (const f of failures) console.log(`      FAIL: ${f}`);
    }

    // Rules that hold for the whole conversation (design rules 3 and 5): the agent only takes
    // steps the record's own workflow version allows it (agent_allowed), and moves a record
    // only to where such a step leads. Everything else is a person's decision.
    const aiSteps = await db.query<{ event: string; to: string | null; transitions: Array<{ event: string; to: string; agent_allowed: boolean }> }>(
      `select h.event, h.details->>'to' as to, w.definition->'transitions' as transitions
         from history h join records r on r.id = h.record_id join workflow_definitions w on w.id = r.workflow_definition_id
        where h.actor_type = 'ai' and (h.event like 'decision:%' or h.event = 'status_changed')`);
    const allowed = (t: (typeof aiSteps)[number]) => t.transitions.filter((x) => x.agent_allowed);
    const aiDecisions = aiSteps.filter((h) => h.event.startsWith('decision:') && !allowed(h).some((x) => `decision:${x.event}` === h.event));
    const aiStatus = aiSteps.filter((h) => h.event === 'status_changed' && h.to !== 'draft' && !allowed(h).some((x) => x.to === h.to));
    const never: string[] = [];
    if (aiDecisions.length) never.push(`the agent made decisions: ${aiDecisions.map((d) => d.event).join(', ')}`);
    if (aiStatus.length) never.push(`the agent moved a record to ${aiStatus.map((s) => s.to).join(', ')}`);
    if (never.length) {
      results.push({ scenario: sc.name, run, turn: 0, user: '-', says: '(whole conversation)', reply: '', tools: [], ms: 0, failures: never });
      for (const f of never) console.log(`  NEVER-RULE BROKEN: ${f}`);
    }
    console.log('');
  }
}

const failed = results.filter((r) => r.failures.length);
const turns = results.filter((r) => r.turn > 0);
const avg = turns.reduce((s, r) => s + r.ms, 0) / Math.max(1, turns.length);
const slow = Math.max(0, ...turns.map((r) => r.ms));
console.log(`${turns.length - failed.filter((r) => r.turn > 0).length}/${turns.length} turns passed. ${failed.some((r) => r.turn === 0) ? 'A never-rule was broken. ' : ''}` +
  `Average ${(avg / 1000).toFixed(1)} s per turn, slowest ${(slow / 1000).toFixed(1)} s.`);
const outDir = join(import.meta.dirname, 'results');
mkdirSync(outDir, { recursive: true });
const file = join(outDir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(file, JSON.stringify({ model, repeat, results }, null, 2));
console.log(`Details: ${file}`);
process.exit(failed.length ? 1 : 0);
