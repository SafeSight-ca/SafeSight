import Link from 'next/link';
import { Time } from './Time';

export function StatusPill({ label, phase }: { label: string; phase?: string }) {
  return <span className={`pill ${phase ?? 'active'}`}>{label}</span>;
}

export interface RecordRow {
  id: string; asset_tag: string | null; description: string | null; statusLabel: string; phase: string;
  locationPath?: string; photoUrl: string | null; captured_at: string; origin: string; delayedSeconds: number;
  type?: string; typeLabel?: string;
}

/** Nothing to show: the S mark and one calm line (brand voice: short, clear, practical). */
export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="empty">
      <img src="/brand/icon-black.svg" alt="" />
      <strong>{title}</strong>
      {children && <span>{children}</span>}
    </div>
  );
}

/** One record in a list: photo, door, what is wrong, where, status. `attention`: a person must decide. */
export function RecordCard({ r, attention }: { r: RecordRow; attention?: boolean }) {
  return (
    <Link href={`/records/${r.id}`} className={`row-card${attention ? ' attention' : ''}`}>
      {r.photoUrl ? <img className="thumb" src={r.photoUrl} alt="" /> : <div className="thumb">No photo</div>}
      <div>
        <div className="row-title">
          {r.asset_tag && <span className="pill tag" style={{ marginRight: 8 }}>{r.asset_tag}</span>}
          {r.type && r.type !== 'deficiency' && <span className="pill kind" style={{ marginRight: 8 }}>{r.typeLabel}</span>}
          {r.description || <em>No description yet</em>}
        </div>
        <div className="row-meta">
          <span>{r.locationPath}</span>
          <span>Captured <Time value={r.captured_at} mode="relative" /></span>
          {r.delayedSeconds > 300 && <span className="pill bad">Arrived {Math.round(r.delayedSeconds / 60)} min late</span>}
          {r.origin === 'ai_suggested_pending' && <span className="pill ai">AI suggestion</span>}
        </div>
      </div>
      <StatusPill label={r.statusLabel} phase={r.phase} />
    </Link>
  );
}
