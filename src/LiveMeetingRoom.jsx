import React, { useEffect, useRef, useState } from 'react';
import {
  LiveKitRoom, RoomAudioRenderer, ParticipantTile, useRoomContext,
  useParticipants, useLocalParticipant, useTracks, useChat
} from '@livekit/components-react';
import { RoomEvent, Track, ConnectionState } from 'livekit-client';
import { BackgroundPanel, useCameraBackground } from './CameraBackground.jsx';
import { jsPDF } from 'jspdf';
import '@livekit/components-styles';
import './live-room.css';

const API_BASE = import.meta.env.VITE_API_URL || "/api";

// Waits until the LiveKit room is really connected (its peer connection exists) before data is sent.
function waitForConnected(room, timeout = 15000) {
  if (room.state === ConnectionState.Connected) return Promise.resolve(true);
  return new Promise(resolve => {
    let timer;
    const finish = (ok) => {
      window.clearTimeout(timer);
      room.off(RoomEvent.Connected, onUp); room.off(RoomEvent.Reconnected, onUp);
      resolve(ok);
    };
    const onUp = () => finish(true);
    timer = window.setTimeout(() => finish(room.state === ConnectionState.Connected), timeout);
    room.on(RoomEvent.Connected, onUp); room.on(RoomEvent.Reconnected, onUp);
  });
}

// Sends a JSON data message once connected, retrying a few times if the connection is still settling.
async function sendData(room, message, options = {}) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await waitForConnected(room);
      await room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(message)), { reliable: true, ...options });
      return;
    } catch (e) {
      lastError = e;
      await new Promise(resolve => window.setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError;
}

// Short two-note chime so the teacher notices someone is waiting. Silent if the browser blocks audio.
function playChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.18);
      gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + i * 0.18 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.28);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.18); osc.stop(ctx.currentTime + i * 0.18 + 0.3);
    });
    window.setTimeout(() => ctx.close().catch(() => {}), 900);
  } catch {}
}

