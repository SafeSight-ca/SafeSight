/**
 * Project setup from the dashboard: a new project, its details, its places (buildings,
 * levels, rooms, areas) and the things in them (doors, windows, panels, equipment, any
 * kind), their QR codes, and the people with their roles.
 *
 * Supervisors (reviewer) and admins can set up a project. Only an admin can make or
 * remove an admin. A project always keeps at least one supervisor or admin.
 */
import { randomBytes } from 'node:crypto';
import { one, withActor, type Queryable } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { AppError, invalid, notAllowed, notFound } from '../errors';
import type { Role } from '../workflow';

const SETUP: Role[] = ['reviewer', 'admin'];
export const ROLE_LABEL: Record<Role, string> = { worker: 'Worker', reviewer: 'Supervisor', assignee: 'Contractor', admin: 'Admin' };
export const KINDS = ['building', 'level', 'room', 'area'] as const;
export type Kind = (typeof KINDS)[number];

/**
 * What may go inside what. At the top: buildings and site areas (a yard, a parking lot).
 * A building holds levels (or rooms and areas when it has one floor); a level holds rooms
 * and areas; a room may hold small areas; an area (a wing, a yard) may hold rooms and areas.
 */
export const CHILD_KINDS: Record<Kind | 'top', Kind[]> = {
  top: ['building', 'area'],
  building: ['level', 'room', 'area'],
  level: ['room', 'area'],
  room: ['area'],
  area: ['room', 'area'],
};
const KIND_WORD: Record<Kind | 'top', string> = { top: 'the top of the project', building: 'a building', level: 'a level', room: 'a room', area: 'an area' };

const an = (k: Kind) => `${k === 'area' ? 'an' : 'a'} ${k}`;

function checkNesting(parentKind: Kind | null, kind: Kind) {
  const allowed = CHILD_KINDS[parentKind ?? 'top'];
  if (!allowed.includes(kind)) {
    throw invalid(`${an(kind)} cannot go in ${KIND_WORD[parentKind ?? 'top']}; there you can add ${allowed.map(an).join(' or ')}`);
  }
}

async function setupRole(tx: Queryable, projectId: string, userId: string) {
  const role = await roleIn(tx, projectId, userId);
  if (!SETUP.includes(role)) throw notAllowed('only a supervisor or admin can set up the project');
  return role;
}

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O or 1/I
/** A QR code value: short, unambiguous, never reused (SS-L-… for places, SS-A-… for assets). */
export function newCode(prefix: 'SS-L' | 'SS-A') {
  const b = randomBytes(8);
  return `${prefix}-${[...b].map((x) => ALPHABET[x % 32]).join('')}`;
}

function zone(tz: string | undefined | null) {
  if (!tz) return null;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { throw invalid(`unknown time zone "${tz}"`); }
}

const clean = (s: unknown, what: string, max = 120) => {
  const v = String(s ?? '').trim().replace(/\s+/g, ' ');
  if (!v) throw invalid(`${what} is missing`);
  if (v.length > max) throw invalid(`${what} is too long (${max} characters at most)`);
  return v;
};

// ------------------------------------------------------------------ projects

/**
 * A new project. The person who makes it becomes its admin. Record types and
 * checklists are copied from one of their projects (latest version of each).
 */
