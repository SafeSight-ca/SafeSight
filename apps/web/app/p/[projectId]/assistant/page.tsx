import { projectPage } from '@/lib/page-context';
import { listLocations } from '@/lib/services/places';
import { withActor } from '@/lib/db';
import { actorOf } from '@/lib/context';
import { SESSION_IDLE_MINUTES, type AgentState } from '@/lib/agent/session';
import { AssistantChat, type ChatLine } from '@/components/AssistantChat';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Ask Safi' };

type Msg = { role: string; content: unknown };

/** What was said so far in the current conversation (text only), so a reload keeps it. */
function linesOf(messages: Msg[]): ChatLine[] {
  const out: ChatLine[] = [];
  for (const m of messages) {
    if (m.role === 'user' && typeof m.content === 'string') out.push({ who: 'you', text: m.content });
    if (m.role === 'assistant') {
      const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content as Array<{ type: string; text?: string }>);
      const text = parts.filter((p) => p.type === 'text' && p.text).map((p) => p.text).join(' ').trim();
      if (text) out.push({ who: 'agent', text });
    }
  }
  return out.slice(-40);
}

export default async function AssistantPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx } = await projectPage(projectId);
  const [{ locations }, session] = await Promise.all([
    listLocations(ctx, { projectId }),
    withActor(ctx.db, actorOf(ctx), async (tx) => {
      const [s] = await tx.query<{ state: AgentState; messages: Msg[] }>(
        `select state, messages from agent_sessions where project_id = $1 and user_id = $2
           and updated_at > now() - make_interval(mins => $3) order by updated_at desc limit 1`,
        [projectId, ctx.userId, SESSION_IDLE_MINUTES]);
      return s;
    }),
  ]);
  const rooms = (locations as Array<{ id: string; name: string; kind: string; qr_code: string | null }>)
    .filter((l) => l.qr_code).map((l) => ({ name: l.name, qr: l.qr_code! }));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Ask Safi</h1>
          <p className="sub">Safi is the SafeSight assistant, the same one as on the glasses. Type, talk, or add a photo. You and your supervisor make the decisions.</p>
        </div>
      </div>
      <AssistantChat projectId={projectId} rooms={rooms} initialLines={session ? linesOf(session.messages) : []} initialState={session?.state ?? {}} />
    </>
  );
}
