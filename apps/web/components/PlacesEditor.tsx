'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  addAssetAction, addLocationAction, deleteAssetAction, deleteLocationAction, importPlacesAction, updateAssetAction, updateLocationAction,
} from '@/app/p/[projectId]/setup/actions';
import type { ImportResult, Kind, PlaceNode } from '@/lib/services/project-setup';

const KIND_LABEL: Record<Kind, string> = { building: 'Building', level: 'Level', room: 'Room', area: 'Area' };
const CHILD_KIND: Record<Kind, Kind> = { building: 'level', level: 'room', room: 'area', area: 'area' };
const COMMON_TYPES = ['door', 'window', 'electrical panel', 'fire extinguisher', 'fire damper', 'light fixture', 'plumbing fixture', 'hvac unit', 'pump', 'equipment'];
const TEMPLATE = 'building,level,room,area,tag,type,description\nBuilding A,Level 1,Room 101,,D101A,door,Main entry\nBuilding A,Level 1,Room 101,,W101-1,window,\nBuilding A,Level 1,,Corridor 1,EP-1A,electrical panel,\n';

type Open = { node: string; what: 'place' | 'item' | 'rename' } | { item: string } | null;
type Item = PlaceNode['assets'][number];

/** Places as a tree with the items in each; add, rename, move and remove; spreadsheet import; QR labels. */
export function PlacesEditor({ projectId, roots, types, canEdit }: { projectId: string; roots: PlaceNode[]; types: string[]; canEdit: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const allPlaces = useMemo(() => {
    const out: Array<{ id: string; path: string }> = [];
    const walk = (ns: PlaceNode[]) => ns.forEach((n) => { out.push({ id: n.id, path: n.path }); walk(n.children); });
    walk(roots);
    return out;
  }, [roots]);
  const typeList = useMemo(() => [...new Set([...types, ...COMMON_TYPES])], [types]);

  async function run(p: Promise<{ ok: boolean; message?: string }>, ok?: string) {
    const out = await p;
    setMsg(out.ok ? (ok ? { ok: true, text: ok } : null) : { ok: false, text: out.message ?? 'Not saved.' });
    if (out.ok) { setOpen(null); router.refresh(); }
    return out.ok;
  }

  const toggle = (id: string) => setCollapsed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  function ItemRow({ a }: { a: Item }) {
    const editing = open && 'item' in open && open.item === a.id;
    if (editing) return <li className="item-row editing"><ItemForm item={a} onCancel={() => setOpen(null)} /></li>;
    return (
      <li className="item-row">
        <span className="pill tag">{a.tag}</span>
        <span className="item-type">{a.type}</span>
        {a.description && <span className="hint">{a.description}</span>}
        <code className="code-sm">{a.qr_code}</code>
        {canEdit && (
          <span className="row-tools">
            <button type="button" className="secondary small" onClick={() => setOpen({ item: a.id })}>Edit</button>
            <button type="button" className="danger small" onClick={() => window.confirm(`Remove ${a.tag}?`) && run(deleteAssetAction(projectId, a.id), `${a.tag} removed.`)}>Remove</button>
          </span>
        )}
      </li>
    );
  }

  function ItemForm({ item, placeId, onCancel }: { item?: Item; placeId?: string; onCancel: () => void }) {
    const [f, setF] = useState({ tag: item?.tag ?? '', type: item?.type ?? '', description: item?.description ?? '', locationId: placeId ?? '' });
    return (
      <form className="inline-form" onSubmit={(e) => {
        e.preventDefault();
        if (item) run(updateAssetAction(projectId, { assetId: item.id, tag: f.tag, type: f.type, description: f.description || null, ...(f.locationId ? { locationId: f.locationId } : {}) }), 'Saved.');
        else run(addAssetAction(projectId, { locationId: placeId!, tag: f.tag, type: f.type, description: f.description || undefined }), `${f.tag} added.`);
      }}>
        <input placeholder="Tag, e.g. D101A" value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })} required autoFocus />
        <input placeholder="Type, e.g. window" list="asset-types" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} required />
        <input placeholder="Description (optional)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        {item && (
          <select value={f.locationId} onChange={(e) => setF({ ...f, locationId: e.target.value })} aria-label="Move to">
            <option value="">Keep it where it is</option>
            {allPlaces.map((p) => <option key={p.id} value={p.id}>Move to {p.path}</option>)}
          </select>
        )}
        <button className="primary small">{item ? 'Save' : 'Add item'}</button>
        <button type="button" className="secondary small" onClick={onCancel}>Cancel</button>
      </form>
    );
  }

  function PlaceForm({ parent, node, onCancel }: { parent?: PlaceNode | null; node?: PlaceNode; onCancel: () => void }) {
    const [kind, setKind] = useState<Kind>(node?.kind ?? (parent ? CHILD_KIND[parent.kind] : 'building'));
    const [name, setName] = useState(node?.name ?? '');
    const [parentId, setParentId] = useState<string>('__keep');
    return (
      <form className="inline-form" onSubmit={(e) => {
        e.preventDefault();
        if (node) run(updateLocationAction(projectId, { locationId: node.id, name, kind, ...(parentId !== '__keep' ? { parentId: parentId || null } : {}) }), 'Saved.');
        else run(addLocationAction(projectId, { parentId: parent?.id ?? null, kind, name }), `${name} added.`);
      }}>
        <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} aria-label="Kind">
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
        <input placeholder={kind === 'room' ? 'e.g. Room 101' : kind === 'level' ? 'e.g. Level 1' : kind === 'area' ? 'e.g. Corridor 1' : 'e.g. Building A'} value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        {node && (
          <select value={parentId} onChange={(e) => setParentId(e.target.value)} aria-label="Move to">
            <option value="__keep">Keep it where it is</option>
            <option value="">Move to the top</option>
            {allPlaces.filter((p) => p.id !== node.id && !p.path.startsWith(`${node.path} / `)).map((p) => <option key={p.id} value={p.id}>Move into {p.path}</option>)}
          </select>
        )}
        <button className="primary small">{node ? 'Save' : 'Add'}</button>
        <button type="button" className="secondary small" onClick={onCancel}>Cancel</button>
      </form>
    );
  }

  function Place({ n, depth }: { n: PlaceNode; depth: number }) {
    const isOpen = (what: 'place' | 'item' | 'rename') => open && 'node' in open && open.node === n.id && open.what === what;
    const hidden = collapsed.has(n.id);
    const count = n.children.length + n.assets.length;
    return (
      <li className={`place depth-${Math.min(depth, 3)}`}>
        {isOpen('rename') ? <PlaceForm node={n} onCancel={() => setOpen(null)} /> : (
          <div className="place-row">
            <button type="button" className="twisty" onClick={() => toggle(n.id)} aria-label={hidden ? 'Show' : 'Hide'} disabled={!count}>{count ? (hidden ? '▸' : '▾') : '·'}</button>
            <span className={`pill kind-${n.kind}`}>{KIND_LABEL[n.kind]}</span>
            <strong>{n.name}</strong>
            {n.used > 0 && <span className="hint">{n.used} record{n.used === 1 ? '' : 's'}</span>}
            <code className="code-sm">{n.qr_code}</code>
            {canEdit && (
              <span className="row-tools">
                <button type="button" className="secondary small" onClick={() => setOpen({ node: n.id, what: 'place' })}>+ Place</button>
                <button type="button" className="secondary small" onClick={() => setOpen({ node: n.id, what: 'item' })}>+ Item</button>
                <button type="button" className="secondary small" onClick={() => setOpen({ node: n.id, what: 'rename' })}>Edit</button>
                <button type="button" className="danger small" onClick={() => window.confirm(`Remove ${n.name}?`) && run(deleteLocationAction(projectId, n.id), `${n.name} removed.`)}>Remove</button>
              </span>
            )}
          </div>
        )}
        {isOpen('place') && <div className="place-sub"><PlaceForm parent={n} onCancel={() => setOpen(null)} /></div>}
        {isOpen('item') && <div className="place-sub"><ItemForm placeId={n.id} onCancel={() => setOpen(null)} /></div>}
        {!hidden && n.assets.length > 0 && <ul className="items">{n.assets.map((a) => <ItemRow key={a.id} a={a} />)}</ul>}
        {!hidden && n.children.length > 0 && <ul className="places">{n.children.map((c) => <Place key={c.id} n={c} depth={depth + 1} />)}</ul>}
      </li>
    );
  }

  return (
    <div className="grid-side wide-side">
      <section className="section">
        <datalist id="asset-types">{typeList.map((t) => <option key={t} value={t} />)}</datalist>
        {msg && <div className={msg.ok ? 'notice ok' : 'problems'}>{msg.text}</div>}
        {roots.length === 0 && <p className="hint">Nothing yet. Add a building, or import a spreadsheet.</p>}
        <ul className="places root">{roots.map((n) => <Place key={n.id} n={n} depth={0} />)}</ul>
        {canEdit && (open && 'node' in open && open.node === '__top'
          ? <PlaceForm parent={null} onCancel={() => setOpen(null)} />
          : <button type="button" className="secondary" onClick={() => setOpen({ node: '__top', what: 'place' })}>Add a building or area</button>)}
      </section>
      <aside className="form-stack">
        {canEdit && <ImportCard projectId={projectId} onDone={() => router.refresh()} />}
        {canEdit && <QrCard projectId={projectId} places={allPlaces} />}
      </aside>
    </div>
  );
}