// Host side of the waiting room: lock state, who is waiting, Admit / Reject.
// The Lock / Unlock button flips the instant it is clicked (optimistic) and is rolled back only if the server refuses.
// Background polls can never undo a click: every Lock / Unlock / Admit / Reject bumps `changeEpoch`, and a poll answer
// is only used if no change happened while it was on its way (no timing guesses, so a slow tunnel cannot flip it back).
function useWaitingRoom(code, enabled) {
  const [state, setState] = useState({ locked: false, requests: [] });
  const [notice, setNotice] = useState('');
  const seen = useRef(new Set());
  const [lockBusy, setLockBusy] = useState(false);
  const changeEpoch = useRef(0);
  const lockInFlight = useRef(false);
  useEffect(() => {
    if (!enabled || !code) return;
    let alive = true;
    const applyRequests = (requests) => {
      setState(old => ({ ...old, requests }));
      const fresh = requests.filter(r => !seen.current.has(r.userId));
      seen.current = new Set(requests.map(r => r.userId));
      if (fresh.length) playChime();
    };
    // Instant updates: the server pushes lock changes and new / decided join requests the moment they happen.
    // The 2-second poll below stays as a fallback.
    let source = null;
    try {
      source = new EventSource(`${API_BASE}/meetings/${encodeURIComponent(code)}/events`, { withCredentials: true });
      source.addEventListener('waiting', (event) => {
        if (!alive) return;
        try { applyRequests(JSON.parse(event.data).requests || []); } catch {}
      });
      source.addEventListener('lock', (event) => {
        if (!alive || lockInFlight.current) return; // our own click is still being confirmed
        try { const { locked } = JSON.parse(event.data); setState(old => ({ locked: !!locked, requests: locked ? old.requests : [] })); } catch {}
      });
    } catch {}
    const tick = async () => {
      const epochAtStart = changeEpoch.current;
      try {
        const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(code)}/waiting`, { credentials: 'include', cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (!alive) return;
        if (lockInFlight.current || changeEpoch.current !== epochAtStart) return; // stale answer: a click happened meanwhile
        setState(old => ({ ...old, locked: !!data.locked }));
        applyRequests(data.requests || []);
      } catch {}
    };
    tick();
    const timer = window.setInterval(tick, 2000);
    return () => { alive = false; window.clearInterval(timer); if (source) source.close(); };
  }, [code, enabled]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  async function setLocked(locked) {
    if (!enabled || !code || lockInFlight.current) return; // only the host's room ever enables this
    const previous = state.locked;
    lockInFlight.current = true; changeEpoch.current += 1;
    setLockBusy(true);
    setState(old => ({ locked, requests: locked ? old.requests : [] })); // instant: the button changes right now
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(code)}/lock`, {
        method: 'POST', credentials: 'include', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locked })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'Could not change the lock.');
      setState(old => ({ ...old, locked: !!data.locked }));
      setNotice(data.message);
    } catch (e) {
      setState(old => ({ ...old, locked: previous })); // server refused: put the button back
      setNotice(e.name === 'AbortError' ? 'The lock change timed out. Please try again.' : e.message);
    } finally {
      window.clearTimeout(timeout);
      changeEpoch.current += 1; lockInFlight.current = false; setLockBusy(false);
    }
  }
  async function decide(userId, action) {
    changeEpoch.current += 1;
    setState(old => ({ ...old, requests: old.requests.filter(r => r.userId !== userId) })); // instant
    try {
      const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(code)}/waiting/${encodeURIComponent(userId)}/${action}`, { method: 'POST', credentials: 'include', cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || 'Could not update the request.');
      setNotice(data.message);
    } catch (e) {
      setNotice(e.message); // the next poll puts the request back if it is still waiting
    } finally { changeEpoch.current += 1; }
  }
  return { ...state, notice, setNotice, setLocked, decide, lockBusy };
}

function WaitingRoomCard({ waiting }) {
  const [expanded, setExpanded] = useState(false);
  const visibleRequests = expanded ? waiting.requests : waiting.requests.slice(0, 4);
  return (
    <section className="yoom-tool-card yoom-waiting-card" id="yoom-waiting-room">
      <h2>Waiting room <span>{waiting.requests.length}</span></h2>
      <button type="button" className={`yoom-lock-toggle ${waiting.locked ? 'is-locked' : ''}`} aria-busy={waiting.lockBusy} onClick={() => waiting.setLocked(!waiting.locked)}>
        <i className={`bi ${waiting.locked ? 'bi-unlock-fill' : 'bi-lock-fill'}`} /> {waiting.locked ? 'Unlock class' : 'Lock class'}
      </button>
      <small className={`yoom-lock-state ${waiting.locked ? 'locked' : ''}`}>
        <i className={`bi ${waiting.locked ? 'bi-lock-fill' : 'bi-unlock'}`} /> {waiting.locked ? 'Class is locked. New people must wait here for you.' : 'Class is open. Lock it to make new people wait here.'}
      </small>
      <div className="yoom-waiting-list">
        {visibleRequests.map(r => (
          <div className="yoom-person" key={r.userId}>
            <div className="yoom-avatar">{(r.name || '?').slice(0, 1).toUpperCase()}</div>
            <div className="yoom-person-name"><b>{r.name}</b><small>Wants to join{r.meetingTitle ? ` “${r.meetingTitle}”` : ''}</small></div>
            <div className="yoom-person-actions">
              <button className="yoom-admit" onClick={() => waiting.decide(r.userId, 'admit')}>Admit</button>
              <button onClick={() => waiting.decide(r.userId, 'reject')}>Reject</button>
            </div>
          </div>
        ))}
      </div>
      {waiting.requests.length > 4 && <button type="button" className="yoom-waiting-more" onClick={() => setExpanded(v => !v)}>{expanded ? 'See less' : `See more (${waiting.requests.length - 4})`}</button>}
      {!waiting.requests.length && <small className="yoom-waiting-empty">{waiting.locked ? 'No one is waiting right now.' : 'Nobody is waiting.'}</small>}
    </section>
  );
}

function ParticipantActivityNotifications() {
  const room = useRoomContext();
  const [notifications, setNotifications] = useState([]);
  const nextId = useRef(0);
  const connectedAnnounced = useRef(false);

  useEffect(() => {
    let active = room.state === ConnectionState.Connected;
    const addNotification = (name, action) => {
      const id = ++nextId.current;
      setNotifications(current => [...current, { id, text: `${name} ${action} the meeting` }]);
      window.setTimeout(() => setNotifications(current => current.filter(item => item.id !== id)), 5000);
    };
    const onConnected = () => {
      active = true;
      if (connectedAnnounced.current) return;
      connectedAnnounced.current = true;
      const participant = room.localParticipant;
      addNotification(participant.name || participant.identity || 'A participant', 'joined');
    };
    const onParticipantConnected = participant => {
      if (active) addNotification(participant.name || participant.identity || 'A participant', 'joined');
    };
    const onParticipantDisconnected = participant => {
      if (active) addNotification(participant.name || participant.identity || 'A participant', 'left');
    };
    room.on(RoomEvent.Connected, onConnected);
    room.on(RoomEvent.ParticipantConnected, onParticipantConnected);
    room.on(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
    if (room.state === ConnectionState.Connected) onConnected();
    return () => {
      active = false;
      room.off(RoomEvent.Connected, onConnected);
      room.off(RoomEvent.ParticipantConnected, onParticipantConnected);
      room.off(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
    };
  }, [room]);

  if (!notifications.length) return null;
  return (
    <div className="yoom-participant-notices" role="status" aria-live="polite">
      {notifications.map(item => <div className="yoom-participant-notice" key={item.id}>{item.text}</div>)}
    </div>
  );
}

// Live quiz / poll. The teacher creates it; students answer, can change their answer (shown as "edited"), and everyone sees who chose what.
function ActivitiesPanel({ roomCode, isHost, onOpenCount, onOpenTab }) {
  const [activities, setActivities] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ kind: 'poll', question: '', options: ['', ''], correctIndex: 0 });
  const [drafts, setDrafts] = useState({});
  const [busy, setBusy] = useState('');
  const seenIds = useRef(null);
  const base = `${API_BASE}/meetings/${encodeURIComponent(roomCode)}/activities`;

  async function load() {
    try {
      const res = await fetch(base, { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Could not load quizzes and polls.');
      const list = data.activities || [];
      setActivities(list);
      setError('');
      onOpenCount?.(list.filter(a => a.status === 'open' && (isHost || a.myChoice === null)).length);
      if (seenIds.current === null) seenIds.current = new Set(list.map(a => a.id));
      else {
        const fresh = list.filter(a => !seenIds.current.has(a.id) && a.status === 'open');
        list.forEach(a => seenIds.current.add(a.id));
        if (fresh.length && !isHost) setNotice(`New ${fresh[0].kind} from your teacher: ${fresh[0].question}`);
      }
    } catch (e) { setError(e.message); }
  }
  useEffect(() => {
    load();
    const timer = window.setInterval(load, 2500);
    return () => window.clearInterval(timer);
  }, [roomCode]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 9000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function post(url, body) {
    const res = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || 'Something went wrong.');
    return data;
  }
  function setOption(index, value) { setForm(f => ({ ...f, options: f.options.map((o, i) => i === index ? value : o) })); }
  function addOption() { setForm(f => f.options.length < 6 ? { ...f, options: [...f.options, ''] } : f); }
  function removeOption(index) {
    setForm(f => {
      if (f.options.length <= 2) return f;
      const options = f.options.filter((_, i) => i !== index);
      const correctIndex = f.correctIndex === index ? 0 : f.correctIndex > index ? f.correctIndex - 1 : f.correctIndex;
      return { ...f, options, correctIndex };
    });
  }
  async function launch(e) {
    e.preventDefault(); setError('');
    const options = form.options.map(o => o.trim());
    if (!form.question.trim()) { setError('Enter a question.'); return; }
    if (options.some(o => !o)) { setError('Fill in every answer option, or remove the empty ones.'); return; }
    setBusy('create');
    try {
      await post(base, { kind: form.kind, question: form.question.trim(), options, correctIndex: form.kind === 'quiz' ? form.correctIndex : undefined });
      setForm({ kind: form.kind, question: '', options: ['', ''], correctIndex: 0 });
      setCreating(false);
      await load();
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  }
  async function submitAnswer(activity) {
    const choice = drafts[activity.id] ?? activity.myChoice;
    if (choice === null || choice === undefined) return;
    setBusy(activity.id); setError('');
    try { await post(`${base}/${activity.id}/respond`, { choice }); setDrafts(d => { const n = { ...d }; delete n[activity.id]; return n; }); await load(); }
    catch (err) { setError(err.message); } finally { setBusy(''); }
  }
  async function closeActivity(activity) {
    setBusy(activity.id); setError('');
    try { await post(`${base}/${activity.id}/close`); await load(); }
    catch (err) { setError(err.message); } finally { setBusy(''); }
  }

  return (
    <section className="yoom-activities">
      <div className="yoom-activities-head">
        <div><h2>Quiz &amp; Poll</h2><small>{isHost ? 'Ask your class a question and watch the answers arrive live.' : 'Answer your teacher’s questions. You can change your answer while it is open.'}</small></div>
        {isHost && <button className="yoom-activity-primary" onClick={() => setCreating(v => !v)}>{creating ? 'Cancel' : '+ New quiz / poll'}</button>}
      </div>
      {error && <small className="yoom-notice">{error}</small>}
      {isHost && creating && (
        <form className="yoom-activity-form" onSubmit={launch}>
          <div className="yoom-activity-kind">
            <button type="button" className={form.kind === 'poll' ? 'active' : ''} onClick={() => setForm(f => ({ ...f, kind: 'poll' }))}>Poll</button>
            <button type="button" className={form.kind === 'quiz' ? 'active' : ''} onClick={() => setForm(f => ({ ...f, kind: 'quiz' }))}>Quiz</button>
          </div>
          <label>Question<textarea value={form.question} maxLength={500} rows={2} onChange={e => setForm(f => ({ ...f, question: e.target.value }))} placeholder={form.kind === 'quiz' ? 'e.g. What is 12 × 12?' : 'e.g. Should we revise chapter 3 tomorrow?'} /></label>
          <div className="yoom-activity-options">
            <span>{form.kind === 'quiz' ? 'Answer options (select the correct one)' : 'Answer options'}</span>
            {form.options.map((option, i) => (
              <div className="yoom-activity-option-row" key={i}>
                {form.kind === 'quiz' && <input type="radio" name="correct-option" checked={form.correctIndex === i} onChange={() => setForm(f => ({ ...f, correctIndex: i }))} aria-label={`Option ${i + 1} is correct`} />}
                <input value={option} maxLength={200} onChange={e => setOption(i, e.target.value)} placeholder={`Option ${i + 1}`} />
                {form.options.length > 2 && <button type="button" onClick={() => removeOption(i)} aria-label={`Remove option ${i + 1}`}>✕</button>}
              </div>
            ))}
            {form.options.length < 6 && <button type="button" className="yoom-activity-add" onClick={addOption}>+ Add option</button>}
          </div>
          <button type="submit" className="yoom-activity-primary" disabled={busy === 'create'}>{busy === 'create' ? 'Starting…' : `Start ${form.kind}`}</button>
        </form>
      )}
      {!activities.length && <p className="yoom-activity-empty">{isHost ? 'No quiz or poll yet. Create one and your students will see it instantly.' : 'No quiz or poll yet. Your teacher will start one here.'}</p>}
      {activities.map(activity => {
        const open = activity.status === 'open';
        const answered = activity.myChoice !== null && activity.myChoice !== undefined;
        const draft = drafts[activity.id] ?? activity.myChoice;
        const showResults = isHost || answered || !open;
        const total = activity.responses.length;
        return (
          <article className={`yoom-activity-card ${open ? 'is-open' : ''}`} key={activity.id}>
            <header>
              <span className={`yoom-activity-chip ${activity.kind}`}>{activity.kind === 'quiz' ? 'Quiz' : 'Poll'}</span>
              <span className={`yoom-activity-chip ${open ? 'live' : 'closed'}`}>{open ? '● Live' : 'Closed'}</span>
              <small>{total} answered</small>
              {isHost && open && <button className="yoom-activity-close" disabled={busy === activity.id} onClick={() => closeActivity(activity)}>Close</button>}
            </header>
            <h3>{activity.question}</h3>
            {!isHost && open && (
              <div className="yoom-activity-answer">
                {activity.options.map((option, i) => (
                  <label key={i} className={draft === i ? 'selected' : ''}>
                    <input type="radio" name={`activity-${activity.id}`} checked={draft === i} onChange={() => setDrafts(d => ({ ...d, [activity.id]: i }))} />
                    <span>{option}</span>
                  </label>
                ))}
                <div className="yoom-activity-answer-foot">
                  <button className="yoom-activity-primary" disabled={busy === activity.id || draft === null || draft === undefined || (answered && draft === activity.myChoice)} onClick={() => submitAnswer(activity)}>{answered ? 'Update answer' : 'Submit answer'}</button>
                  {answered && <small>Your answer is saved{activity.myEdited ? ' · edited' : ''}. You can change it until the teacher closes this.</small>}
                </div>
              </div>
            )}
            {showResults ? (
              <div className="yoom-activity-results">
                {activity.options.map((option, i) => {
                  const voters = activity.responses.filter(r => r.choice === i);
                  const pct = total ? Math.round(voters.length * 100 / total) : 0;
                  const isCorrect = activity.correctIndex === i;
                  return (
                    <div className={`yoom-result ${isCorrect ? 'correct' : ''} ${activity.myChoice === i ? 'mine' : ''}`} key={i}>
                      <div className="yoom-result-head"><span>{option}{isCorrect && <em> ✓ Correct answer</em>}</span><b>{voters.length} · {pct}%</b></div>
                      <div className="yoom-result-bar"><i style={{ width: `${pct}%` }} /></div>
                      {voters.length > 0 && <div className="yoom-result-voters">{voters.map(v => (
                        <span key={v.userId} className={`yoom-voter ${activity.correctIndex !== null ? (isCorrect ? 'right' : 'wrong') : ''}`}>{v.name}{v.edited && <small> (edited)</small>}</span>
                      ))}</div>}
                    </div>
                  );
                })}
              </div>
            ) : <small className="yoom-activity-hint">Answer to see how everyone responded.</small>}
          </article>
        );
      })}
      {notice && <div className="yoom-floating-notice" role="status"><span>{notice}</span><button onClick={() => { setNotice(''); onOpenTab?.(); }}>Open</button></div>}
    </section>
  );
}

export default function LiveMeetingRoom({ room, onLeave, onEnd }) {
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [activeView, setActiveView] = useState('video');
  const [openActivities, setOpenActivities] = useState(0);
  const waiting = useWaitingRoom(room?.id, !!(room?.isHost && room?.token));
  const endingRef = useRef(false);

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(room.joinUrl);
      setCopied(true);
    } catch {
      window.prompt('Copy this meeting link:', room.joinUrl);
      setCopied(true);
    }
    window.setTimeout(() => setCopied(false), 2600);
  }

  async function endClassNow() {
    if (endingRef.current) return;
    endingRef.current = true;
    await new Promise(resolve => {
      const timeout = window.setTimeout(() => resolve(false), 12000);
      window.dispatchEvent(new CustomEvent('yoom:save-whiteboard-before-end', {
        detail: { resolve: () => { window.clearTimeout(timeout); resolve(true); } }
      }));
    });
    const result = await onEnd();
    if (result === false) endingRef.current = false;
  }

  if (!room?.token || !room?.livekitUrl) return <div className="live-room-loading">Connecting to your classroom…</div>;

  return (
    <LiveKitRoom
      token={room.token}
      serverUrl={room.livekitUrl}
      connect
      audio={false}
      video={false}
      onError={(e) => setError(e.message)}
      onDisconnected={() => { if (!endingRef.current) onLeave(); }}
      data-lk-theme="default"
      className="yoom-live-room"
    >
      <div className="yoom-live-header">
        <div className="yoom-live-brand">
          <b>MeetSpace</b><span>/</span><strong>{room.title}</strong>
          <small className="live-pill">● LIVE · {room.recording ? 'RECORDING' : 'TEST MODE — NOT RECORDED'}</small>
          <small className="yoom-room-code">Code: {room.id}</small>
        </div>
        <div className="yoom-header-actions">
          <button onClick={copyInvite}>{copied ? '✓ Link copied' : 'Copy invite link'}</button>
          {room.isHost && <button className={waiting.locked ? 'is-locked' : ''} aria-busy={waiting.lockBusy} onClick={() => waiting.setLocked(!waiting.locked)} title={waiting.locked ? 'Class is locked. Click to unlock it.' : 'Lock the class so new people wait for you.'}><i className={`bi ${waiting.locked ? 'bi-unlock-fill' : 'bi-lock-fill'}`} /> {waiting.locked ? 'Unlock class' : 'Lock class'}{waiting.requests.length > 0 && <span className="yoom-lock-badge">{waiting.requests.length}</span>}</button>}
          <button onClick={onLeave}>Leave meeting</button>
          {room.isHost && <button className="end-class" onClick={endClassNow}>End class</button>}
        </div>
      </div>

      <div className="yoom-live-content">
        <main className="yoom-stage">
          <nav className="yoom-stage-tabs" aria-label="Classroom view">
            <button className={activeView === 'video' ? 'active' : ''} onClick={() => setActiveView('video')}>Meeting</button>
            <button className={activeView === 'board' ? 'active' : ''} onClick={() => setActiveView('board')}>Whiteboard</button>
            <button className={activeView === 'activities' ? 'active' : ''} onClick={() => setActiveView('activities')}>Quiz &amp; Poll{openActivities > 0 && <span className="yoom-tab-badge">{openActivities}</span>}</button>
          </nav>
          <div className="yoom-stage-view" style={{ display: activeView === 'video' ? 'block' : 'none' }}>
            <MeetingStage isHost={room.isHost} roomCode={room.id} waiting={room.isHost ? waiting : null} />
          </div>
          <div className="yoom-stage-view yoom-stage-board" style={{ display: activeView === 'board' ? 'block' : 'none' }}>
            <Whiteboard roomCode={room.id} isHost={room.isHost} />
          </div>
          <div className="yoom-stage-view" style={{ display: activeView === 'activities' ? 'block' : 'none' }}>
            <ActivitiesPanel roomCode={room.id} isHost={room.isHost} onOpenCount={setOpenActivities} onOpenTab={() => setActiveView('activities')} />
          </div>
        </main>

        <aside className="yoom-class-tools">
          {room.isHost && <WaitingRoomCard waiting={waiting} />}
          <ParticipantsPanel isHost={room.isHost} roomCode={room.id} />
        </aside>
      </div>
      <RoomAudioRenderer />
      <ParticipantActivityNotifications />
      {room.isHost && waiting.notice && <div className="yoom-floating-notice yoom-lock-notice" role="status"><span>{waiting.notice}</span></div>}
      {error && <div className="yoom-live-error">{error}</div>}
    </LiveKitRoom>
  );
}

function MeetingStage({ isHost, roomCode, waiting }) {
  const room = useRoomContext();
  const participants = useParticipants();
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant();
  useMicrophoneStatusRefresh();
  const tracks = useTracks(
    [{ source: Track.Source.Camera, withPlaceholder: true }, { source: Track.Source.ScreenShare, withPlaceholder: false }],
    { onlySubscribed: false }
  );
  const [mediaError, setMediaError] = useState('');
  const [chatOpen, setChatOpen] = useState(false);
  const [screenShareAllowed, setScreenShareAllowed] = useState(false);
  const [screenShareRequest, setScreenShareRequest] = useState(false);
  const background = useCameraBackground();
  const [backgroundOpen, setBackgroundOpen] = useState(false);

  useEffect(() => {
    const onData = (payload, participant) => {
      try {
        const message = JSON.parse(new TextDecoder().decode(payload));
        if (message.type === 'yoom-screen-share-permission') setScreenShareAllowed(Boolean(message.allowed));
        if (message.type === 'yoom-screen-share-request' && isHost) setScreenShareRequest(true);
      } catch {}
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => room.off(RoomEvent.DataReceived, onData);
  }, [room, isHost]);

  useEffect(() => {
    if (!isHost) return;
    sendData(room, { type: 'yoom-screen-share-permission', allowed: screenShareAllowed }, { topic: 'yoom-control' }).catch(() => {});
  }, [participants.length, isHost, screenShareAllowed, room]);

  const secureMediaAvailable = () =>
    Boolean(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  async function toggleDevice(kind) {
    setMediaError('');
    if (!secureMediaAvailable()) {
      setMediaError('Camera and microphone require HTTPS (or localhost). Open this LAN site using HTTPS, or enable Chrome insecure-origin testing for this address.');
      return;
    }
    try {
      if (kind === 'microphone') await localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled);
      else await localParticipant.setCameraEnabled(!isCameraEnabled);
    } catch (e) {
      setMediaError(e.message || `Could not access your ${kind}. Check browser permissions and device availability.`);
    }
  }

  async function toggleScreenShare() {
    setMediaError('');
    if (!screenShareAllowed && !isHost) {
      try {
        await sendData(room, { type: 'yoom-screen-share-request' }, { topic: 'yoom-control' });
        setMediaError('Screen-sharing permission requested from the host.');
      } catch { setMediaError('Could not request screen-sharing permission.'); }
      return;
    }
    if (!secureMediaAvailable() || !navigator.mediaDevices.getDisplayMedia) {
      setMediaError('Screen sharing requires HTTPS (or localhost) and a browser that supports screen capture.');
      return;
    }
    try { await localParticipant.setScreenShareEnabled(!isScreenShareEnabled); }
    catch (e) { setMediaError(e.message || 'Screen sharing could not start.'); }
  }

  async function setSharePermission(allowed) {
    setScreenShareAllowed(allowed);
    try {
      await sendData(room, { type: 'yoom-screen-share-permission', allowed }, { topic: 'yoom-control' });
      if (allowed) setScreenShareRequest(false);
    } catch (e) { setMediaError(`Permission broadcast failed: ${e.message || 'connection unavailable'}. Please retry after all participants are connected.`); }
  }

  const sharingIdentities = new Set(tracks.filter(t => t.source === Track.Source.ScreenShare).map(t => t.participant.identity));
  const visibleTracks = tracks
    .filter(t => !(t.source === Track.Source.Camera && sharingIdentities.has(t.participant.identity)))
    .sort((a, b) => (b.source === Track.Source.ScreenShare ? 1 : 0) - (a.source === Track.Source.ScreenShare ? 1 : 0));

  return (
    <div className="yoom-meeting-stage">
      <div className="yoom-video-grid">
        {visibleTracks.length ? visibleTracks.slice(0, 6).map((trackRef) => (
          <div className={`yoom-video-tile ${trackRef.source === Track.Source.ScreenShare ? 'yoom-screen-tile' : ''}`} key={`${trackRef.participant.identity}-${trackRef.source}`}>
            <MicrophoneStatusIcon participant={trackRef.participant} />
            {trackRef.source === Track.Source.Camera && trackRef.participant.isCameraEnabled === false ? (
              <div className="yoom-camera-placeholder">
                <ParticipantAvatar participant={trackRef.participant} />
                <b>{trackRef.participant.name || trackRef.participant.identity}</b>
                {trackRef.participant.isLocal && <span className="yoom-you-badge">You</span>}
              </div>
            ) : (
              <>
                <ParticipantTile trackRef={trackRef} />
                {trackRef.participant.isLocal && <span className="yoom-you-badge">You</span>}
              </>
            )}
          </div>
        )) : participants.slice(0, 6).map(p => (
          <div className="yoom-video-placeholder" key={p.identity}>
            <MicrophoneStatusIcon participant={p} />
            <ParticipantAvatar participant={p} />
            <b>{p.name || p.identity}{p.isLocal ? ' · You' : ''}</b>
          </div>
        ))}
      </div>
      <div className="yoom-media-controls">
        <button className={isMicrophoneEnabled ? '' : 'is-off'} onClick={() => toggleDevice('microphone')}><i className={`bi ${isMicrophoneEnabled ? 'bi-mic' : 'bi-mic-mute'}`} /> {isMicrophoneEnabled ? 'Mute microphone' : 'Unmute microphone'}</button>
        <button className={isCameraEnabled ? '' : 'is-off'} onClick={() => toggleDevice('camera')}>
          <i className={`bi ${isCameraEnabled ? 'bi-camera-video' : 'bi-camera-video-off'}`} /> {isCameraEnabled ? 'Turn camera off' : 'Turn camera on'}
        </button>
        <button className={isScreenShareEnabled ? 'is-on' : ''} onClick={toggleScreenShare}>
          <i className="bi bi-display" /> {isScreenShareEnabled ? 'Stop sharing' : 'Share screen'}
        </button>
        <button className={backgroundOpen || background.effect.type !== 'none' ? 'is-on' : ''} onClick={() => setBackgroundOpen(v => !v)}>
          <i className="bi bi-person-bounding-box" /> Background
        </button>
        <button className={chatOpen ? 'is-on' : ''} onClick={() => setChatOpen(v => !v)}>
          <i className="bi bi-chat-dots" /> Chat
        </button>
        {isHost && waiting && <button className={waiting.locked ? 'is-on' : ''} aria-busy={waiting.lockBusy} onClick={() => waiting.setLocked(!waiting.locked)}>
          <i className={`bi ${waiting.locked ? 'bi-unlock-fill' : 'bi-lock-fill'}`} /> {waiting.locked ? 'Unlock class' : 'Lock class'}
        </button>}
        {isHost && <button className={screenShareAllowed ? 'is-on' : ''} onClick={() => setSharePermission(!screenShareAllowed)}>
          <i className="bi bi-shield-check" /> {screenShareAllowed ? 'Disable participant sharing' : 'Allow participant sharing'}
        </button>}
      </div>
      {backgroundOpen && <BackgroundPanel background={background} onClose={() => setBackgroundOpen(false)} />}
      {mediaError && <div className="yoom-media-notice">{mediaError}</div>}
      {screenShareRequest && isHost && <div className="yoom-media-notice">A participant is requesting screen-sharing permission. Use “Allow participant sharing” to enable it.</div>}
      {chatOpen && <ChatPanel meetingCode={roomCode || window.location.pathname.split("/").pop()} />}
    </div>
  );
}

function useMicrophoneStatusRefresh() {
  const room = useRoomContext();
  const [, refresh] = useState(0);

  useEffect(() => {
    const update = () => refresh(version => version + 1);
    const events = [
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
    ];
    events.forEach(event => room.on(event, update));
    return () => events.forEach(event => room.off(event, update));
  }, [room]);
}

function MicrophoneStatusIcon({ participant }) {
  const isEnabled = participant.isMicrophoneEnabled;
  const status = isEnabled ? 'on' : 'muted';
  const label = `${participant.name || participant.identity}'s microphone ${status}`;

  return (
    <span className={`yoom-mic-status ${isEnabled ? 'is-on' : 'is-off'}`} role="img" aria-label={label} title={label}>
      <i className={`bi ${isEnabled ? 'bi-mic-fill' : 'bi-mic-mute-fill'}`} aria-hidden="true" />
    </span>
  );
}