export async function createProject(ctx: Ctx, input: { name: string; timeZone?: string; copyFrom?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const mine = await tx.query<{ project_id: string; role: Role }>('select project_id, role from project_members where user_id = $1', [ctx.userId]);
    const leads = mine.filter((m) => SETUP.includes(m.role));
    if (!leads.length) throw notAllowed('only a supervisor or admin of a project can start a new one');
    const from = input.copyFrom ?? leads[0].project_id;
    if (!mine.some((m) => m.project_id === from)) throw notAllowed('you can only copy from your own projects');
    const name = clean(input.name, 'the project name');
    const settings = { camera_enabled: true, retention_days: null, time_zone: zone(input.timeZone) };
    const [p] = await tx.query<{ id: string }>('insert into projects (name, settings, created_by) values ($1, $2::text::jsonb, $3) returning id', [name, JSON.stringify(settings), ctx.userId]);
    await tx.query(`insert into project_members (project_id, user_id, role) values ($1, $2, 'admin')`, [p.id, ctx.userId]);
    await tx.query(
      `insert into workflow_definitions (project_id, workflow_type, version, definition, created_by, note)
       select $1, workflow_type, 1, definition || '{"version": 1}', $3, 'Copied when the project was made'
         from (select distinct on (workflow_type) workflow_type, definition from workflow_definitions where project_id = $2 order by workflow_type, version desc) w`,
      [p.id, from, ctx.userId]);
    await tx.query(
      `insert into checklist_templates (project_id, checklist, version, definition, created_by, note)
       select $1, checklist, 1, definition || '{"version": 1}', $3, 'Copied when the project was made'
         from (select distinct on (checklist) checklist, definition from checklist_templates where project_id = $2 order by checklist, version desc) c`,
      [p.id, from, ctx.userId]);
    return { projectId: p.id };
  });
}

export async function getProjectSettings(ctx: Ctx, input: { projectId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const p = await one<{ name: string; settings: Record<string, unknown>; created_at: string }>(tx, 'select name, settings, created_at from projects where id = $1', [input.projectId]);
    if (!p) throw notFound('project');
    const [c] = await tx.query<{ locations: number; assets: number; people: number; records: number }>(
      `select (select count(*)::int from locations where project_id = $1) as locations, (select count(*)::int from assets where project_id = $1) as assets,
              (select count(*)::int from project_members where project_id = $1) as people, (select count(*)::int from records where project_id = $1) as records`, [input.projectId]);
    return {
      name: p.name, createdAt: p.created_at, role, canEdit: SETUP.includes(role), counts: c,
      timeZone: (p.settings.time_zone as string | null) ?? null, cameraEnabled: p.settings.camera_enabled !== false,
    };
  });
}

export async function updateProject(ctx: Ctx, input: { projectId: string; name?: string; timeZone?: string | null; cameraEnabled?: boolean }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await setupRole(tx, input.projectId, ctx.userId);
    const patch: Record<string, unknown> = {};
    if (input.timeZone !== undefined) patch.time_zone = zone(input.timeZone);
    if (input.cameraEnabled !== undefined) patch.camera_enabled = !!input.cameraEnabled;
    await tx.query(`update projects set name = coalesce($2, name), settings = settings || $3::text::jsonb where id = $1`,
      [input.projectId, input.name === undefined ? null : clean(input.name, 'the project name'), JSON.stringify(patch)]);
  });
}

// -------------------------------------------------------- places and assets

export interface PlaceNode {
  id: string; kind: Kind; name: string; qr_code: string | null; parent_id: string | null; path: string; used: number;
  children: PlaceNode[];
  assets: Array<{ id: string; tag: string; type: string; description: string | null; qr_code: string | null; used: number }>;
}

