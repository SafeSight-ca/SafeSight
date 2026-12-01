'use client';

import { createContext, useContext, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  addAssetAction, addLocationAction, deleteAssetAction, deleteLocationAction, importPlacesAction, updateAssetAction, updateLocationAction,
} from '@/app/p/[projectId]/setup/actions';
import type { ImportResult, Kind, PlaceNode } from '@/lib/services/project-setup';

const KIND_LABEL: Record<Kind, string> = { building: 'Building', level: 'Level', room: 'Room', area: 'Area' };
/** Must match CHILD_KINDS in lib/services/project-setup.ts (the server checks it too). */
const CHILD_KINDS: Record<Kind | 'top', Kind[]> = {
  top: ['building', 'area'], building: ['level', 'room', 'area'], level: ['room', 'area'], room: ['area'], area: ['room', 'area'],
};
const PLACEHOLDER: Record<Kind, string> = { building: 'e.g. Building A', level: 'e.g. Level 1', room: 'e.g. Room 101', area: 'e.g. Corridor 1, Roof, Laydown yard' };
const COMMON_TYPES = ['door', 'window', 'electrical panel', 'fire extinguisher', 'fire damper', 'light fixture', 'plumbing fixture', 'hvac unit', 'pump', 'equipment'];
const TEMPLATE = 'building,level,room,area,tag,type,description\nBuilding A,Level 1,Room 101,,D101A,door,Main entry\nBuilding A,Level 1,Room 101,,W101-1,window,\nBuilding A,Level 1,,Corridor 1,EP-1A,electrical panel,\n';

type Item = PlaceNode['assets'][number];
type Open = { add: string; kind: 'place' | 'item' } | { edit: string } | { item: string } | null;

interface Ctx {
  projectId: string; canEdit: boolean; open: Open; setOpen: (o: Open) => void;
  run: (p: Promise<{ ok: boolean; message?: string }>, ok?: string) => Promise<boolean>;
  collapsed: Set<string>; toggle: (id: string, show?: boolean) => void;
  byId: Map<string, PlaceNode>; places: PlaceNode[];
}
const EditorCtx = createContext<Ctx | null>(null);
const useEditor = () => useContext(EditorCtx)!;