function ParticipantAvatar({ participant }) {
  const identity = participant.identity || '';
  const userId = identity.match(/^user-(\d+)$/)?.[1];
  const avatarUrl = useRef(userId ? `${API_BASE}/account/avatar/${userId}?v=${Date.now()}` : null).current;
  const [imageFailed, setImageFailed] = useState(false);
  const name = participant.name || identity || '?';

  return (
    <div className="yoom-video-avatar" role="img" aria-label={`${name}'s profile picture`}>
      {avatarUrl && !imageFailed
        ? <img src={avatarUrl} alt="" onError={() => setImageFailed(true)} />
        : name.slice(0, 1).toUpperCase()}
    </div>
  );
}

function ChatPanel({ meetingCode }) {
  const room = useRoomContext();
  const { chatMessages, send } = useChat();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [history, setHistory] = useState([]);
  const listRef = useRef(null);
  useEffect(() => {
    let alive = true;
    const load = (showError) => fetch(`${API_BASE}/meetings/${encodeURIComponent(meetingCode)}/chat`, { credentials: 'include' })
      .then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.message || 'Could not load chat.'); return d; })
      .then(d => { if (alive) setHistory(d.messages || []); })
      .catch(e => { if (alive && showError) setError(e.message); });
    load(true);
    const timer = window.setInterval(() => load(false), 3000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [meetingCode]);
  async function submit(e) {
    e.preventDefault();
    const value = message.trim();
    if (!value) return;
    setMessage(''); setError('');
    try {
      const response = await fetch(`${API_BASE}/meetings/${encodeURIComponent(meetingCode)}/chat`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: value })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'Message could not be saved.');
      setHistory(items => items.some(m => m.id && m.id === data.message.id) ? items : [...items, data.message]);
    } catch (err) { setMessage(value); setError(err.message || 'Message could not be sent.'); return; }
    // Deliver live to everyone else once the room connection is ready; the saved copy already shows here.
    waitForConnected(room).then(() => send(value)).catch(() => {});
  }
  const live = (chatMessages || []).map(m => ({
    name: m.from?.name || m.from?.identity || 'Participant', message: m.message, timestamp: m.timestamp
  }));
  const allMessages = [...history];
  live.forEach(m => {
    if (!allMessages.some(old => old.message === m.message && (old.name || old.sender_name) === m.name && Math.abs(new Date(old.timestamp).getTime() - Number(m.timestamp || 0)) < 30000)) allMessages.push(m);
  });
  allMessages.sort((a,b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [allMessages.length]);
  return (
    <section className="yoom-chat-panel">
      <h3>Class chat</h3>
      <div className="yoom-chat-messages" ref={listRef}>
        {allMessages.map((m, i) => <div className="yoom-chat-message" key={`${m.id || m.timestamp}-${i}`}>
          <b>{m.name || m.sender_name || 'Participant'}</b>
          <time>{m.timestamp ? new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</time>
          <p>{m.message}</p>
        </div>)}
        {!allMessages.length && <small>No messages yet. Start the conversation.</small>}
      </div>
      <form onSubmit={submit} className="yoom-chat-form">
        <input value={message} onChange={e => setMessage(e.target.value)} placeholder="Write a message…" maxLength={2000} />
        <button type="submit" disabled={!message.trim()}>Send</button>
      </form>
      {error && <small className="yoom-notice">{error}</small>}
    </section>
  );
}

function ParticipantsPanel({ isHost, roomCode }) {
  const participants = useParticipants();
  useMicrophoneStatusRefresh();
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const matchingParticipants = participants.filter(participant => {
    const query = search.trim().toLowerCase();
    return !query || `${participant.name || ''} ${participant.identity || ''}`.toLowerCase().includes(query);
  });
  const visibleParticipants = expanded ? matchingParticipants : matchingParticipants.slice(0, 5);
  async function moderate(identity, action) {
    setBusy(identity + action); setNotice('');
    try {
      const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(roomCode)}/participants/${encodeURIComponent(identity)}/${action}`, { method: 'POST', credentials: 'include' });
      const data = await res.json(); if (!res.ok) throw new Error(data.message || 'Could not apply participant action.');
      setNotice(action === 'remove' ? 'Participant removed.' : action === 'mute' ? 'Participant muted.' : 'Participant unmuted.');
      if (action === 'remove') setSelected(null);
    } catch (e) { setNotice(e.message); } finally { setBusy(''); }
  }
  return (
    <section className="yoom-tool-card yoom-participants-main">
      <h2>People in this class <span>{participants.length}</span></h2>
      <label className="yoom-participant-search">
        <i className="bi bi-search" aria-hidden="true" />
        <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search people" aria-label="Search people in this class" />
      </label>
      {visibleParticipants.map(p => (
        <div className={`yoom-person ${selected?.identity === p.identity ? 'selected' : ''}`} key={p.identity}>
          <button className="yoom-person-profile" onClick={() => setSelected(p)}>
            <div className="yoom-avatar">{(p.name || p.identity || '?').slice(0, 1).toUpperCase()}</div>
            <div className="yoom-person-name"><b>{p.name || p.identity}</b><small>{p.isLocal ? 'You' : 'Participant'}</small></div>
            <MicrophoneStatusIcon participant={p} />
          </button>
          {isHost && !p.isLocal && <div className="yoom-person-actions">
            <button disabled={!!busy} onClick={() => moderate(p.identity, 'mute')}>Mute</button>
            <button disabled={!!busy} onClick={() => moderate(p.identity, 'remove')}>Remove</button>
          </div>}
        </div>
      ))}
      {!visibleParticipants.length && <small className="yoom-participant-empty">{search.trim() ? 'No people match your search.' : 'No participants are in the class.'}</small>}
      {matchingParticipants.length > 5 && <button className="yoom-view-participants" onClick={() => setExpanded(v => !v)}>{expanded ? 'View less' : `View more (${matchingParticipants.length - 5})`}</button>}
      {selected && <div className="yoom-selected-profile">
        <div className="yoom-avatar">{(selected.name || selected.identity || '?').slice(0, 1).toUpperCase()}</div>
        <div><b>{selected.name || selected.identity}</b><small>{selected.identity}{selected.isLocal ? ' · You' : ''}</small></div>
        <button onClick={() => setSelected(null)}>Close</button>
      </div>}
      {notice && <small className="yoom-notice">{notice}</small>}
    </section>
  );
}

function Whiteboard({ roomCode, isHost }) {
  const room = useRoomContext();
  const canvasRef = useRef(null);
  const drawing = useRef(false);
  const points = useRef([]);
  const pendingCanvasImage = useRef(null);
  const strokesRef = useRef([]);
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const currentStrokeGroupRef = useRef(null);
  const [color, setColor] = useState('#172033');
  const [lineWidth, setLineWidth] = useState(3);
  const [pages, setPages] = useState(1);
  const [notice, setNotice] = useState('');
  const [hasInk, setHasInk] = useState(false);
  const [boardReady, setBoardReady] = useState(false);
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  const [isDrawing, setIsDrawing] = useState(false);

  useEffect(() => {
    if (!pendingCanvasImage.current || !canvasRef.current) return;
    const img = new Image();
    img.onload = () => {
      const ctx = canvasRef.current?.getContext('2d');
      if (ctx) ctx.drawImage(img, 0, 0);
      pendingCanvasImage.current = null;
    };
    img.src = pendingCanvasImage.current;
  }, [pages]);

  const sendQueue = useRef(Promise.resolve());
  const pen = useRef({ color: '#172033', width: 3 });
  const sentUpTo = useRef(0);
  const flushTimer = useRef(null);
  const TOPIC = 'yoom-whiteboard';

  // Messages are sent one after another so the students see strokes in the same order they were written.
  function queueSend(message, options = {}) {
    sendQueue.current = sendQueue.current
      .then(() => sendData(room, message, { topic: TOPIC, ...options }))
      .catch(() => {});
    return sendQueue.current;
  }

  // Stroke points are stored in canvas pixels (1000 wide), so they stay correct when pages are added.
  function drawStroke(stroke) {
    const canvas = canvasRef.current;
    if (!canvas || !stroke?.points?.length) return;
    const ctx = canvas.getContext('2d');
    const pts = stroke.points;
    ctx.strokeStyle = stroke.color || '#172033';
    ctx.fillStyle = stroke.color || '#172033';
    ctx.lineWidth = stroke.width || 3;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (pts.length === 1) {
      ctx.beginPath(); ctx.arc(pts[0].x, pts[0].y, (stroke.width || 3) / 2, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
    }
    setHasInk(true);
  }

  function updateHistory() {
    setHistory({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
  }

  function redrawBoard(strokes) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    strokes.forEach(drawStroke);
    setHasInk(strokes.length > 0);
  }

  async function broadcastCurrentStrokes() {
    await queueSend({ type: 'whiteboard-clear' });
    let batch = [], size = 0;
    for (const stroke of strokesRef.current) {
      const length = JSON.stringify(stroke).length;
      if (batch.length && size + length > 8000) {
        await queueSend({ type: 'whiteboard-strokes', strokes: batch });
        batch = []; size = 0;
      }
      batch.push(stroke); size += length;
    }
    if (batch.length) await queueSend({ type: 'whiteboard-strokes', strokes: batch });
  }

  useEffect(() => {
    const beforeEnd = async (event) => { try { await savePdf(); } finally { event.detail?.resolve?.(true); } };
    window.addEventListener('yoom:save-whiteboard-before-end', beforeEnd);
    return () => window.removeEventListener('yoom:save-whiteboard-before-end', beforeEnd);
  });

  // Teacher -> one student: current page count, then every stroke written so far (in size-limited batches).
  async function sendBoardTo(identity) {
    const options = identity ? { destinationIdentities: [identity] } : {};
    await sendData(room, { type: 'whiteboard-state', pages }, { topic: TOPIC, ...options });
    let batch = [], size = 0;
    for (const stroke of strokesRef.current) {
      const len = JSON.stringify(stroke).length;
      if (batch.length && size + len > 8000) {
        await sendData(room, { type: 'whiteboard-strokes', strokes: batch }, { topic: TOPIC, ...options });
        batch = []; size = 0;
      }
      batch.push(stroke); size += len;
    }
    if (batch.length) await sendData(room, { type: 'whiteboard-strokes', strokes: batch }, { topic: TOPIC, ...options });
  }

  useEffect(() => {
    const onData = (payload, participant) => {
      try {
        const msg = JSON.parse(new TextDecoder().decode(payload));
        if (msg.type === 'whiteboard-stroke') drawStroke(msg.stroke);
        if (msg.type === 'whiteboard-strokes') (msg.strokes || []).forEach(drawStroke);
        if (msg.type === 'whiteboard-state-request' && isHost) sendBoardTo(participant?.identity).catch(() => {});
        if (msg.type === 'whiteboard-state' && !isHost) {
          const nextPages = Math.max(1, msg.pages || 1);
          if (canvasRef.current && canvasRef.current.height !== 620 * nextPages) canvasRef.current.height = 620 * nextPages;
          setPages(nextPages);
        }
        if (msg.type === 'whiteboard-clear') {
          const c = canvasRef.current; c?.getContext('2d').clearRect(0, 0, c.width, c.height); setHasInk(false);
        }
        if (msg.type === 'whiteboard-add-page') {
          try { pendingCanvasImage.current = canvasRef.current?.toDataURL('image/png'); } catch {}
          setPages(n => Math.max(n, msg.pages || n + 1));
        }
      } catch {}
    };
    room.on(RoomEvent.DataReceived, onData);
    setBoardReady(true);
    return () => room.off(RoomEvent.DataReceived, onData);
  }, [room, isHost, pages]);

  // A student asks the teacher for the current board as soon as the connection is ready.
  useEffect(() => {
    if (isHost) return;
    let cancelled = false;
    const ask = () => { if (!cancelled) sendData(room, { type: 'whiteboard-state-request' }, { topic: TOPIC }).catch(() => {}); };
    ask();
    // The teacher may join after the student, so ask again whenever someone new connects.
    room.on(RoomEvent.ParticipantConnected, ask);
    return () => { cancelled = true; room.off(RoomEvent.ParticipantConnected, ask); };
  }, [room, isHost]);

  function canvasPoint(e) {
    const canvas = e.currentTarget;
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - r.left) * (canvas.width / r.width) * 10) / 10,
      y: Math.round((e.clientY - r.top) * (canvas.height / r.height) * 10) / 10
    };
  }

  // Sends the points drawn since the last send, so students see the writing live while the teacher writes.
  function flushStroke() {
    window.clearTimeout(flushTimer.current); flushTimer.current = null;
    const pts = points.current;
    if (pts.length <= sentUpTo.current) return;
    const from = Math.max(0, sentUpTo.current - 1);
    sentUpTo.current = pts.length;
    const all = pts.slice(from);
    for (let i = 0; i < all.length; i += 150) {
      const chunk = all.slice(Math.max(0, i - (i ? 1 : 0)), i + 150);
      const stroke = { points: chunk, color: pen.current.color, width: pen.current.width };
      strokesRef.current.push(stroke);
      currentStrokeGroupRef.current?.push(stroke);
      queueSend({ type: 'whiteboard-stroke', stroke });
    }
  }

  function pointerDown(e) {
    if (!isHost) return;
    drawing.current = true; points.current = []; sentUpTo.current = 0;
    setIsDrawing(true);
    redoStackRef.current = [];
    currentStrokeGroupRef.current = [];
    updateHistory();
    pen.current = { color, width: lineWidth };
    const pt = canvasPoint(e);
    points.current.push(pt);
    drawStroke({ points: [pt], color, width: lineWidth });
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function pointerMove(e) {
    if (!drawing.current || !isHost) return;
    const pt = canvasPoint(e);
    const prev = points.current[points.current.length - 1];
    if (prev && prev.x === pt.x && prev.y === pt.y) return;
    points.current.push(pt);
    drawStroke({ points: [prev, pt], color: pen.current.color, width: pen.current.width });
    if (!flushTimer.current) flushTimer.current = window.setTimeout(flushStroke, 60);
  }
  async function pointerUp() {
    if (!drawing.current) return;
    drawing.current = false;
    flushStroke();
    setIsDrawing(false);
    const strokes = currentStrokeGroupRef.current || [];
    if (strokes.length) undoStackRef.current.push({ type: 'stroke', strokes });
    currentStrokeGroupRef.current = null;
    updateHistory();
  }
  async function addPage() {
    if (!isHost) return;
    const c = canvasRef.current;
    try { pendingCanvasImage.current = c.toDataURL('image/png'); } catch {}
    const next = pages + 1; setPages(next);
    queueSend({ type: 'whiteboard-add-page', pages: next });
  }
  async function clearBoard() {
    if (!isHost) return;
    if (!strokesRef.current.length) return;
    undoStackRef.current.push({ type: 'clear', strokes: strokesRef.current.slice() });
    redoStackRef.current = [];
    strokesRef.current = [];
    redrawBoard(strokesRef.current);
    updateHistory();
    queueSend({ type: 'whiteboard-clear' });
  }

  async function undoBoard() {
    if (!isHost || drawing.current || !undoStackRef.current.length) return;
    const action = undoStackRef.current.pop();
    redoStackRef.current.push(action);
    if (action.type === 'stroke') {
      strokesRef.current.splice(-action.strokes.length, action.strokes.length);
    } else {
      strokesRef.current = action.strokes.slice();
    }
    redrawBoard(strokesRef.current);
    updateHistory();
    await broadcastCurrentStrokes();
  }

  async function redoBoard() {
    if (!isHost || drawing.current || !redoStackRef.current.length) return;
    const action = redoStackRef.current.pop();
    undoStackRef.current.push(action);
    if (action.type === 'stroke') {
      strokesRef.current.push(...action.strokes);
    } else {
      strokesRef.current = [];
    }
    redrawBoard(strokesRef.current);
    updateHistory();
    await broadcastCurrentStrokes();
  }
  async function savePdf() {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    if (!hasInk) { setNotice('There are no notes to export yet.'); return true; }
    try {
      const pageHeight = 620;
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'px', format: [1000, pageHeight], compress: true });
      for (let page = 0; page < pages; page++) {
        if (page > 0) pdf.addPage([1000, pageHeight], 'landscape');
        const pageCanvas = document.createElement('canvas'); pageCanvas.width = 1000; pageCanvas.height = pageHeight;
        pageCanvas.getContext('2d').drawImage(canvas, 0, page * pageHeight, 1000, pageHeight, 0, 0, 1000, pageHeight);
        pdf.addImage(pageCanvas.toDataURL('image/png'), 'PNG', 0, 0, 1000, pageHeight);
      }
      const blob = pdf.output('blob');
      const file = new File([blob], `MeetSpace-${roomCode}-whiteboard.pdf`, { type: 'application/pdf' });
      pdf.save(`MeetSpace-${roomCode}-whiteboard.pdf`);
      const form = new FormData(); form.append('file', file);
      try {
        const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(roomCode)}/whiteboard.pdf`, { method: 'POST', credentials: 'include', body: form, signal: AbortSignal.timeout(10000) });
        const data = await res.json(); if (!res.ok) throw new Error(data.message || 'PDF could not be added to class records.');
        setNotice('PDF downloaded and saved to Previous classes.');
      } catch (uploadError) { setNotice(`PDF downloaded. Online archive unavailable: ${uploadError.message}`); }
      return true;
    } catch (e) { setNotice(`Could not create the PDF: ${e.message}`); return false; }
  }

  return (
    <section className="yoom-tool-card yoom-board-card yoom-board-main">
      <div className="yoom-board-heading">
        <div><h2>Class whiteboard</h2><small>{pages} {pages === 1 ? 'page' : 'pages'} · scroll down to continue your notes</small></div>
        {isHost && <div className="yoom-board-controls">
          <label>Pen <input aria-label="Pen colour" type="color" value={color} onChange={e => setColor(e.target.value)} /></label>
          <label>Size <input aria-label="Pen size" type="range" min="1" max="32" value={lineWidth} onChange={e => setLineWidth(Number(e.target.value))} /></label>
          <button aria-label="Undo whiteboard action" title="Undo" onClick={undoBoard} disabled={!history.undo || isDrawing}><i className="bi bi-arrow-counterclockwise" /></button>
          <button aria-label="Redo whiteboard action" title="Redo" onClick={redoBoard} disabled={!history.redo || isDrawing}><i className="bi bi-arrow-clockwise" /></button>
          <button onClick={() => setColor('#ffffff')}>Eraser</button>
          <button onClick={() => setColor('#172033')}>Pen</button>
        </div>}
      </div>
      <div className="yoom-board-scroll">
        <canvas ref={canvasRef} width="1000" height={620 * pages} className="yoom-board-canvas"
          onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp}
          style={{ cursor: isHost ? 'crosshair' : 'default', touchAction: 'none' }} />
      </div>
      {isHost ? <div className="yoom-board-actions">
        <button onClick={addPage}><i className="bi bi-plus-lg" /> Add space</button>
        <button onClick={clearBoard}>Clear all notes</button>
        <button onClick={savePdf} disabled={!hasInk}>Save / download PDF</button>
      </div> : <small>Only the teacher can write on the whiteboard.</small>}
      {notice && <small className="yoom-notice">{notice}</small>}
    </section>
  );
}