function ImportCard({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const [csv, setCsv] = useState('');
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function go(dryRun: boolean) {
    setBusy(true);
    setMsg(null);
    const out = await importPlacesAction(projectId, csv, dryRun);
    setBusy(false);
    if (!out.ok) { setMsg({ ok: false, text: out.message }); return; }
    if (dryRun) { setPreview(out.result); return; }
    const r = out.result;
    setMsg({ ok: true, text: `Imported: ${r.newPlaces.length} new places, ${r.newAssets.length} new items, ${r.changedAssets.length} changed.${r.errors.length ? ` ${r.errors.length} rows skipped.` : ''}` });
    setPreview(null); setCsv(''); setFile('');
    onDone();
  }

  const list = (title: string, xs: string[]) => xs.length ? (
    <details><summary>{title} ({xs.length})</summary><ul>{xs.slice(0, 50).map((x) => <li key={x}>{x}</li>)}{xs.length > 50 && <li>…and {xs.length - 50} more</li>}</ul></details>
  ) : null;

  return (
    <section className="card section form-stack">
      <h2>Import a spreadsheet</h2>
      <p className="hint">Columns: building, level, room, area, tag, type, description. Save it as CSV from Excel or Google Sheets. A row with no tag adds just the place. A tag you have already is moved or updated.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <a className="btn" href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`} download="safesight-places-template.csv">Template</a>
        <a className="btn" href={`/p/${projectId}/setup/places/export`}>Export what is here</a>
      </div>
      <label className="field">CSV file
        <input type="file" accept=".csv,text/csv" onChange={async (e) => {
          const f = e.target.files?.[0];
          setPreview(null); setMsg(null);
          if (f) { setFile(f.name); setCsv(await f.text()); }
        }} />
      </label>
      {file && <p className="hint">{file}: {csv.split(/\r?\n/).filter((l) => l.trim()).length - 1} rows</p>}
      {preview && (
        <div className="preview">
          <strong>If you import:</strong> {preview.newPlaces.length} new places, {preview.newAssets.length} new items, {preview.changedAssets.length} changed, {preview.unchanged} the same.
          {list('New places', preview.newPlaces)}
          {list('New items', preview.newAssets)}
          {list('Changed items', preview.changedAssets)}
          {preview.errors.length > 0 && (
            <div className="problems"><strong>{preview.errors.length} rows will be skipped:</strong>
              <ul>{preview.errors.slice(0, 30).map((e) => <li key={e.line}>Line {e.line}: {e.message}</li>)}</ul></div>
          )}
        </div>
      )}
      {msg && <div className={msg.ok ? 'notice ok' : 'problems'}>{msg.text}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="secondary" disabled={!csv || busy} onClick={() => go(true)}>Check</button>
        <button type="button" className="primary" disabled={!preview || busy} onClick={() => go(false)}>{busy ? 'Working…' : 'Import'}</button>
      </div>
    </section>
  );
}

function QrCard({ projectId, places }: { projectId: string; places: Array<{ id: string; path: string }> }) {
  const [rooms, setRooms] = useState(true);
  const [items, setItems] = useState(true);
  const [buildings, setBuildings] = useState(false);
  const [under, setUnder] = useState('');
  const q = new URLSearchParams({ ...(rooms ? { rooms: '1' } : {}), ...(items ? { assets: '1' } : {}), ...(buildings ? { buildings: '1' } : {}), ...(under ? { under } : {}) });
  return (
    <section className="card section form-stack" id="qr">
      <h2>QR labels</h2>
      <p className="hint">10 labels a page (4 × 2 in, Avery 5163), or plain paper with cut lines. A worker scans one with the glasses: the assistant then knows the room, or the room and the item.</p>
      <label className="check"><input type="checkbox" checked={rooms} onChange={(e) => setRooms(e.target.checked)} /><span>Rooms and areas</span></label>
      <label className="check"><input type="checkbox" checked={items} onChange={(e) => setItems(e.target.checked)} /><span>Doors and other items</span></label>
      <label className="check"><input type="checkbox" checked={buildings} onChange={(e) => setBuildings(e.target.checked)} /><span>Buildings and levels</span></label>
      <label className="field">Only inside
        <select value={under} onChange={(e) => setUnder(e.target.value)}>
          <option value="">The whole project</option>
          {places.map((p) => <option key={p.id} value={p.id}>{p.path}</option>)}
        </select>
      </label>
      <div><a className={`btn${rooms || items || buildings ? '' : ' disabled'}`} href={`/p/${projectId}/setup/qr?${q}`}>Download labels (PDF)</a></div>
    </section>
  );
}
