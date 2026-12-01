/** Phase 10: setting up a project from the dashboard. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractText, getDocumentProxy } from 'unpdf';
import { as, createTestDb, IDS } from './helpers';
import {
  addAsset, addLocation, addPerson, changeRole, createProject, deleteAsset, deleteLocation, exportPlaces, getProjectSettings,
  importPlaces, listPeople, listPlaces, qrLabels, removePerson, resetPassword, updateAsset, updateLocation, updateProject,
} from '../lib/services/project-setup';
import { getMe } from '../lib/services/me';
import { listDefinitions } from '../lib/services/definitions';
import { startChecklist } from '../lib/services/checklists';
import { qrSheet } from '../lib/reports/qr-sheet';
import { scriptedModel } from './support/scripted-model';
import { runAgentTurn, setAgentModelForTests } from '../lib/agent/agent';

const P = IDS.project;

test('a new project: the maker is its admin, record types and checklists come along, details can change', async () => {
  const db = await createTestDb();
  await assert.rejects(createProject(as(db, IDS.workerA), { name: 'Nope' }), /only a supervisor or admin/);
  const { projectId } = await createProject(as(db, IDS.supervisor), { name: 'Bow River School', timeZone: 'America/Edmonton' });
  const me = await getMe(as(db, IDS.supervisor));
  assert.equal(me.projects.find((p) => p.id === projectId)?.role, 'admin');
  const defs = await listDefinitions(as(db, IDS.supervisor), { projectId });
  assert.deepEqual(defs.workflows.map((w) => [w.name, w.latest.version]), [['deficiency', 1], ['safety_observation', 1]]);
  assert.deepEqual(defs.checklists.map((c) => c.name), ['daily_safety_walk', 'door_commissioning', 'fire_door_inspection']);
  await assert.rejects(createProject(as(db, IDS.supervisor), { name: 'X', timeZone: 'Mars/Olympus' }), /unknown time zone/);

  await updateProject(as(db, IDS.supervisor), { projectId, name: 'Bow River Elementary', cameraEnabled: false });
  const s = await getProjectSettings(as(db, IDS.supervisor), { projectId });
  assert.deepEqual([s.name, s.timeZone, s.cameraEnabled, s.canEdit], ['Bow River Elementary', 'America/Edmonton', false, true]);
  await assert.rejects(updateProject(as(db, IDS.workerA), { projectId: P, name: 'x' }), /only a supervisor or admin/);
});

test('places and any kind of asset: add, rename, move, and remove only what nothing uses', async () => {
  const db = await createTestDb();
  const S = as(db, IDS.supervisor);
  const { locationId: b } = await addLocation(S, { projectId: P, kind: 'building', name: 'Building B' });
  const { locationId: l1 } = await addLocation(S, { projectId: P, parentId: b, kind: 'level', name: 'Level 1' });
  const { locationId: r101 } = await addLocation(S, { projectId: P, parentId: l1, kind: 'room', name: 'Room 101' });
  const { locationId: hall } = await addLocation(S, { projectId: P, parentId: l1, kind: 'area', name: 'Corridor' });
  await assert.rejects(addLocation(S, { projectId: P, parentId: l1, kind: 'room', name: 'room 101' }), /already a place called/);
  await assert.rejects(addLocation(as(db, IDS.workerA), { projectId: P, kind: 'building', name: 'C' }), /only a supervisor or admin/);

  const { assetId: win } = await addAsset(S, { projectId: P, locationId: r101, tag: 'W101-1', type: 'Window', description: 'North window' });
  const { assetId: panel } = await addAsset(S, { projectId: P, locationId: hall, tag: 'EP-1A', type: 'Electrical panel' });
  await addAsset(S, { projectId: P, locationId: hall, tag: 'FE-12', type: 'fire extinguisher' });
  await assert.rejects(addAsset(S, { projectId: P, locationId: r101, tag: 'd214a', type: 'door' }), /D214A is already used|d214a is already used/);
  await assert.rejects(addAsset(S, { projectId: P, locationId: r101, tag: 'bad tag!', type: 'door' }), /letters, numbers/);

  await updateAsset(S, { projectId: P, assetId: panel, locationId: r101, description: 'Main panel' });
  await updateLocation(S, { projectId: P, locationId: r101, name: 'Room 101 (Library)' });
  await assert.rejects(updateLocation(S, { projectId: P, locationId: b, parentId: r101 }), /cannot go inside itself/);

  const { roots, types } = await listPlaces(S, { projectId: P });
  const bb = roots.find((r) => r.name === 'Building B')!;
  const room = bb.children[0].children.find((c) => c.kind === 'room')!;
  assert.equal(room.path, 'Building B / Level 1 / Room 101 (Library)');
  assert.deepEqual(room.assets.map((a) => [a.tag, a.type, a.description]), [['EP-1A', 'electrical panel', 'Main panel'], ['W101-1', 'window', 'North window']]);
  assert.deepEqual(types, ['door', 'electrical panel', 'fire extinguisher', 'window']);
  assert.ok(room.qr_code?.startsWith('SS-L-') && room.assets[0].qr_code?.startsWith('SS-A-'));

  await assert.rejects(deleteLocation(S, { projectId: P, locationId: r101 }), /move or remove what is inside it first/);
  await deleteAsset(S, { projectId: P, assetId: win });
  // Used places and assets stay (records point at them).
  await assert.rejects(deleteLocation(S, { projectId: P, locationId: IDS.room214 }), /inside it first|use this place/);
  await startChecklist(as(db, IDS.workerA), { projectId: P, assetId: IDS.d216a, checklist: 'fire door' });
  await assert.rejects(deleteAsset(S, { projectId: P, assetId: IDS.d216a }), /use D216A, so it stays/);
  const { locationId: empty } = await addLocation(S, { projectId: P, parentId: l1, kind: 'room', name: 'Room 102' });
  await deleteLocation(S, { projectId: P, locationId: empty });
});

test('spreadsheet import: a dry run first, then the real thing; errors by line; export reads back the same', async () => {
  const db = await createTestDb();
  const S = as(db, IDS.supervisor);
  const csv = [
    'Building,Level,Room,Area,Tag,Type,Description',
    'Building A,Level 2,Room 214,,D214A,door,Moved back',          // existing door, same place, new description
    'Building A,Level 3,Room 301,,D301A,door,',
    'Building A,Level 3,Room 301,,W301-1,window,"Wide, south side"',
    'Building A,Level 3,,Stair 2,,,',                               // a place with no asset
    'Building A,Level 3,Room 302,,X1,,',                            // no type for a new tag
    'Building A,Level 3,Room 303,Hall,Y1,door,',                    // room and area
  ].join('\n');
  const dry = await importPlaces(S, { projectId: P, csv, dryRun: true });
  assert.deepEqual(dry.newPlaces, ['Building A / Level 3', 'Building A / Level 3 / Room 301', 'Building A / Level 3 / Stair 2', 'Building A / Level 3 / Room 302']);
  assert.deepEqual(dry.newAssets, ['D301A (door) in Building A / Level 3 / Room 301', 'W301-1 (window) in Building A / Level 3 / Room 301']);
  assert.deepEqual(dry.changedAssets, ['D214A in Building A / Level 2 / Room 214']);
  assert.deepEqual(dry.errors, [{ line: 6, message: 'X1 needs a type (door, window, panel ...)' }, { line: 7, message: 'a row has a room or an area, not both' }]);
  assert.equal((await listPlaces(S, { projectId: P })).counts.assets, 3, 'a dry run saves nothing');

  const real = await importPlaces(S, { projectId: P, csv });
  assert.equal(real.newAssets.length, 2);
  assert.equal((await listPlaces(S, { projectId: P })).counts.assets, 5);
  const again = await importPlaces(S, { projectId: P, csv: (await exportPlaces(S, { projectId: P })).replace(/,qr_code/, '') });
  assert.deepEqual([again.newPlaces, again.newAssets, again.changedAssets, again.errors], [[], [], [], []]);
  assert.equal(again.unchanged, 5);
  assert.match(await exportPlaces(S, { projectId: P }), /Building A,Level 3,Room 301,,W301-1,window,"Wide, south side",SS-A-/);
  // Semicolons (Excel in many regions) work too.
  const semi = await importPlaces(S, { projectId: P, csv: 'building;room;tag;type\nBuilding A;Room 900;P-900;pump' });
  assert.deepEqual(semi.newAssets, ['P-900 (pump) in Building A / Room 900']);
  await assert.rejects(importPlaces(S, { projectId: P, csv: 'name,thing\nx,y' }), /must name the columns/);
  await assert.rejects(importPlaces(as(db, IDS.workerA), { projectId: P, csv }), /only a supervisor or admin/);
});

test('people: add by email with a one-time password, roles, and the project always keeps a supervisor or admin', async () => {
  const db = await createTestDb();
  const S = as(db, IDS.supervisor);
  const added = await addPerson(S, { projectId: P, name: 'Maria Lopez', email: 'Maria@Example.com', role: 'worker' });
  assert.ok(added.tempPassword && added.tempPassword.length >= 12);
  await assert.rejects(addPerson(S, { projectId: P, name: 'Maria', email: 'maria@example.com', role: 'worker' }), /already in this project/);
  await assert.rejects(addPerson(S, { projectId: P, name: 'Boss', email: 'boss@example.com', role: 'admin' }), /only an admin can add an admin/);
  await assert.rejects(addPerson(S, { projectId: P, name: 'X', email: 'not-an-email', role: 'worker' }), /does not look like an email/);
  await assert.rejects(addPerson(as(db, IDS.workerA), { projectId: P, name: 'X', email: 'x@example.com', role: 'worker' }), /only a supervisor or admin/);

  // The same person in a second project: no new password, same account.
  const { projectId: p2 } = await createProject(S, { name: 'Second site' });
  const again = await addPerson(S, { projectId: p2, name: 'Maria Lopez', email: 'maria@example.com', role: 'assignee' });
  assert.deepEqual([again.userId, again.tempPassword], [added.userId, null]);

  await changeRole(S, { projectId: P, userId: added.userId, role: 'reviewer' });
  const { people, canManage } = await listPeople(S, { projectId: P });
  assert.equal(canManage, true);
  assert.deepEqual(people.find((p) => p.id === added.userId), { id: added.userId, name: 'Maria Lopez', email: 'maria@example.com', role: 'reviewer' });
  assert.ok((await resetPassword(S, { projectId: P, userId: added.userId })).tempPassword);

  await removePerson(S, { projectId: P, userId: added.userId });
  await assert.rejects(changeRole(S, { projectId: P, userId: IDS.supervisor, role: 'worker' }), /needs at least one supervisor or admin/);
  await assert.rejects(removePerson(S, { projectId: P, userId: IDS.supervisor }), /needs at least one supervisor or admin/);
  // In the new project the supervisor is admin and may make admins.
  await changeRole(S, { projectId: p2, userId: added.userId, role: 'admin' });
});

test('QR labels for rooms and any asset; scanning an asset label tells the assistant the room and the item', async () => {
  const db = await createTestDb();
  const S = as(db, IDS.supervisor);
  const { locationId } = await addLocation(S, { projectId: P, parentId: null, kind: 'area', name: 'Laydown yard' });
  await addAsset(S, { projectId: P, locationId, tag: 'GEN-1', type: 'generator', description: 'Diesel 60 kW' });
  const { labels } = await qrLabels(S, { projectId: P, rooms: true, assets: true });
  assert.deepEqual(labels.map((l) => l.title), ['Room 214', 'D214A', 'D214B', 'Room 216', 'D216A', 'Laydown yard', 'GEN-1']);
  assert.deepEqual(labels.find((l) => l.title === 'GEN-1'), { code: labels.find((l) => l.title === 'GEN-1')!.code, title: 'GEN-1', kind: 'generator', where: 'Diesel 60 kW · Laydown yard' });
  const onlyRoom = await qrLabels(S, { projectId: P, assets: true, under: IDS.room216 });
  assert.deepEqual(onlyRoom.labels.map((l) => l.title), ['D216A']);
  const pdf = await qrSheet(labels, 'labels');
  const text = (await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: true })).text as string;
  for (const s of ['GEN-1', 'GENERATOR', 'Diesel 60 kW', 'SS-LOC-L2-214', 'Building A / Level 2']) assert.ok(text.includes(s), `labels lack "${s}"`);

  // The glasses scan the generator's label: room and item are set, no question needed.
  const gen = labels.find((l) => l.title === 'GEN-1')!.code;
  setAgentModelForTests(scriptedModel([{ say: 'GEN-1, the generator.' }]).model);
  const r = await runAgentTurn(as(db, IDS.workerA), { projectId: P, text: '', qrCode: gen });
  assert.equal(r.state.location?.name, 'Laydown yard');
  assert.equal(r.state.location?.source, 'qr_scanned');
  assert.equal(r.state.asset?.tag, 'GEN-1');
});

test('what goes inside what: levels in buildings, rooms in levels; the wrong kind is refused with what fits there', async () => {
  const db = await createTestDb();
  const S = as(db, IDS.supervisor);
  await assert.rejects(addLocation(S, { projectId: P, kind: 'level', name: 'Level 9' }), /a level cannot go in the top of the project; there you can add a building or an area/);
  await assert.rejects(addLocation(S, { projectId: P, kind: 'room', name: 'Lost room' }), /a room cannot go in the top/);
  await assert.rejects(addLocation(S, { projectId: P, parentId: IDS.room214, kind: 'level', name: 'Level X' }), /a level cannot go in a room; there you can add an area/);
  await assert.rejects(addLocation(S, { projectId: P, parentId: IDS.room214, kind: 'building', name: 'B' }), /a building cannot go in a room/);
  const { locationId: yard } = await addLocation(S, { projectId: P, kind: 'area', name: 'Laydown yard' });
  await addLocation(S, { projectId: P, parentId: yard, kind: 'room', name: 'Site office' });
  const { locationId: closet } = await addLocation(S, { projectId: P, parentId: IDS.room214, kind: 'area', name: 'Closet' });
  // Moving and changing kind follow the same rules, for the place and for what is inside it.
  await assert.rejects(updateLocation(S, { projectId: P, locationId: IDS.room216, parentId: IDS.room214 }), /a room cannot go in a room/);
  await assert.rejects(updateLocation(S, { projectId: P, locationId: IDS.level2, kind: 'room' }), /Room 214 \(a room\) is inside it, and a room cannot hold a room/);
  await updateLocation(S, { projectId: P, locationId: closet, parentId: yard });
  const r = await importPlaces(S, { projectId: P, csv: 'building,level,room\n,Level 9,Room 1\n,,Room 2\nBuilding A,,Room 3' });
  assert.deepEqual(r.errors.map((e) => e.message), ['a level needs its building', 'a room needs its building (or an area it is in)']);
  assert.deepEqual(r.newPlaces, ['Building A / Room 3']);
});
