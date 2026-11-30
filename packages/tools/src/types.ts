/**
 * Contracts for the 11 agent tools (spec section 5).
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

export type ToolResult<T> =
  | { ok: true; data: T; message?: Message }
  | { ok: false; error: { code: ErrorCode; detail: string }; message: Message };

export type Origin = 'crew_identified' | 'ai_suggested_crew_accepted' | 'ai_suggested_pending';
export type LocationSource = 'voice_confirmed' | 'qr_scanned' | 'camera_suggested_confirmed' | 'reviewer_corrected';

export interface LocationRef { id: UUID; name: string; kind: 'building' | 'level' | 'room' | 'area'; path: string }
export interface AssetRef { id: UUID; tag: string; type: string; locationId: UUID }
export interface EvidenceRef { id: UUID; kind: 'photo' | 'voice_note' | 'reading' | 'clip'; capturedAt: string }
export interface RecordSummary { id: UUID; type: string; workStatus: string; assetTag?: string; description?: string; originalPhotoUrl?: string }
export interface Citation { documentId: UUID; title: string; revision: string }

export interface Tools {
  /** Several matches means ok:false with code AMBIGUOUS. */
  find_location(ctx: ActiveContext, input: { query: string }): Promise<ToolResult<{ matches: LocationRef[] }>>;
  confirm_location(ctx: ActiveContext, input: { locationId: UUID; source: LocationSource }): Promise<ToolResult<{ active: LocationRef }>>;
  find_asset(ctx: ActiveContext, input: { query: string; locationId?: UUID }): Promise<ToolResult<{ matches: AssetRef[] }>>;
  /** Saves right away, even when location or asset is unclear (capture first). */
  capture_evidence(ctx: ActiveContext, input: { kind: EvidenceRef['kind']; clientId: UUID; fileRef?: string; transcript?: string }): Promise<ToolResult<{ evidence: EvidenceRef }>>;
  /** Cites the document and revision, or returns NO_APPROVED_SOURCE. Never guesses. */
  search_documents(ctx: ActiveContext, input: { question: string }): Promise<ToolResult<{ answer: string; sources: Citation[] }>>;
  find_open_items(ctx: ActiveContext, input: { locationId?: UUID; assetId?: UUID }): Promise<ToolResult<{ records: RecordSummary[] }>>;
  /** Creates a DRAFT only. Never approves, closes or dismisses (design rule 6). */
  draft_record(ctx: ActiveContext, input: { type: string; fields: Record<string, unknown>; evidenceIds: UUID[]; origin: Origin; clientId: UUID }): Promise<ToolResult<{ record: RecordSummary; missingFields: string[] }>>;
  update_record(ctx: ActiveContext, input: { recordId: UUID; changes: Record<string, unknown> }): Promise<ToolResult<{ record: RecordSummary }>>;
  /** Sends a specific photo request to the assigned worker. */
  request_evidence(ctx: ActiveContext, input: { recordId: UUID; instruction: string }): Promise<ToolResult<{ requestId: UUID }>>;
  submit_for_review(ctx: ActiveContext, input: { recordId: UUID }): Promise<ToolResult<{ record: RecordSummary }>>;
  get_my_tasks(ctx: ActiveContext, input: { locationId?: UUID }): Promise<ToolResult<{ tasks: Array<{ actionId: UUID; recordId: UUID; instruction?: string; requestedEvidence?: string }> }>>;
}

export type ToolName = keyof Tools;
export const TOOL_NAMES: readonly ToolName[] = [
  'find_location', 'confirm_location', 'find_asset', 'capture_evidence', 'search_documents',
  'find_open_items', 'draft_record', 'update_record', 'request_evidence', 'submit_for_review', 'get_my_tasks',
] as const;