/** Every place as a tree, with the assets in each and how often each is used (records, checklists). */
export async function listPlaces(ctx: Ctx, input: { projectId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const locs = await tx.query<{ id: string; kind: Kind; name: string; qr_code: string | null; parent_id: string | null; used: number }>(
      `select l.id, l.kind::text as kind, l.name, l.qr_code, l.parent_id,
              (select count(*)::int from records r where r.location_id = l.id) + (select count(*)::int from checklist_runs c where c.location_id = l.id) as used
         from locations l where l.project_id = $1`, [input.projectId]);
    const assets = await tx.query<{ id: string; location_id: string; tag: string; type: string; description: string | null; qr_code: string | null; used: number }>(
      `select a.id, a.location_id, a.tag, a.type, a.description, a.qr_code,
              (select count(*)::int from records r where r.asset_id = a.id) + (select count(*)::int from checklist_runs c where c.asset_id = a.id) as used
         from assets a where a.project_id = $1`, [input.projectId]);
    const byId = new Map<string, PlaceNode>(locs.map((l) => [l.id, { ...l, path: '', children: [], assets: [] }]));
    const roots: PlaceNode[] = [];
    for (const n of byId.values()) (n.parent_id && byId.get(n.parent_id) ? byId.get(n.parent_id)!.children : roots).push(n);
    for (const a of assets) byId.get(a.location_id)?.assets.push(a);
    const order = (a: PlaceNode, b: PlaceNode) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.name.localeCompare(b.name, undefined, { numeric: true });
    const walk = (list: PlaceNode[], prefix: string) => {
      list.sort(order);
      for (const n of list) {
        n.path = prefix ? `${prefix} / ${n.name}` : n.name;
        n.assets.sort((a, b) => a.tag.localeCompare(b.tag, undefined, { numeric: true }));
        walk(n.children, n.path);
      }
    };
    walk(roots, '');
    const types = [...new Set(assets.map((a) => a.type))].sort();
    return { canEdit: SETUP.includes(role), roots, types, counts: { locations: locs.length, assets: assets.length } };
  });
}

async function locationIn(tx: Queryable, projectId: string, id: string) {
  const l = await one<{ id: string; project_id: string; parent_id: string | null; kind: Kind }>(tx, 'select id, project_id, parent_id, kind::text as kind from locations where id = $1', [id]);
  if (!l || l.project_id !== projectId) throw notFound('location');
  return l;
}

async function siblingNamed(tx: Queryable, projectId: string, parentId: string | null, name: string, except?: string) {
  return one<{ id: string }>(tx,
    `select id from locations where project_id = $1 and parent_id is not distinct from $2 and lower(name) = lower($3) and id is distinct from $4 limit 1`,
    [projectId, parentId, name, except ?? null]);
}

export async function addLocation(ctx: Ctx, input: { projectId: string; parentId?: string | null; kind: Kind; name: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await setupRole(tx, input.projectId, ctx.userId);
    if (!KINDS.includes(input.kind)) throw invalid(`a place is a ${KINDS.join(', a ')}`);
    const name = clean(input.name, 'the name', 80);
    const parentId = input.parentId || null;
    const parent = parentId ? await locationIn(tx, input.projectId, parentId) : null;
    checkNesting(parent?.kind ?? null, input.kind);
    if (await siblingNamed(tx, input.projectId, parentId, name)) throw new AppError('CONFLICT', `there is already a place called "${name}" there`);
    const [l] = await tx.query<{ id: string }>('insert into locations (project_id, parent_id, kind, name, qr_code) values ($1, $2, $3, $4, $5) returning id',
      [input.projectId, parentId, input.kind, name, newCode('SS-L')]);
    return { locationId: l.id };
  });
}

export async function updateLocation(ctx: Ctx, input: { projectId: string; locationId: string; name?: string; kind?: Kind; parentId?: string | null }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await setupRole(tx, input.projectId, ctx.userId);
    const l = await locationIn(tx, input.projectId, input.locationId);
    const parentId = input.parentId === undefined ? l.parent_id : input.parentId || null;
    if (parentId) {
      await locationIn(tx, input.projectId, parentId);
      // No loops: the new parent may not be this place or anything inside it.
      const [loop] = await tx.query<{ hit: boolean }>(
        `with recursive up as (select id, parent_id from locations where id = $1 union all select l.id, l.parent_id from locations l join up on l.id = up.parent_id)
         select exists (select 1 from up where id = $2) as hit`, [parentId, l.id]);
      if (loop.hit) throw invalid('a place cannot go inside itself');
    }
    const name = input.name === undefined ? null : clean(input.name, 'the name', 80);
    if (input.kind && !KINDS.includes(input.kind)) throw invalid(`a place is a ${KINDS.join(', a ')}`);
    const kind = input.kind ?? l.kind;
    const parentKind = parentId ? (await locationIn(tx, input.projectId, parentId)).kind : null;
    if (parentId !== l.parent_id || kind !== l.kind) checkNesting(parentKind, kind);
    if (kind !== l.kind) {
      for (const c of await tx.query<{ kind: Kind; name: string }>('select kind::text as kind, name from locations where parent_id = $1', [l.id])) {
        if (!CHILD_KINDS[kind].includes(c.kind)) throw invalid(`${c.name} (${an(c.kind)}) is inside it, and ${an(kind)} cannot hold ${an(c.kind)}`);
      }
    }
    const finalName = name ?? (await one<{ name: string }>(tx, 'select name from locations where id = $1', [l.id]))!.name;
    if (await siblingNamed(tx, input.projectId, parentId, finalName, l.id)) throw new AppError('CONFLICT', `there is already a place called "${finalName}" there`);
    await tx.query('update locations set name = $2, parent_id = $3, kind = coalesce($4::location_kind, kind) where id = $1', [l.id, finalName, parentId, input.kind ?? null]);
  });
}

