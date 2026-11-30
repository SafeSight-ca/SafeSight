-- Demo seed data for the door D214A scenario. All data here is made up.
-- Users are created separately: node seed/create-demo-users.mjs
-- Workflow definitions are loaded separately: node scripts/workflows-to-sql.mjs | psql ...
-- Fixed IDs make the data easy to reference in tests and evals.

insert into projects (id, name) values
  ('a0000000-0000-4000-8000-000000000001', 'Demo Tower');

-- Location tree: building > level > rooms (each room has a QR code).
insert into locations (id, project_id, parent_id, kind, name, qr_code) values
  ('b0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', null,                                   'building', 'Building A', null),
  ('b0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000001', 'level',    'Level 2',    null),
  ('b0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002', 'room',     'Room 214',   'SS-LOC-L2-214'),
  ('b0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002', 'room',     'Room 216',   'SS-LOC-L2-216');

-- Two doors in Room 214 on purpose: "door 214" must trigger one clarifying question.
insert into assets (id, project_id, location_id, tag, type, qr_code) values
  ('c0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000003', 'D214A', 'door', 'SS-AST-D214A'),
  ('c0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000003', 'D214B', 'door', 'SS-AST-D214B'),
  ('c0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000004', 'D216A', 'door', 'SS-AST-D216A');

-- Hardware schedule: Rev C is current, Rev B is superseded and must never be used for answers.
insert into documents (id, project_id, title, doc_type, revision, status) values
  ('d0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', 'Door Hardware Schedule', 'hardware_schedule', 'Rev C', 'current'),
  ('d0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'Door Hardware Schedule', 'hardware_schedule', 'Rev B', 'superseded');

insert into document_chunks (id, document_id, revision, location_id, asset_id, content) values
  ('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', 'Rev C', 'b0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001',
   'Door D214A, Room 214. Hardware set 12. Closer: Grade 1 surface-mounted door closer with hold-open arm, adjustable size 1 to 6. Hinges: 3 ball-bearing hinges. Lockset: office function. (Demo data)'),
  ('e0000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000001', 'Rev C', 'b0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002',
   'Door D214B, Room 214. Hardware set 14. Closer: Grade 1 concealed overhead door closer. Hinges: 3 ball-bearing hinges. Lockset: storeroom function. (Demo data)'),
  ('e0000000-0000-4000-8000-000000000003', 'd0000000-0000-4000-8000-000000000001', 'Rev C', 'b0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000003',
   'Door D216A, Room 216. Hardware set 12. Closer: Grade 1 surface-mounted door closer with hold-open arm, adjustable size 1 to 6. Lockset: office function. (Demo data)'),
  ('e0000000-0000-4000-8000-000000000004', 'd0000000-0000-4000-8000-000000000002', 'Rev B', 'b0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000001',
   'Door D214A, Room 214. Hardware set 12. Closer: Grade 2 standard surface door closer. (Superseded demo data)');
