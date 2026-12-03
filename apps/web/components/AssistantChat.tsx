'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { prepareUpload, saveEvidence, sendTurn } from '@/app/p/[projectId]/assistant/actions';
import type { AgentState } from '@/lib/agent/session';
import { track } from '@/lib/analytics';

export interface ChatLine {
  who: 'you' | 'agent';
  text: string;
  photo?: string;
  heard?: boolean;
  tools?: { tool: string; ok: boolean; code?: string }[];
  problem?: boolean;
}

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/heic'];
const TOOL_WORDS: Record<string, string> = {
  find_location: 'found the room', confirm_location: 'confirmed the room', find_asset: 'found the door',
  capture_evidence: 'saved the photo and note', search_documents: 'searched the documents', find_open_items: 'checked open items',
  draft_record: 'made a draft', update_record: 'updated the draft', request_evidence: 'asked for a photo',
  submit_for_review: 'sent for review', get_my_tasks: 'checked your tasks', send_requested_photo: 'sent the requested photo',
};

/** Puts a file in storage the same way the phone does: signed URL, then a plain PUT. Capture first. */
async function upload(projectId: string, blob: Blob, contentType: string, kind: 'photo' | 'voice_note'): Promise<string> {
  const prep = await prepareUpload(projectId, contentType);
  if (!prep.ok) throw new Error(prep.message);
  const put = await fetch(prep.uploadUrl, { method: 'PUT', headers: { 'content-type': contentType, 'x-upsert': 'false' }, body: blob });
  if (!put.ok) throw new Error(`upload failed (${put.status})`);
  const saved = await saveEvidence({ projectId, clientId: prep.clientId, fileRef: prep.fileRef, contentType, kind });
  if (!saved.ok) throw new Error(saved.message);
  track('evidence_saved', { evidence_kind: kind });
  return saved.evidenceId;
}