/** Places as a tree with the items in each: add inside, edit, move and remove; spreadsheet import; QR labels. */
export function PlacesEditor({ projectId, roots, types, canEdit }: { projectId: string; roots: PlaceNode[]; types: string[]; canEdit: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const { byId, places } = useMemo(() => {
    const m = new Map<string, PlaceNode>();
    const list: PlaceNode[] = [];
    const walk = (ns: PlaceNode[]) => ns.forEach((n) => { m.set(n.id, n); list.push(n); walk(n.children); });
    walk(roots);
    return { byId: m, places: list };
  }, [roots]);
  const typeList = useMemo(() => [...new Set([...types, ...COMMON_TYPES])], [types]);

  const ctx: Ctx = {
    projectId, canEdit, open, setOpen, byId, places, collapsed,
    toggle: (id, show) => setCollapsed((c) => { const n = new Set(c); if (show === true || (show === undefined && n.has(id))) n.delete(id); else n.add(id); return n; }),
    run: async (p, ok) => {
      const out = await p;
      setMsg(out.ok ? (ok ? { ok: true, text: ok } : null) : { ok: false, text: out.message ?? 'Not saved.' });
      if (out.ok) { setOpen(null); router.refresh(); }
      return out.ok;
    },
  };
  const addingTop = open && 'add' in open && open.add === '__top';

  return (
    <EditorCtx.Provider value={ctx}>
      <div className="grid-side wide-side">
        <section className="section">
          <datalist id="asset-types">{typeList.map((t) => <option key={t} value={t} />)}</datalist>
          {msg && <div className={msg.ok ? 'notice ok' : 'problems'}>{msg.text}</div>}
          {roots.length === 0 && <p className="hint">Nothing yet. Add a building (or a site area such as a yard), or import a spreadsheet.</p>}
          <ul className="places root">{roots.map((n) => <Place key={n.id} n={n} />)}</ul>
          {canEdit && (addingTop
            ? <PlaceForm parent={null} onCancel={() => setOpen(null)} />
            : <button type="button" className="secondary" onClick={() => setOpen({ add: '__top', kind: 'place' })}>Add a building or site area</button>)}
          {canEdit && <p className="hint nest-help">Inside a building: levels (or rooms and areas if it has one floor). Inside a level: rooms and areas. Items (doors, windows, panels …) can go in any place.</p>}
        </section>
        <aside className="form-stack">
          {canEdit && <ImportCard projectId={projectId} onDone={() => router.refresh()} />}
          {canEdit && <QrCard projectId={projectId} places={places} />}
        </aside>
      </div>
    </EditorCtx.Provider>
  );
}

function Place({ n }: { n: PlaceNode }) {
  const { canEdit, open, setOpen, run, collapsed, toggle, projectId, byId } = useEditor();
  const hidden = collapsed.has(n.id);
  const parentKind = n.parent_id ? byId.get(n.parent_id)?.kind ?? null : null;
  const misplaced = !CHILD_KINDS[parentKind ?? 'top'].includes(n.kind);
  const count = n.children.length + n.assets.length;
  const kinds = CHILD_KINDS[n.kind];
  const adding = open && 'add' in open && open.add === n.id ? open.kind : null;
  const editing = open && 'edit' in open && open.edit === n.id;
  const startAdd = (kind: 'place' | 'item') => { toggle(n.id, true); setOpen({ add: n.id, kind }); };
  return (
    <li className="place">
      {editing ? <PlaceForm node={n} onCancel={() => setOpen(null)} /> : (
        <div className="place-row">
          <button type="button" className="twisty" onClick={() => toggle(n.id)} aria-label={hidden ? 'Show what is inside' : 'Hide what is inside'} disabled={!count}>{count ? (hidden ? '▸' : '▾') : '·'}</button>
          <span className={`pill kind-${n.kind}`}>{KIND_LABEL[n.kind]}</span>
          <strong>{n.name}</strong>
          {misplaced && <span className="pill bad" title="Use Edit to change its kind or move it">A {n.kind} does not fit {parentKind ? `in a ${parentKind}` : 'at the top'}</span>}
          {hidden && count > 0 && <span className="hint">{count} inside</span>}
          {n.used > 0 && <span className="hint">{n.used} record{n.used === 1 ? '' : 's'}</span>}
          <code className="code-sm">{n.qr_code}</code>
          {canEdit && (
            <span className="row-tools">
              <button type="button" className="secondary small" onClick={() => startAdd('place')}>+ {kinds.length === 1 ? KIND_LABEL[kinds[0]] : kinds.map((k) => KIND_LABEL[k]).join(' / ')}</button>
              <button type="button" className="secondary small" onClick={() => startAdd('item')}>+ Item</button>
              <button type="button" className="secondary small" onClick={() => setOpen({ edit: n.id })}>Edit</button>
              <button type="button" className="danger small" onClick={() => window.confirm(`Remove ${n.name}?`) && run(deleteLocationAction(projectId, n.id), `${n.name} removed.`)}>Remove</button>
            </span>
          )}
        </div>
      )}
      {!hidden && (count > 0 || adding) && (
        <div className="inside">
          {adding === 'place' && <PlaceForm parent={n} onCancel={() => setOpen(null)} />}
          {adding === 'item' && <ItemForm placeId={n.id} placeName={n.name} onCancel={() => setOpen(null)} />}
          {n.assets.length > 0 && <ul className="items">{n.assets.map((a) => <ItemRow key={a.id} a={a} />)}</ul>}
          {n.children.length > 0 && <ul className="places">{n.children.map((c) => <Place key={c.id} n={c} />)}</ul>}
        </div>
      )}
    </li>
  );
}

function ItemRow({ a }: { a: Item }) {
  const { canEdit, open, setOpen, run, projectId } = useEditor();
  if (open && 'item' in open && open.item === a.id) return <li className="item-row editing"><ItemForm item={a} onCancel={() => setOpen(null)} /></li>;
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

function ItemForm({ item, placeId, placeName, onCancel }: { item?: Item; placeId?: string; placeName?: string; onCancel: () => void }) {
  const { run, projectId, places } = useEditor();
  const [f, setF] = useState({ tag: item?.tag ?? '', type: item?.type ?? '', description: item?.description ?? '', locationId: '' });
  return (
    <form className="inline-form" onSubmit={(e) => {
      e.preventDefault();
      if (item) run(updateAssetAction(projectId, { assetId: item.id, tag: f.tag, type: f.type, description: f.description || null, ...(f.locationId ? { locationId: f.locationId } : {}) }), 'Saved.');
      else run(addAssetAction(projectId, { locationId: placeId!, tag: f.tag, type: f.type, description: f.description || undefined }), `${f.tag} added to ${placeName}.`);
    }}>
      <span className="form-title">{item ? `Edit ${item.tag}` : `New item in ${placeName}`}</span>
      <input placeholder="Tag, e.g. D101A" value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })} required autoFocus />
      <input placeholder="Type, e.g. window" list="asset-types" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} required />
      <input placeholder="Description (optional)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      {item && (
        <select value={f.locationId} onChange={(e) => setF({ ...f, locationId: e.target.value })} aria-label="Move to">
          <option value="">Keep it where it is</option>
          {places.map((p) => <option key={p.id} value={p.id}>Move to {p.path}</option>)}
        </select>
      )}
      <button className="primary small">{item ? 'Save' : 'Add item'}</button>
      <button type="button" className="secondary small" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function PlaceForm({ parent, node, onCancel }: { parent?: PlaceNode | null; node?: PlaceNode; onCancel: () => void }) {
  const { run, projectId, places, byId } = useEditor();
  const currentParent = node ? (node.parent_id ? byId.get(node.parent_id) ?? null : null) : parent ?? null;
  const [parentId, setParentId] = useState<string>(currentParent?.id ?? '');
  const newParent = parentId ? byId.get(parentId) ?? null : null;
  const allowed = CHILD_KINDS[newParent?.kind ?? 'top'];
  const [kind, setKind] = useState<Kind>(node && allowed.includes(node.kind) ? node.kind : allowed[0]);
  const [name, setName] = useState(node?.name ?? '');
  const kindNow = allowed.includes(kind) ? kind : allowed[0];
  // Where this place may move: anywhere that can hold its kind, except itself and what is inside it.
  const targets = node ? places.filter((p) => p.id !== node.id && !p.path.startsWith(`${node.path} / `) && CHILD_KINDS[p.kind].includes(kindNow)) : [];
  const where = parent === null && !node ? 'at the top of the project' : `inside ${(node ? newParent : parent)?.path ?? 'the top of the project'}`;
  return (
    <form className="inline-form" onSubmit={(e) => {
      e.preventDefault();
      if (node) run(updateLocationAction(projectId, { locationId: node.id, name, kind: kindNow, parentId: parentId || null }), 'Saved.');
      else run(addLocationAction(projectId, { parentId: parent?.id ?? null, kind: kindNow, name }), `${name} added ${where}.`);
    }}>
      <span className="form-title">{node ? `Edit ${node.name}` : `New place ${where}`}</span>
      <select value={kindNow} onChange={(e) => setKind(e.target.value as Kind)} aria-label="Kind">
        {allowed.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
      </select>
      <input placeholder={PLACEHOLDER[kindNow]} value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
      {node && (
        <select value={parentId} onChange={(e) => setParentId(e.target.value)} aria-label="Where it is">
          {CHILD_KINDS.top.includes(kindNow) || !currentParent ? <option value="">At the top of the project</option> : null}
          {currentParent && !targets.some((t) => t.id === currentParent.id) && <option value={currentParent.id}>Inside {currentParent.path}</option>}
          {targets.map((p) => <option key={p.id} value={p.id}>Inside {p.path}</option>)}
        </select>
      )}
      <button className="primary small">{node ? 'Save' : 'Add'}</button>
      <button type="button" className="secondary small" onClick={onCancel}>Cancel</button>
    </form>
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