/** Only an empty, unused place can be removed (records keep where they were made). */
export async function deleteLocation(ctx: Ctx, input: { projectId: string; locationId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await setupRole(tx, input.projectId, ctx.userId);
    const l = await locationIn(tx, input.projectId, input.locationId);
    const [u] = await tx.query<{ children: number; assets: number; used: number }>(
      `select (select count(*)::int from locations where parent_id = $1) as children, (select count(*)::int from assets where location_id = $1) as assets,
              (select count(*)::int from records where location_id = $1) + (select count(*)::int from evidence where location_id = $1)
              + (select count(*)::int from checklist_runs where location_id = $1) + (select count(*)::int from document_chunks where location_id = $1) as used`, [l.id]);
    if (u.children || u.assets) throw new AppError('CONFLICT', 'move or remove what is inside it first');
    if (u.used) throw new AppError('CONFLICT', 'records or checklists use this place, so it stays. You can rename it.');
    await tx.query('delete from locations where id = $1', [l.id]);
  });
}

async function assetIn(tx: Queryable, projectId: string, id: string) {
  const a = await one<{ id: string; project_id: string; tag: string }>(tx, 'select id, project_id, tag from assets where id = $1', [id]);
  if (!a || a.project_id !== projectId) throw notFound('asset');
  return a;
}

const tagOf = (s: unknown) => {
  const t = clean(s, 'the tag', 40);
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._\-/#]*$/.test(t)) throw invalid('a tag uses letters, numbers and - _ . / # only');
  return t;
};
const typeOf = (s: unknown) => clean(s, 'the type', 40).toLowerCase();

export async function addAsset(ctx: Ctx, input: { projectId: string; locationId: string; tag: string; type: string; description?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await setupRole(tx, input.projectId, ctx.userId);
    await locationIn(tx, input.projectId, input.locationId);
    const tag = tagOf(input.tag);
    if (await one(tx, 'select 1 from assets where project_id = $1 and lower(tag) = lower($2)', [input.projectId, tag])) throw new AppError('CONFLICT', `the tag ${tag} is already used`);
    const [a] = await tx.query<{ id: string }>('insert into assets (project_id, location_id, tag, type, description, qr_code) values ($1, $2, $3, $4, $5, $6) returning id',
      [input.projectId, input.locationId, tag, typeOf(input.type), input.description?.trim() || null, newCode('SS-A')]);
    return { assetId: a.id };
  });
}

