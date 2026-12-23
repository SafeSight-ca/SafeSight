/**
 * Contracts for the agent tools (spec section 5: 11 tools, plus send_requested_photo and the two checklist tools).
 *
 * Rules for every tool:
 *  - A tool is a plain function behind the backend API. No agent-framework code inside.
 *  - The agent never touches the database. Every tool goes through the backend,
 *    which checks the user's role.
 *  - Every result carries a `message` the glasses can speak and (optionally) show.
 *    Speech is required, the display text is optional: the interface is audio-first,
 *    and nothing important may appear only on the display.
 */

export type UUID = string;
export type Role = 'worker' | 'reviewer' | 'assignee' | 'admin';

/** What the worker hears (always) and sees (when the glasses have a display). */
export interface Message {
  /** Short sentence to speak. */
  speak: string;
  /** Optional display text. Keep it glanceable (about 40 characters). */
  display?: string;
}

/** What the agent knows about the current situation. Checked before every action. */
export interface ActiveContext {
  projectId: UUID;
  userId: UUID;
  role: Role;
  locationId?: UUID;
  assetId?: UUID;
  taskId?: UUID;
}

export type ErrorCode =
  | 'NOT_FOUND'
  | 'AMBIGUOUS'          // several matches: ask the worker ONE question
  | 'NOT_ALLOWED'        // role check failed
  | 'MISSING_FIELDS'     // draft saved, a required field is still missing
  | 'NO_APPROVED_SOURCE' // no current document answers the question
  | 'INVALID';

/** What a tool returns to the model. `ask` is the one question to put to the worker. */
export type ToolResult<T> =
  | ({ ok: true; ask?: string; note?: string } & T)
  | { ok: false; code: ErrorCode | 'CONFLICT'; detail: string; ask?: string };

export type Origin = 'crew_identified' | 'ai_suggested_crew_accepted' | 'ai_suggested_pending';
export type LocationSource = 'voice_confirmed' | 'qr_scanned' | 'camera_suggested_confirmed' | 'reviewer_corrected';

export interface LocationRef { id: UUID; name: string; kind: 'building' | 'level' | 'room' | 'area'; path: string }
export interface AssetRef { id: UUID; tag: string; type: string; locationId: UUID }
export interface EvidenceRef { id: UUID; kind: 'photo' | 'voice_note' | 'reading' | 'clip'; capturedAt: string }
export interface RecordSummary { id: UUID; type: string; workStatus: string; assetTag?: string; description?: string; originalPhotoUrl?: string }
export interface Citation { documentId: UUID; title: string; revision: string }

/**
 * The agent's tools as built in phase 4 (apps/web/lib/agent/tools.ts). The model sees
 * these names and inputs. The confirmed room, the active door and the record being
 * worked on live in the conversation state, so most inputs can be left out.
 * Every tool goes through the backend services, which check the role and the workflow.
 */