let playing: HTMLAudioElement | null = null;
/** Speaks a reply in Safi's voice (from the server); the browser's own voice only if that fails. */
async function say(text: string) {
  playing?.pause();
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  try {
    const res = await fetch('/api/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
    if (!res.ok) throw new Error(String(res.status));
    const url = URL.createObjectURL(await res.blob());
    playing = new Audio(url);
    playing.onended = () => URL.revokeObjectURL(url);
    await playing.play();
  } catch {
    if ('speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  }
}

/** Examples on an empty chat: one for each thing Safi does. Tapping one puts it in the message box. */
const TRY = ["I'm in Room 214", 'What is still open here?', 'What do I need to do today?', 'Start the safety walk'];

export function AssistantChat({ projectId, rooms, initialLines, initialState }: {
  projectId: string; rooms: { name: string; qr: string }[]; initialLines: ChatLine[]; initialState: AgentState;
}) {
  const [lines, setLines] = useState<ChatLine[]>(initialLines);
  const [state, setState] = useState<AgentState>(initialState);
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  // On by default. If the person turns it off, that choice is kept on this browser.
  const [speakAloud, setSpeakAloudState] = useState(true);
  useEffect(() => {
    try { if (localStorage.getItem('safi.readAloud') === 'off') setSpeakAloudState(false); } catch { /* storage blocked: keep the default */ }
  }, []);
  const setSpeakAloud = (on: boolean) => {
    setSpeakAloudState(on);
    try { localStorage.setItem('safi.readAloud', on ? 'on' : 'off'); } catch { /* storage blocked */ }
  };
  const [fresh, setFresh] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [lines, busy]);
  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl); }, [photoUrl]);

  function choosePhoto(f: File | null) {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    if (f && !PHOTO_TYPES.includes(f.type)) {
      setLines((l) => [...l, { who: 'agent', text: 'Use a JPEG, PNG or HEIC photo.', problem: true }]);
      f = null;
    }
    setPhoto(f);
    setPhotoUrl(f ? URL.createObjectURL(f) : null);
  }

  async function turn(input: { text?: string; voice?: { blob: Blob; type: string }; qrCode?: string; label?: string }) {
    const started = performance.now();
    const inputMode = input.voice ? 'voice' : input.qrCode ? 'qr' : 'text';
    track('assistant_turn_started', { input_mode: inputMode });
    const shownPhoto = photoUrl;
    const youText = input.label ?? input.text ?? '';
    setLines((l) => [...(fresh ? [] : l), ...(youText || shownPhoto ? [{ who: 'you' as const, text: youText, photo: shownPhoto ?? undefined }] : [])]);
    setText('');
    try {
      let photoEvidenceId: string | undefined;
      let voiceEvidenceId: string | undefined;
      if (photo) {
        setBusy('Saving the photo…');
        photoEvidenceId = await upload(projectId, photo, photo.type, 'photo');
        setPhoto(null); setPhotoUrl(null);
      }
      if (input.voice) {
        setBusy('Saving what you said…');
        voiceEvidenceId = await upload(projectId, input.voice.blob, input.voice.type, 'voice_note');
      }
      setBusy('Thinking…');
      const out = await sendTurn({ projectId, text: input.text, photoEvidenceId, voiceEvidenceId, qrCode: input.qrCode, newSession: fresh || undefined });
      setFresh(false);
      if (!out.ok) {
        track('$exception', { error_code: 'assistant_failed' });
        setLines((l) => [...l, { who: 'agent', text: out.message, problem: true }]);
        return;
      }
      setState(out.state);
      track('assistant_turn_completed', { input_mode: inputMode, duration_ms: performance.now() - started });
      const completedTools = new Set(out.tools.filter((tool) => tool.ok).map((tool) => tool.tool));
      if (completedTools.has('draft_record')) track('report_started');
      if (completedTools.has('submit_for_review')) track('report_submitted');
      if (out.degraded) track('$exception', { error_code: 'assistant_unavailable' });
      setLines((l) => {
        const next = [...l];
        // A voice turn: show what speech-to-text heard as the worker's words.
        if (out.transcript !== undefined) next.push({ who: 'you', text: out.transcript || '(nothing heard)', heard: true });
        next.push({ who: 'agent', text: out.speak, tools: out.tools, problem: out.degraded });
        return next;
      });
      if (speakAloud) void say(out.speak);
    } catch (e) {
      track('$exception', { error_code: 'assistant_failed' });
      setLines((l) => [...l, { who: 'agent', text: (e as Error).message, problem: true }]);
    } finally {
      setBusy(null);
    }
  }

  async function toggleMic() {
    if (recording) {
      recorder.current?.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ['audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      chunks.current = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const mime = (rec.mimeType || type || 'audio/webm').split(';')[0];
        void turn({ voice: { blob: new Blob(chunks.current, { type: mime }), type: mime } });
      };
      recorder.current = rec;
      rec.start();
      setRecording(true);
    } catch {
      setLines((l) => [...l, { who: 'agent', text: 'The browser could not use the microphone. Allow it in the address bar, or type instead.', problem: true }]);
    }
  }

  const canSend = !busy && !recording && (text.trim() !== '' || photo !== null);

  return (
    <div className="assistant">
      <div className="assistant-bar">
        <div className="context">
          <span className={`chip${state.location ? ' on' : ''}`}>{state.location ? state.location.name : 'No room yet'}</span>
          {state.pendingLocation && <span className="chip wait">Confirm: {state.pendingLocation.name}?</span>}
          <span className={`chip${state.asset ? ' on' : ''}`}>{state.asset ? state.asset.tag : 'No item yet'}</span>
          {state.recordId && <Link className="chip link" href={`/records/${state.recordId}`}>Open the record →</Link>}
        </div>
        <div className="tools">
          {rooms.length > 0 && (
            <select aria-label="Scan a room code" value="" disabled={!!busy} onChange={(e) => {
              const r = rooms.find((x) => x.qr === e.target.value);
              if (r) void turn({ qrCode: r.qr, label: `(scanned the code of ${r.name})` });
            }}>
              <option value="">Scan a room code…</option>
              {rooms.map((r) => <option key={r.qr} value={r.qr}>{r.name}</option>)}
            </select>
          )}
          <label className="toggle"><input type="checkbox" checked={speakAloud} onChange={(e) => setSpeakAloud(e.target.checked)} /> Read replies aloud</label>
          <button type="button" className="secondary small" disabled={!!busy} onClick={() => { setFresh(true); setLines([]); setState({}); }}>New conversation</button>
        </div>
      </div>

      <div className="chat" aria-live="polite">
        {lines.length === 0 && (
          <div className="chat-empty">
            <img src="/safi/hello-256.png" alt="Safi waving" width={96} height={96} />
            <strong>Hey there, I&apos;m Safi. How can I help on site today?</strong>
            <span>Say where you are, then ask or report something. Tap an example to start:</span>
            <div className="try">
              {TRY.map((t) => <button key={t} type="button" className="chip" onClick={() => setText(t)}>{t}</button>)}
            </div>
            <span className="hint">To report a problem, add a photo and say what is wrong.</span>
          </div>
        )}
        {lines.map((l, i) => (
          <div key={i} className={`bubble ${l.who}${l.problem ? ' problem' : ''}${l.who === 'agent' && lines[i - 1]?.who !== 'agent' ? ' first' : ''}`}>
            {l.who === 'agent' && lines[i - 1]?.who !== 'agent' && <img className="safi-face" src="/safi/avatar-64.png" alt="Safi" width={28} height={28} />}
            {l.photo && <img src={l.photo} alt="Photo sent" />}
            {l.heard && <span className="hint">Heard: </span>}
            {l.text && <span>{l.text}</span>}
            {l.tools && l.tools.length > 0 && (
              <span className="did">{l.tools.map((t) => `${TOOL_WORDS[t.tool] ?? t.tool}${t.ok ? '' : ` (${t.code?.toLowerCase().replace(/_/g, ' ') ?? 'refused'})`}`).join(' · ')}</span>
            )}
          </div>
        ))}
        {busy && <div className="bubble agent busy first"><img className="safi-face" src="/safi/thinking-128.png" alt="Safi is thinking" width={28} height={28} />{busy}</div>}
        <div ref={end} />
      </div>

      <form className="composer" onSubmit={(e) => { e.preventDefault(); if (canSend) void turn({ text: text.trim() }); }}>
        {photoUrl && (
          <div className="pending-photo">
            <img src={photoUrl} alt="Photo to send" />
            <button type="button" className="secondary small" onClick={() => choosePhoto(null)}>Remove</button>
          </div>
        )}
        <div className="composer-row">
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/heic" capture="environment" hidden onChange={(e) => choosePhoto(e.target.files?.[0] ?? null)} />
          <button type="button" className="secondary icon" title="Add a photo" aria-label="Add a photo" disabled={!!busy || recording} onClick={() => fileInput.current?.click()}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
          </button>
          <input className="composer-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={recording ? 'Listening… click the button again when you are done' : 'Message Safi'} disabled={recording || !!busy} />
          <button type="button" className={recording ? 'cta icon' : 'secondary icon'} title={recording ? 'Done talking' : 'Talk'} aria-label={recording ? 'Done talking' : 'Talk'} disabled={!!busy} onClick={() => void toggleMic()}>
            {recording
              ? <svg width="20" height="20" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>
              : <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>}
          </button>
          <button type="submit" className="primary" disabled={!canSend}>Send</button>
        </div>
      </form>
    </div>
  );
}