export async function updateAsset(ctx: Ctx, input: { projectId: string; assetId: string; tag?: string; type?: string; description?: string | null; locationId?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await setupRole(tx, input.projectId, ctx.userId);
    const a = await assetIn(tx, input.projectId, input.assetId);
    if (input.locationId) await locationIn(tx, input.projectId, input.locationId);
    const tag = input.tag === undefined ? a.tag : tagOf(input.tag);
    if (await one(tx, 'select 1 from assets where project_id = $1 and lower(tag) = lower($2) and id <> $3', [input.projectId, tag, a.id])) throw new AppError('CONFLICT', `the tag ${tag} is already used`);
    await tx.query(
      `update assets set tag = $2, type = coalesce($3, type), description = case when $4::boolean then $5 else description end, location_id = coalesce($6, location_id) where id = $1`,
      [a.id, tag, input.type === undefined ? null : typeOf(input.type), input.description !== undefined, input.description?.trim() || null, input.locationId ?? null]);
  });
}

export async function deleteAsset(ctx: Ctx, input: { projectId: string; assetId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await setupRole(tx, input.projectId, ctx.userId);
    const a = await assetIn(tx, input.projectId, input.assetId);
    const [u] = await tx.query<{ used: number }>(
      `select (select count(*)::int from records where asset_id = $1) + (select count(*)::int from evidence where asset_id = $1)
            + (select count(*)::int from checklist_runs where asset_id = $1) + (select count(*)::int from document_chunks where asset_id = $1) as used`, [a.id]);
    if (u.used) throw new AppError('CONFLICT', `records, checklists or documents use ${a.tag}, so it stays. You can change or move it.`);
    await tx.query('delete from assets where id = $1', [a.id]);
  });
}

// ---------------------------------------------------------------- CSV in/out

export const CSV_COLUMNS = ['building', 'level', 'room', 'area', 'tag', 'type', 'description'] as const;

/** Reads CSV (commas or semicolons, quoted fields, a header row). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const csvCell = (v: string | null | undefined) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export interface ImportResult {
  newPlaces: string[]; newAssets: string[]; changedAssets: string[]; unchanged: number;
  errors: Array<{ line: number; message: string }>;
}

/**
 * Adds places and assets from a spreadsheet. Columns: building, level, room, area,
 * tag, type, description (any order, any case). A row without a tag adds only the
 * place. A tag that exists already is moved or changed to match the row. With
 * `dryRun` nothing is saved: the result says what would happen.
 */
