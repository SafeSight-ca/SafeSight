import type { Queryable } from '../db';
import { one, withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { invalid, notFound } from '../errors';

export interface LocationMatch { id: string; name: string; kind: string; path: string; qr_code: string | null }
export interface AssetMatch { id: string; tag: string; type: string; location_id: string; location_path: string; in_location: boolean | null }

/** "Building A / Level 2 / Room 214" for each id. */
export async function locationPaths(tx: Queryable, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.query<{ start: string; path: string }>(
    `with recursive up as (
       select l.id as start, l.id, l.parent_id, l.name, 0 as depth from locations l where l.id = any(string_to_array($1, ',')::uuid[])
       union all
       select up.start, p.id, p.parent_id, p.name, up.depth + 1 from locations p join up on p.id = up.parent_id
     )
     select start, string_agg(name, ' / ' order by depth desc) as path from up group by start`,
    [ids.join(',')],
  );
  return new Map(rows.map((r) => [r.start, r.path]));
}

export async function assertLocationInProject(tx: Queryable, projectId: string, locationId: string) {
  const l = await one(tx, 'select id from locations where id = $1 and project_id = $2', [locationId, projectId]);
  if (!l) throw notFound('location');
}

export async function assetInProject(tx: Queryable, projectId: string, assetId: string) {
  const a = await one<{ id: string; tag: string; location_id: string }>(tx, 'select id, tag, location_id from assets where id = $1 and project_id = $2', [assetId, projectId]);
  if (!a) throw notFound('asset');
  return a;
}

/**
 * Find rooms (or other locations) from a spoken name or a scanned QR value.
 * Several matches means the caller must ask the worker one question.
 */
export async function findLocations(ctx: Ctx, input: { projectId: string; query: string }): Promise<{ matches: LocationMatch[] }> {
  const q = input.query.trim();
  if (!q) throw invalid('query is empty');
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const rows = await tx.query<LocationMatch & { score: number }>(
      `select id, name, kind::text, qr_code,
              case when qr_code = $2 then 0
                   when lower(name) = lower($2) then 1
                   when position(lower(name) in lower($2)) > 0 then 2
                   else 3 end as score
         from locations
        where project_id = $1
          and (qr_code = $2 or lower(name) = lower($2)
               or position(lower(name) in lower($2)) > 0
               or lower(name) like '%' || lower($2) || '%')
        order by score, name`,
      [input.projectId, q],
    );
    let best = rows.filter((r) => r.score === rows[0]?.score);
    // "Level 2, Room 214" names both a level and a room: the most specific place wins.
    const rooms = best.filter((r) => r.kind === 'room' || r.kind === 'area');
    if (rooms.length) best = rooms;
    const paths = await locationPaths(tx, best.map((r) => r.id));
    return { matches: best.map(({ score, ...r }) => ({ ...r, path: paths.get(r.id) ?? r.name })) };
  });
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Find an asset by tag, spoken ID or scanned QR. Searches the whole project and
 * says whether each match is in the given room, so a scan from another room can
 * be questioned instead of silently accepted.
 */
export async function findAssets(ctx: Ctx, input: { projectId: string; query: string; locationId?: string }): Promise<{ matches: AssetMatch[] }> {
  const tokens = input.query.split(/[^A-Za-z0-9]+/).map(norm).filter(Boolean);
  if (!tokens.length) throw invalid('query is empty');
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const all = await tx.query<{ id: string; tag: string; type: string; location_id: string; qr_code: string | null }>(
      'select id, tag, type, location_id, qr_code from assets where project_id = $1',
      [input.projectId],
    );
    const whole = norm(input.query);
    let found = all.filter((a) => (a.qr_code && norm(a.qr_code) === whole) || tokens.includes(norm(a.tag)));
    if (!found.length) {
      const partial = tokens.filter((t) => /\d/.test(t) && t.length >= 2);
      found = all.filter((a) => partial.some((t) => norm(a.tag).includes(t)));
    }
    const paths = await locationPaths(tx, [...new Set(found.map((a) => a.location_id))]);
    const matches = found
      .map((a) => ({
        id: a.id, tag: a.tag, type: a.type, location_id: a.location_id,
        location_path: paths.get(a.location_id) ?? '',
        in_location: input.locationId ? a.location_id === input.locationId : null,
      }))
      .sort((a, b) => Number(b.in_location) - Number(a.in_location) || a.tag.localeCompare(b.tag));
    return { matches };
  });
}

/** Location tree for the dashboard and the phone's offline cache. */
export async function listLocations(ctx: Ctx, input: { projectId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const locations = await tx.query('select id, parent_id, kind::text, name, qr_code from locations where project_id = $1 order by name', [input.projectId]);
    const assets = await tx.query('select id, location_id, tag, type, qr_code from assets where project_id = $1 order by tag', [input.projectId]);
    return { locations, assets };
  });
}