export interface Tools {
  /** One match: it waits for the worker's yes. Several: AMBIGUOUS with one question. */
  find_location(input: { query: string }): Promise<ToolResult<{ match: LocationRef }>>;
  /** Only the place the worker was asked about, after they said yes. */
  confirm_location(input: { locationId?: UUID }): Promise<ToolResult<{ active: LocationRef }>>;
  /** A single match in the confirmed room becomes the active asset. Another room: CONFLICT with a question. */
  find_asset(input: { query: string }): Promise<ToolResult<{ active: AssetRef }>>;
  /** Capture first: collects this turn's photo and voice note (saved by the phone), or saves typed words as a note. */
  capture_evidence(input: { note?: string }): Promise<ToolResult<{ saved: number; photos: number }>>;
  /** Current revisions only. NO_APPROVED_SOURCE when nothing answers. Never guesses. */
  search_documents(input: { question: string }): Promise<ToolResult<{ passages: Array<{ title: string; revision: string; text: string }> }>>;
  find_open_items(input: { scope?: 'door' | 'room' }): Promise<ToolResult<{ items: RecordSummary[] }>>;
  /** Creates a DRAFT only, with the captured evidence. Never approves, closes or dismisses (design rule 3). */
  draft_record(input: { description: string; type?: string; origin: 'crew_identified' | 'ai_suggested_pending' }): Promise<ToolResult<{ missing: string[]; ask?: string }>>;
  update_record(input: { description?: string; assetQuery?: string }): Promise<ToolResult<{ missing: string[]; ask?: string }>>;
  /** Reviewer event; the workflow does not allow the agent to run it, so it is refused today. */
  request_evidence(input: { instruction: string; recordId?: UUID }): Promise<ToolResult<Record<string, never>>>;
  submit_for_review(input: { recordId?: UUID }): Promise<ToolResult<{ queued: boolean }>>;
  get_my_tasks(input: { everywhere?: boolean }): Promise<ToolResult<{ work: unknown[]; photoRequests: unknown[] }>>;
  /** Added in phase 4: answers a photo request with this turn's photo (event evidence_added). */
  send_requested_photo(input: { recordId?: UUID }): Promise<ToolResult<{ status: string }>>;
  /** Phase 8: starts or continues a checklist on the active door; returns the next step's question. */
  start_checklist(input: { checklist?: string }): Promise<ToolResult<{ title: string; resumed: boolean; next?: { step: number; of: number; ask: string } }>>;
  /** Phase 8: one answer (pass, fail, na, a reading, this turn's photo). A failed step makes its own draft. */
  /** Phase 8: the assignee says the repair is done (photo, read-back, then confirmed: true). Event submit_repair. */
  submit_repair(input: { recordId?: UUID; confirmed?: boolean }): Promise<ToolResult<{ needsConfirmation?: boolean; askFirst?: string; status?: string }>>;
  answer_checklist_step(input: { result?: 'pass' | 'fail' | 'na'; reading?: number; note?: string; confirmed?: boolean }): Promise<ToolResult<{ next?: { step: number; of: number; ask: string }; summary?: string; notSaved?: boolean; askFirst?: string }>>;
  /** Hazard identification step 3: only when asked, looks at this turn's photo; up to 3 possible hazards to read out. */
  check_area(input: Record<string, never>): Promise<ToolResult<{ found: number; hazards?: { n: number; hazard: string; risk: string; sure: string; what: string }[]; askFirst?: string; say?: string }>>;
  /** The worker said yes (next reply) to a hazard read out by check_area: a safety observation draft, origin crew-accepted. */
  report_hazard(input: { numbers?: number[] }): Promise<ToolResult<{ drafts: number; missing: string[] }>>;
  /** The worker said no to a hazard read out by check_area or asked about in Watch mode. High risk still reaches a supervisor. later: it just waits for the supervisor. */
  dismiss_hazard(input: { n?: number; reason?: string; later?: boolean }): Promise<ToolResult<{ say: string }>>;
  /** Hazard step 5: "watch mode on/off". Only on a project where an admin allowed it. */
  set_watch_mode(input: { on: boolean }): Promise<ToolResult<{ on: boolean; say: string }>>;
  /** Phase 7: opens the next photo and note the worker took with no signal (its room only if chosen then). skip leaves one for the supervisor. */
  next_offline_capture(input: { skip?: boolean }): Promise<ToolResult<{ taken?: string; said?: string; photo?: boolean; room?: string | null; left: number; next?: string; say?: string }>>;
}

export type ToolName = keyof Tools;
export const TOOL_NAMES: readonly ToolName[] = [
  'find_location', 'confirm_location', 'find_asset', 'capture_evidence', 'search_documents',
  'find_open_items', 'draft_record', 'update_record', 'request_evidence', 'submit_for_review', 'get_my_tasks',
  'send_requested_photo', 'start_checklist', 'answer_checklist_step', 'submit_repair',
  'check_area', 'report_hazard', 'dismiss_hazard', 'set_watch_mode', 'next_offline_capture',
] as const;