export async function importPlaces(ctx: Ctx, input: { projectId: string; csv: string; dryRun?: boolean }): Promise<ImportResult> {
  const rows = parseCsv(input.csv);
  if (!rows.length) throw invalid('the file is empty');
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ''));
  const col = Object.fromEntries(CSV_COLUMNS.map((c) => [c, head.indexOf(c)])) as Record<(typeof CSV_COLUMNS)[number], number>;
  if (!['building', 'level', 'room', 'area'].some((c) => col[c as 'room'] >= 0)) throw invalid(`the first row must name the columns: ${CSV_COLUMNS.join(', ')}`);
  if (rows.length > 5001) throw invalid('at most 5000 rows at a time');

  const run = async (tx: Queryable): Promise<ImportResult> => {
    await setupRole(tx, input.projectId, ctx.userId);
    const out: ImportResult = { newPlaces: [], newAssets: [], changedAssets: [], unchanged: 0, errors: [] };
    const locs = await tx.query<{ id: string; parent_id: string | null; kind: Kind; name: string }>('select id, parent_id, kind::text as kind, name from locations where project_id = $1', [input.projectId]);
    const key = (parent: string | null, name: string) => `${parent ?? ''}|${name.toLowerCase()}`;
    const known = new Map(locs.map((l) => [key(l.parent_id, l.name), l.id]));
    const assets = new Map((await tx.query<{ id: string; tag: string; type: string; description: string | null; location_id: string }>(
      'select id, tag, type, description, location_id from assets where project_id = $1', [input.projectId])).map((a) => [a.tag.toLowerCase(), a]));

    for (let i = 1; i < rows.length; i++) {
      const line = i + 1;
      const get = (c: (typeof CSV_COLUMNS)[number]) => (col[c] >= 0 ? (rows[i][col[c]] ?? '').trim() : '');
      try {
        if (get('room') && get('area')) throw invalid('a row has a room or an area, not both');
        const parts = ([['building', get('building')], ['level', get('level')], [get('room') ? 'room' : 'area', get('room') || get('area')]] as Array<[Kind, string]>).filter(([, v]) => v);
        if (!parts.length) throw invalid('no building, level, room or area');
        if (parts[0][0] === 'level') throw invalid('a level needs its building');
        if (parts[0][0] === 'room' && parts.length === 1) throw invalid('a room needs its building (or an area it is in)');
        let parent: string | null = null;
        let path = '';
        for (const [kind, raw] of parts) {
          const name = clean(raw, `the ${kind}`, 80);
          path = path ? `${path} / ${name}` : name;
          let id: string | undefined = known.get(key(parent, name));
          if (!id) {
            const inserted: Array<{ id: string }> = await tx.query<{ id: string }>('insert into locations (project_id, parent_id, kind, name, qr_code) values ($1, $2, $3, $4, $5) returning id',
              [input.projectId, parent, kind, name, newCode('SS-L')]);
            id = inserted[0].id;
            known.set(key(parent, name), id);
            out.newPlaces.push(path);
          }
          parent = id;
        }
        if (!get('tag')) continue;
        const tag = tagOf(get('tag'));
        const type = get('type') ? typeOf(get('type')) : null;
        const description = get('description') || null;
        const have = assets.get(tag.toLowerCase());
        if (!have) {
          if (!type) throw invalid(`${tag} needs a type (door, window, panel ...)`);
          const [a] = await tx.query<{ id: string }>('insert into assets (project_id, location_id, tag, type, description, qr_code) values ($1, $2, $3, $4, $5, $6) returning id',
            [input.projectId, parent, tag, type, description, newCode('SS-A')]);
          assets.set(tag.toLowerCase(), { id: a.id, tag, type, description, location_id: parent! });
          out.newAssets.push(`${tag} (${type}) in ${path}`);
        } else if (have.location_id !== parent || (type && type !== have.type) || (description && description !== have.description)) {
          await tx.query('update assets set location_id = $2, type = coalesce($3, type), description = coalesce($4, description) where id = $1', [have.id, parent, type, description]);
          Object.assign(have, { location_id: parent, type: type ?? have.type, description: description ?? have.description });
          out.changedAssets.push(`${tag} in ${path}`);
        } else out.unchanged++;
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        out.errors.push({ line, message: e.message });
      }
    }
    return out;
  };

  // A dry run does all the same work, then rolls it back.
  if (!input.dryRun) return withActor(ctx.db, actorOf(ctx), run);
  let result: ImportResult | undefined;
  await withActor(ctx.db, actorOf(ctx), async (tx) => { result = await run(tx); throw new DryRun(); }).catch((e) => { if (!(e instanceof DryRun)) throw e; });
  return result!;
}
class DryRun extends Error {}

/** All places and assets as CSV, in the import format (plus each QR code, which import ignores). */
export async function exportPlaces(ctx: Ctx, input: { projectId: string }): Promise<string> {
  const { roots } = await listPlaces(ctx, input);
  const lines = [[...CSV_COLUMNS, 'qr_code'].join(',')];
  const walk = (nodes: PlaceNode[], up: Partial<Record<Kind, string>>) => {
    for (const n of nodes) {
      const here = { ...up, [n.kind]: up[n.kind] ? `${up[n.kind]} / ${n.name}` : n.name };
      const cells = (a?: PlaceNode['assets'][number]) => [here.building, here.level, here.room, here.area, a?.tag, a?.type, a?.description, a ? a.qr_code : n.qr_code].map(csvCell).join(',');
      lines.push(cells());
      for (const a of n.assets) lines.push(cells(a));
      walk(n.children, here);
    }
  };
  walk(roots, {});
  return lines.join('\n') + '\n';
}

// -------------------------------------------------------------------- people

