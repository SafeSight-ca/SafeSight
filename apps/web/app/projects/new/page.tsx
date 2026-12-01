import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireSession } from '@/lib/session';
import { getMe } from '@/lib/services/me';
import { Shell } from '@/components/Shell';
import { ProjectForm } from '@/components/ProjectForm';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'New project' };

export default async function NewProject() {
  const ctx = await requireSession();
  const me = await getMe(ctx);
  const leads = me.projects.filter((p) => p.role === 'reviewer' || p.role === 'admin') as Array<{ id: string; name: string }>;
  if (!leads.length) notFound();
  return (
    <Shell projectId={leads[0].id} projectName={leads[0].name} userName={me.user.name} projects={me.projects as Array<{ id: string; name: string; role: string }>}>
      <p className="back"><Link href={`/p/${leads[0].id}/setup`}>← Project setup</Link></p>
      <div className="page-head">
        <div>
          <h1>New project</h1>
          <p className="sub">You will be its admin. Next you add its places, items and people.</p>
        </div>
      </div>
      <div style={{ maxWidth: 560 }}>
        <ProjectForm canEdit initial={{ name: '', timeZone: null, cameraEnabled: true }} copyOptions={leads.map((p) => ({ id: p.id, name: p.name }))} />
      </div>
    </Shell>
  );
}