export async function listPeople(ctx: Ctx, input: { projectId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const people = await tx.query<{ id: string; name: string; email: string | null; role: Role }>(
      `select p.id, p.name, p.email, m.role::text as role from project_members m join profiles p on p.id = m.user_id where m.project_id = $1 order by p.name`, [input.projectId]);
    return { canManage: SETUP.includes(role), isAdmin: role === 'admin', me: ctx.userId, people };
  });
}

async function keepsALead(tx: Queryable, projectId: string, without: string) {
  const [{ n }] = await tx.query<{ n: number }>(
    `select count(*)::int as n from project_members where project_id = $1 and role in ('reviewer', 'admin') and user_id <> $2`, [projectId, without]);
  if (!n) throw new AppError('CONFLICT', 'the project needs at least one supervisor or admin');
}

/**
 * Adds a person by email. A new account gets a temporary password, shown once to
 * the person adding them; an existing account just joins the project.
 */
export async function addPerson(ctx: Ctx, input: { projectId: string; name: string; email: string; role: Role }) {
  if (!ctx.accounts) throw new AppError('CONFLICT', 'adding people is not set up on this server');
  const email = clean(input.email, 'the email', 200).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw invalid('that does not look like an email address');
  const name = clean(input.name, 'the name', 80);
  if (!(input.role in ROLE_LABEL)) throw invalid('unknown role');
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const mine = await setupRole(tx, input.projectId, ctx.userId);
    if (input.role === 'admin' && mine !== 'admin') throw notAllowed('only an admin can add an admin');
    const known = await one<{ id: string }>(tx, 'select id from profiles where lower(email) = $1', [email]);
    const { userId, tempPassword } = known ? { userId: known.id, tempPassword: null } : await ctx.accounts!.ensure(email, tx);
    await tx.query(
      `insert into profiles (id, name, email) values ($1, $2, $3)
       on conflict (id) do update set email = coalesce(profiles.email, excluded.email)`, [userId, name, email]);
    if (await one(tx, 'select 1 from project_members where project_id = $1 and user_id = $2', [input.projectId, userId])) {
      throw new AppError('CONFLICT', `${email} is already in this project`);
    }
    await tx.query('insert into project_members (project_id, user_id, role) values ($1, $2, $3)', [input.projectId, userId, input.role]);
    return { userId, tempPassword };
  });
}

export async function changeRole(ctx: Ctx, input: { projectId: string; userId: string; role: Role }) {
  if (!(input.role in ROLE_LABEL)) throw invalid('unknown role');
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const mine = await setupRole(tx, input.projectId, ctx.userId);
    const theirs = await one<{ role: Role }>(tx, 'select role from project_members where project_id = $1 and user_id = $2', [input.projectId, input.userId]);
    if (!theirs) throw notFound('person');
    if ((input.role === 'admin' || theirs.role === 'admin') && mine !== 'admin') throw notAllowed('only an admin can make or remove an admin');
    if (!SETUP.includes(input.role)) await keepsALead(tx, input.projectId, input.userId);
    await tx.query('update project_members set role = $3 where project_id = $1 and user_id = $2', [input.projectId, input.userId, input.role]);
  });
}

/** Takes a person off the project. Their records and history stay, with their name. */
export async function removePerson(ctx: Ctx, input: { projectId: string; userId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const mine = await setupRole(tx, input.projectId, ctx.userId);
    const theirs = await one<{ role: Role }>(tx, 'select role from project_members where project_id = $1 and user_id = $2', [input.projectId, input.userId]);
    if (!theirs) throw notFound('person');
    if (theirs.role === 'admin' && mine !== 'admin') throw notAllowed('only an admin can remove an admin');
    await keepsALead(tx, input.projectId, input.userId);
    await tx.query('delete from project_members where project_id = $1 and user_id = $2', [input.projectId, input.userId]);
  });
}

/** A new temporary password for someone in the project (shown once). */
export async function resetPassword(ctx: Ctx, input: { projectId: string; userId: string }) {
  if (!ctx.accounts) throw new AppError('CONFLICT', 'passwords are not managed on this server');
  await withActor(ctx.db, actorOf(ctx), async (tx) => {
    const mine = await setupRole(tx, input.projectId, ctx.userId);
    const theirs = await one<{ role: Role }>(tx, 'select role from project_members where project_id = $1 and user_id = $2', [input.projectId, input.userId]);
    if (!theirs) throw notFound('person');
    if (theirs.role === 'admin' && mine !== 'admin') throw notAllowed('only an admin can reset an admin password');
  });
  return { tempPassword: await ctx.accounts.resetPassword(input.userId) };
}

/** The signed-in person changes their own password. */
export async function changeOwnPassword(ctx: Ctx, input: { password: string }) {
  if (!ctx.accounts) throw new AppError('CONFLICT', 'passwords are not managed on this server');
  if (!input.password || input.password.length < 10) throw invalid('use at least 10 characters');
  await ctx.accounts.setPassword(ctx.userId, input.password);
}

// ----------------------------------------------------------------- QR labels

/**
 * The labels to print: rooms and areas, buildings and levels, and/or the assets,
 * optionally only inside one place. Anything without a code gets one now.
 */
export async function qrLabels(ctx: Ctx, input: { projectId: string; rooms?: boolean; buildings?: boolean; assets?: boolean; under?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await setupRole(tx, input.projectId, ctx.userId);
    for (const l of await tx.query<{ id: string }>('select id from locations where project_id = $1 and qr_code is null', [input.projectId])) {
      await tx.query('update locations set qr_code = $2 where id = $1', [l.id, newCode('SS-L')]);
    }
    for (const a of await tx.query<{ id: string }>('select id from assets where project_id = $1 and qr_code is null', [input.projectId])) {
      await tx.query('update assets set qr_code = $2 where id = $1', [a.id, newCode('SS-A')]);
    }
    const project = await one<{ name: string }>(tx, 'select name from projects where id = $1', [input.projectId]);
    const locs = await tx.query<{ id: string; parent_id: string | null; kind: Kind; name: string; qr_code: string }>(
      'select id, parent_id, kind::text as kind, name, qr_code from locations where project_id = $1', [input.projectId]);
    const byId = new Map(locs.map((l) => [l.id, l]));
    const path = (id: string): string => { const l = byId.get(id); return !l ? '' : l.parent_id ? `${path(l.parent_id)} / ${l.name}` : l.name; };
    const inside = (id: string): boolean => { if (!input.under) return true; for (let l = byId.get(id); l; l = l.parent_id ? byId.get(l.parent_id) : undefined) if (l.id === input.under) return true; return false; };
    if (input.under && !byId.has(input.under)) throw notFound('place');

    const labels: Array<{ code: string; title: string; kind: string; where: string; sort: string }> = [];
    for (const l of locs) {
      if (!inside(l.id)) continue;
      const wanted = l.kind === 'room' || l.kind === 'area' ? input.rooms : input.buildings;
      if (wanted) labels.push({ code: l.qr_code, title: l.name, kind: l.kind, where: path(l.parent_id ?? '') || project?.name || '', sort: path(l.id) });
    }
    if (input.assets) {
      for (const a of await tx.query<{ tag: string; type: string; description: string | null; qr_code: string; location_id: string }>(
        'select tag, type, description, qr_code, location_id from assets where project_id = $1', [input.projectId])) {
        if (!inside(a.location_id)) continue;
        labels.push({ code: a.qr_code, title: a.tag, kind: a.type, where: [a.description, path(a.location_id)].filter(Boolean).join(' · '), sort: `${path(a.location_id)} / ~${a.tag}` });
      }
    }
    labels.sort((a, b) => a.sort.localeCompare(b.sort, undefined, { numeric: true }));
    return { projectName: project?.name ?? '', labels: labels.map(({ sort: _s, ...l }) => l) }; // eslint-disable-line @typescript-eslint/no-unused-vars
  });
}
