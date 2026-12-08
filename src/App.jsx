import React, { useEffect, useMemo, useState } from "react";
import AuthPage from "./AuthPage.jsx";
import LiveMeetingRoom from "./LiveMeetingRoom.jsx";
import SettingsPage, { UserAvatar } from "./SettingsPage.jsx";

const API_BASE = import.meta.env.VITE_API_URL || "/api";

const navItems = [
  { id: "home", label: "Home", icon: "bi-house-door" },
  { id: "upcoming", label: "Upcoming", icon: "bi-calendar2-week" },
  { id: "ongoing", label: "Ongoing meetings", icon: "bi-broadcast" },
  { id: "previous", label: "Previous", icon: "bi-clock-history" },
  { id: "recordings", label: "Recordings", icon: "bi-play-btn" },
];

const initialMeetings = [];

const initialPast = [
  { id: "CL-1984", title: "Mathematics · Quadratic equations", date: "Yesterday", time: "04:00 PM", duration: "52 min", students: 21 },
  { id: "CL-1978", title: "Chemistry · Atomic structure", date: "Monday", time: "11:00 AM", duration: "48 min", students: 16 },
];

const Icon = ({ name, className = "" }) => <i className={`bi ${name} ${className}`} aria-hidden="true" />;

function App() {
  const [page, setPage] = useState("home");
  const [authView, setAuthView] = useState("signup");
  const [authUser, setAuthUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [modal, setModal] = useState("");
  const [meetings, setMeetings] = useState(initialMeetings);
  const [createdMeeting, setCreatedMeeting] = useState(null);
  const [pastMeetings, setPastMeetings] = useState([]);
  const [recordings, setRecordings] = useState([]);
  const [whiteboards, setWhiteboards] = useState([]);
  const [focusLibraryId, setFocusLibraryId] = useState("");
  const [room, setRoom] = useState(null);
  const [rescheduleTarget, setRescheduleTarget] = useState(null);
  const [waiting, setWaiting] = useState(null);
  const [mobileNav, setMobileNav] = useState(false);
  const [toast, setToast] = useState("");

  const today = useMemo(() => new Date(), []);
  const [clock, setClock] = useState(new Date());
  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    fetch(`${API_BASE}/auth/me`, { credentials: "include" })
      .then((r) => r.ok ? r.json() : null)
      .then((data) => { if (data?.user) setAuthUser(data.user); })
      .catch(() => {})
      .finally(() => setAuthChecking(false));
  }, []);

  useEffect(() => {
    if (!authUser) return;
    fetch(`${API_BASE}/meetings`, { credentials: "include" })
      .then((r) => r.ok ? r.json() : null)
      .then((data) => {
        if (!data?.meetings) return;
        setMeetings(data.meetings.map((m) => ({
          id: m.code, code: m.code, title: m.title,
          date: new Date(m.scheduledAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
          time: new Date(m.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
          duration: `${m.durationMinutes} min`, host: "You", students: (m.participants ?? m.expectedStudents),
          color: "blue", status: m.status, joinUrl: m.joinUrl, scheduledAt: m.scheduledAt,
        })));
      }).catch(() => {});
  }, [authUser?.id]);

  useEffect(() => {
    if (!authUser) return;
    fetch(`${API_BASE}/meetings/previous`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(data => {
      if (data?.meetings) setPastMeetings(data.meetings.map(m => ({ ...m, date: m.endedAt ? new Date(m.endedAt).toLocaleDateString("en-IN") : "—", time: m.startedAt ? new Date(m.startedAt).toLocaleTimeString("en-IN", {hour:"2-digit",minute:"2-digit"}) : "—" })));
    }).catch(() => {});
    fetch(`${API_BASE}/recordings`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(data => { if (data?.recordings) setRecordings(data.recordings); }).catch(() => {});
    fetch(`${API_BASE}/whiteboards`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(data => { if (data?.whiteboards) setWhiteboards(data.whiteboards); }).catch(() => {});
  }, [authUser?.id]);

  useEffect(() => {
    if (!authUser) return;
    const match = window.location.pathname.match(/^\/meet\/([^/]+)/);
    if (!match) return;
    fetch(`${API_BASE}/meetings/${encodeURIComponent(match[1])}`)
      .then(async (r) => { const data = await r.json(); if (!r.ok) throw new Error(data.message || "Could not open meeting."); return data; })
      .then(async ({ meeting }) => { await startRoom(meeting.title, meeting.code, true); })
      .catch((error) => setToast(error.message));
  }, [authUser?.id]);

  function handleAuthenticated(user) {
    setAuthUser(user);
    setAuthView("login");
    setPage("home");
  }

  async function logout() {
    try { await fetch(`${API_BASE}/auth/logout`, { method: "POST", credentials: "include" }); } catch {}
    setAuthUser(null);
    setAuthView("login");
    setPage("home");
  }

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  if (authChecking) return <div className="auth-loading"><div className="auth-spinner" /><span>Preparing your learning space…</span></div>;
  if (!authUser) return <AuthPage initialView={authView} onViewChange={setAuthView} onAuthenticated={handleAuthenticated} />;

  const timeText = clock.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
  const dateText = today.toLocaleDateString("en-IN", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const greeting = clock.getHours() < 12 ? "Good morning" : clock.getHours() < 17 ? "Good afternoon" : "Good evening";

  function navigate(next) {
    setPage(next);
    setMobileNav(false);
    if (next === "ongoing") {
      fetch(`${API_BASE}/meetings`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(data => {
        if (data?.meetings) setMeetings(data.meetings.map(m => ({ id:m.code, code:m.code, title:m.title, date:new Date(m.scheduledAt).toLocaleDateString("en-IN"), time:new Date(m.scheduledAt).toLocaleTimeString("en-IN", {hour:"2-digit",minute:"2-digit"}), duration:`${m.durationMinutes} min`, host:"You", students:(m.participants ?? m.expectedStudents), color:"blue", status:m.status, joinUrl:m.joinUrl, scheduledAt:m.scheduledAt })));
      }).catch(() => {});
    }
    if (next === "previous") {
      fetch(`${API_BASE}/meetings/previous`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(data => { if (data?.meetings) setPastMeetings(data.meetings.map(m => ({...m, date:m.endedAt ? new Date(m.endedAt).toLocaleDateString("en-IN") : "—", time:m.startedAt ? new Date(m.startedAt).toLocaleTimeString("en-IN", {hour:"2-digit",minute:"2-digit"}) : "—"}))); }).catch(() => {});
    }
    if (next === "recordings") {
      fetch(`${API_BASE}/recordings`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(d => { if (d?.recordings) setRecordings(d.recordings); }).catch(() => {});
      fetch(`${API_BASE}/whiteboards`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(d => { if (d?.whiteboards) setWhiteboards(d.whiteboards); }).catch(() => {});
    }
  }

  async function startRoom(title = "New class", id, isHost = true) {
    if (!id) { setToast("Create a class first so it has a secure invitation link."); return; }
    setToast("Connecting to the live classroom and starting recording…");
    try {
      const request = async (endpoint) => {
        const response = await fetch(`${API_BASE}/meetings/${encodeURIComponent(id)}/${endpoint}`, { method: "POST", credentials: "include" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || "Could not connect to the classroom.");
        return data;
      };
      let data;
      if (isHost) {
        try { data = await request("start"); }
        catch (error) {
          if (/Only the teacher|not the teacher|who created/i.test(error.message)) data = await request("token");
          else throw error;
        }
      } else data = await request("token");
      // The teacher locked the class: wait here until they admit or reject this person.
      // The address becomes /meet/<code>, so refreshing the page lands in the same waiting-room (or declined) state.
      if (data.waiting) { window.history.replaceState({}, "", `/meet/${data.meeting?.code || id}`); setWaiting({ id: data.meeting?.code || id, title: data.meeting?.title || title, rejected: !!data.rejected }); return; }
      setRoom({ title: data.meeting?.title || title, id: data.meeting?.code || id, started: new Date(), joinUrl: `${window.location.origin}/meet/${id}`, token: data.token, livekitUrl: data.livekitUrl, isHost: !!data.isHost, recording: !!data.recording });
      setPage("room");
      window.history.replaceState({}, "", `/meet/${id}`);
    } catch (error) { setToast(error.message || "Could not connect. Check LiveKit and recording storage configuration."); throw error; }
  }

  async function createMeeting(form) {
    const title = form.title?.trim() || "Untitled class";
    const durationMinutes = Number.parseInt(String(form.duration).match(/\d+/)?.[0] || "45", 10);
    // The API requires a future scheduled_at value even for an immediate start.
    // The room is started immediately after creation, so this timestamp is only a DB placeholder.
    const scheduledAt = form.startNow
      ? new Date(Date.now() + 60 * 1000).toISOString()
      : new Date(`${form.date}T${form.time}`).toISOString();
    try {
      const response = await fetch(`${API_BASE}/meetings`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, scheduledAt, durationMinutes, expectedStudents: Number(form.students || 30) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Could not create meeting.");
      const m = data.meeting;
      const newMeeting = {
        id: m.code, code: m.code, title: m.title,
        date: new Date(m.scheduledAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
        time: new Date(m.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
        duration: `${m.durationMinutes} min`, host: "You", students: m.expectedStudents,
        color: "blue", status: m.status, joinUrl: m.joinUrl, scheduledAt: m.scheduledAt,
      };
      setMeetings((list) => [newMeeting, ...list]);
      setModal("");
      if (form.startNow) startRoom(title, m.code, true).catch(() => {});
      else { setCreatedMeeting(m); navigate("upcoming"); setToast("Meeting saved. Share the invite link with your students."); }
    } catch (error) {
      setToast(error.message || "Could not create meeting. Check that the backend is running.");
    }
  }

  async function deleteMeeting(meeting) {
    if (!meeting?.id) return;
    if (!window.confirm(`Delete the scheduled meeting “${meeting.title}”? This cannot be undone.`)) return;
    try {
      const response = await fetch(`${API_BASE}/meetings/${encodeURIComponent(meeting.id)}`, { method: "DELETE", credentials: "include" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Could not delete this meeting.");
      setMeetings((items) => items.filter((item) => item.id !== meeting.id));
      setToast("Scheduled meeting deleted.");
    } catch (error) {
      setToast(error.message || "Could not delete this meeting.");
    }
  }

  async function rescheduleMeeting(meeting, scheduledAt) {
    const response = await fetch(`${API_BASE}/meetings/${encodeURIComponent(meeting.id)}/reschedule`, {
      method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheduledAt }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || "Could not reschedule this class.");
    const m = data.meeting;
    setMeetings((items) => items.map((item) => item.id === meeting.id ? {
      ...item, scheduledAt: m.scheduledAt,
      date: new Date(m.scheduledAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
      time: new Date(m.scheduledAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
    } : item).sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()));
    setRescheduleTarget(null);
    setToast("Class rescheduled. The invite link stays the same.");
  }

  async function joinMeeting(code) {
    const cleaned = String(code || "").trim();
    if (!cleaned) { setToast("Enter a meeting code or link first."); return; }
    const match = cleaned.match(/\/meet\/([^/?#]+)/i);
    const meetingCode = (match ? match[1] : cleaned).replace(/^YOOM-/i, "").toLowerCase();
    try {
      const response = await fetch(`${API_BASE}/meetings/${encodeURIComponent(meetingCode)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Meeting not found.");
      startRoom(data.meeting.title, data.meeting.code, false).catch(() => {});
    } catch (error) { setToast(error.message || "Could not join meeting."); }
  }

  function leaveRoom() {
    const leftRoom = room;
    setRoom(null);
    setPage("ongoing");
    window.history.replaceState({}, "", "/");
    if (leftRoom?.id) {
      fetch(`${API_BASE}/meetings`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(data => {
        if (data?.meetings) setMeetings(data.meetings.map(m => ({ id:m.code, code:m.code, title:m.title, date:new Date(m.scheduledAt).toLocaleDateString("en-IN"), time:new Date(m.scheduledAt).toLocaleTimeString("en-IN", {hour:"2-digit",minute:"2-digit"}), duration:`${m.durationMinutes} min`, host:"You", students:(m.participants ?? m.expectedStudents), color:"blue", status:m.status, joinUrl:m.joinUrl, scheduledAt:m.scheduledAt })));
      }).catch(() => {});
    }
    setToast("You left the class. You can rejoin it from Ongoing meetings while it remains active.");
  }

  async function endClass() {
    if (!room?.isHost) return;
    try {
      const response = await fetch(`${API_BASE}/meetings/${encodeURIComponent(room.id)}/end`, { method: "POST", credentials: "include" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Could not end class.");
      setMeetings(list => list.filter(m => m.id !== room.id));
      leaveRoom();
      setToast("Class ended. The room has been closed for everyone.");
      window.setTimeout(() => {
        fetch(`${API_BASE}/recordings`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(d => { if (d?.recordings) setRecordings(d.recordings); }).catch(() => {});
        fetch(`${API_BASE}/whiteboards`, { credentials: "include" }).then(r => r.ok ? r.json() : null).then(d => { if (d?.whiteboards) setWhiteboards(d.whiteboards); }).catch(() => {});
      }, 4000);
    } catch (error) { setToast(error.message); }
  }


  if (waiting) {
    return <WaitingScreen waiting={waiting}
      onAdmitted={() => { const w = waiting; setWaiting(null); startRoom(w.title, w.id, false).catch(() => {}); }}
      onCancel={() => { setWaiting(null); window.history.replaceState({}, "", "/"); }} />;
  }

  if (page === "room") {
    return <LiveMeetingRoom room={room} onLeave={leaveRoom} onEnd={endClass} />;
  }

  return (
    <div className="app-shell">
      {mobileNav && <button className="nav-backdrop" onClick={() => setMobileNav(false)} aria-label="Close navigation" />}
      <aside className={`sidebar ${mobileNav ? "sidebar-open" : ""}`}>
        <div className="brand-wrap">
          <div className="brand-mark"><Icon name="bi-camera-video-fill" /></div>
          <span className="brand-name">MeetSpace<span>.</span></span>
          <button className="sidebar-close d-lg-none" onClick={() => setMobileNav(false)} aria-label="Close menu"><Icon name="bi-x-lg" /></button>
        </div>
        <div className="workspace-label">WORKSPACE</div>
        <nav className="side-nav">
          {navItems.map((item) => (
            <button key={item.id} className={`nav-link-custom ${page === item.id ? "active" : ""}`} onClick={() => navigate(item.id)}>
              <Icon name={item.icon} />
              <span>{item.label}</span>
              {item.id === "upcoming" && <span className="nav-count">{meetings.length}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button className={`nav-link-custom ${page === "settings" ? "active" : ""}`} onClick={() => navigate("settings")}><Icon name="bi-gear" /><span>Settings</span></button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button className="icon-button mobile-menu d-lg-none" onClick={() => setMobileNav(true)} aria-label="Open navigation"><Icon name="bi-list" /></button>
          <div className="breadcrumb-line"><span>Workspace</span><Icon name="bi-chevron-right" /><strong>{page === "settings" ? "Settings" : navItems.find((item) => item.id === page)?.label || "Home"}</strong></div>
          <div className="topbar-actions">
            <UserAvatar user={authUser} className="top-avatar" />
          </div>
        </header>

        <div className="page-content">
          {page === "home" && <Dashboard userName={authUser?.name?.split(" ")[0] || "there"} greeting={greeting} timeText={timeText} dateText={dateText} meetings={meetings} onCreate={() => setModal("create")} onSchedule={() => setModal("schedule")} onJoin={() => setModal("join")} onRecordings={() => navigate("recordings")} onStart={(m) => startRoom(m.title, m.id, true).catch(() => {})} onPage={navigate} />}
          {page === "ongoing" && <MeetingList title="Ongoing meetings" subtitle="Live classes you have left or can rejoin." meetings={meetings.filter(m => m.status === "live")} onCreate={() => setModal("create")} onStart={(m) => startRoom(m.title, m.id, false).catch(() => {})} onDelete={() => {}} />}
          {page === "upcoming" && <MeetingList title="Upcoming classes" subtitle="Your upcoming lessons, all in one place." meetings={meetings} onCreate={() => setModal("schedule")} onStart={(m) => startRoom(m.title, m.id, true).catch(() => {})} onDelete={deleteMeeting} onReschedule={setRescheduleTarget} />}
          {page === "previous" && <PreviousPage meetings={pastMeetings} onStart={() => setModal("create")} onPdf={(m) => { setFocusLibraryId(`pdf-${m.whiteboardId || ""}`); navigate("recordings"); }} onRecording={(m) => { setFocusLibraryId(`record-${m.recordingId || ""}`); navigate("recordings"); }} />}
          {page === "recordings" && <RecordingsPage recordings={recordings} whiteboards={whiteboards} onToast={setToast} focusId={focusLibraryId} />}
          {page === "settings" && <SettingsPage user={authUser} onUserChange={setAuthUser} onLogout={logout} onToast={setToast} onAccountDeleted={() => { setAuthUser(null); setAuthView("signup"); setPage("home"); setMeetings([]); setPastMeetings([]); setRecordings([]); setWhiteboards([]); }} />}
        </div>
      </main>

      {modal && <MeetingModal type={modal} onClose={() => setModal("")} onCreate={createMeeting} onJoin={joinMeeting} />}
      {rescheduleTarget && <RescheduleModal meeting={rescheduleTarget} onClose={() => setRescheduleTarget(null)} onSave={rescheduleMeeting} />}
      {createdMeeting && <MeetingCreatedModal meeting={createdMeeting} onClose={() => setCreatedMeeting(null)} onJoin={() => { const m = createdMeeting; setCreatedMeeting(null); startRoom(m.title, m.code, true).catch(() => {}); }} onToast={setToast} />}
      {toast && <div className="toast-message"><Icon name="bi-check-circle-fill" />{toast}</div>}
    </div>
  );
}

function Dashboard({ userName, greeting, timeText, dateText, meetings, onCreate, onSchedule, onJoin, onRecordings, onStart, onPage }) {
  return (
    <div className="dashboard-page">
      <div className="welcome-row">
        <div>
          <div className="eyebrow"><span className="eyebrow-dot" /> YOUR LEARNING SPACE</div>
          <h1>{greeting}, {userName} <span className="wave">✦</span></h1>
          <p className="page-subtitle">Ready to make today a great day of learning?</p>
        </div>
        <div className="welcome-date"><span>{timeText}</span><small>{dateText}</small></div>
      </div>

      <section className="hero-banner">
        <div className="hero-copy">
          <span className="hero-pill"><span className="live-dot" /> YOUR CLASSROOM, CONNECTED</span>
          <h2>Great lessons.<br /><em>Closer together.</em></h2>
          <p>Teach, connect and inspire — wherever your students are.</p>
          <button className="btn btn-light hero-btn" onClick={onCreate}>Start a class <Icon name="bi-arrow-up-right" /></button>
        </div>
        <div className="hero-art" aria-hidden="true">
          <div className="orb orb-one" /><div className="orb orb-two" />
          <div className="art-window">
            <div className="art-window-top"><span /><span /><span /></div>
            <div className="art-video-grid">
              <div className="art-person person-a"><b>NK</b></div>
              <div className="art-person person-b"><b>AR</b></div>
              <div className="art-person person-c"><b>SM</b></div>
              <div className="art-person person-d"><b>+18</b></div>
            </div>
            <div className="art-controls"><i /><i /><i /><i /><i /></div>
          </div>
          <div className="floating-note"><Icon name="bi-mortarboard-fill" /><span>Class is in session</span></div>
        </div>
      </section>

      <div className="section-heading action-heading">
        <div><h2>What would you like to do?</h2><p>Everything you need to get your class started.</p></div>
      </div>
      <section className="action-grid">
        <ActionCard icon="bi-plus-lg" tone="coral" title="New meeting" text="Start an instant class" onClick={onCreate} />
        <ActionCard icon="bi-calendar2-plus" tone="blue" title="Schedule meeting" text="Plan your next lesson" onClick={onSchedule} />
        <ActionCard icon="bi-play-btn" tone="violet" title="View recordings" text="Revisit your lessons" onClick={onRecordings} />
        <ActionCard icon="bi-box-arrow-in-right" tone="amber" title="Join meeting" text="Enter with a class code" onClick={onJoin} />
      </section>

      <section className="dashboard-lower">
        <div className="upcoming-section">
          <div className="section-heading">
            <div><h2>Coming up</h2><p>Your next lessons are waiting.</p></div>
            <button className="text-link" onClick={() => onPage("upcoming")}>View all <Icon name="bi-arrow-right" /></button>
          </div>
          <div className="meeting-stack">
            {meetings.length ? meetings.slice(0, 3).map((meeting) => <MeetingRow key={meeting.id} meeting={meeting} onStart={onStart} />) : <EmptyState icon="bi-calendar2" title="No upcoming classes" text="Schedule a class to get started." />}
          </div>
        </div>
        <aside className="today-card">
          <div className="today-head"><div><h3>Today at a glance</h3><p>Keep your day in flow.</p></div><div className="today-icon"><Icon name="bi-sun" /></div></div>
          <div className="today-stat"><span className="stat-number">{meetings.length}</span><span className="stat-label">classes scheduled</span></div>
          <div className="today-progress"><span style={{ width: `${Math.min(100, meetings.length * 22)}%` }} /></div>
          <div className="today-foot"><span><Icon name="bi-clock" /> Next class</span><strong>{meetings[0]?.time || "No classes"}</strong></div>
          <button className="today-button" onClick={() => onPage("upcoming")}>Open schedule <Icon name="bi-arrow-up-right" /></button>
        </aside>
      </section>
      <footer className="page-footer"><span>© 2026 MeetSpace</span><span>Made for meaningful learning <span className="footer-heart">♥</span></span></footer>
    </div>
  );
}

function ActionCard({ icon, tone, title, text, onClick }) {
  return <button className={`action-card ${tone}`} onClick={onClick}><span className="action-icon"><Icon name={icon} /></span><span className="action-title">{title}</span><span className="action-text">{text}</span><span className="action-arrow"><Icon name="bi-arrow-up-right" /></span></button>;
}

// A scheduled class can be started from its start time up to 10 minutes after it; from 11 minutes after it is shown as missed.
function useNow(interval = 15000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), interval); return () => clearInterval(timer); }, [interval]);
  return now;
}

function scheduleState(meeting, now) {
  if (meeting.status !== "scheduled" || !meeting.scheduledAt) return { kind: "none" };
  const start = new Date(meeting.scheduledAt).getTime();
  if (now < start) return { kind: "upcoming" };
  if (now < start + 11 * 60 * 1000) return { kind: "grace", minutesLeft: Math.max(1, Math.ceil((start + 10 * 60 * 1000 - now) / 60000)) };
  return { kind: "missed" };
}

function MeetingRow({ meeting, onStart, onDelete, onReschedule }) {
  const now = useNow();
  const state = scheduleState(meeting, now);
  const missed = state.kind === "missed";
  return (
    <div className="meeting-row">
      <div className={`meeting-date-icon ${missed ? "red" : meeting.color || "blue"}`}><Icon name="bi-camera-video" /></div>
      <div className="meeting-row-main"><strong>{meeting.title}</strong><span>{meeting.date} <b>·</b> {meeting.time} <b>·</b> {meeting.duration}</span></div>
      {missed && <span className="meeting-status-badge missed" title="The start time passed and the class was not started"><Icon name="bi-exclamation-triangle-fill" /> Missed</span>}
      {state.kind === "grace" && <span className="meeting-status-badge grace" title="Start the class now"><Icon name="bi-hourglass-split" /> Start now · {state.minutesLeft} min left</span>}
      <div className="meeting-students"><Icon name="bi-people" /> {meeting.students} <span>{meeting.status === "live" ? "participants" : "students"}</span></div>
      {!missed && <button className="row-more" onClick={() => onStart(meeting)} title="Open class"><Icon name="bi-arrow-up-right" /></button>}
      {onReschedule && (state.kind === "upcoming" || missed) && <button className="row-more" onClick={() => onReschedule(meeting)} title="Reschedule class" aria-label={`Reschedule ${meeting.title}`}><Icon name="bi-calendar2-event" /></button>}
      {onDelete && meeting.status === "scheduled" && <button className="row-more" onClick={() => onDelete(meeting)} title="Delete scheduled meeting" aria-label={`Delete ${meeting.title}`}><Icon name="bi-trash" /></button>}
    </div>
  );
}

function MeetingList({ title, subtitle, meetings, onCreate, onStart, onDelete, onReschedule }) {
  return (
    <div className="list-page">
      <div className="page-title-row"><div><div className="eyebrow">YOUR SCHEDULE</div><h1>{title}</h1><p className="page-subtitle">{subtitle}</p></div><button className="btn-primary-custom" onClick={onCreate}><Icon name="bi-plus-lg" /> Schedule class</button></div>
      <div className="list-panel">
        <div className="list-panel-head"><div><strong>{title === "Ongoing meetings" ? "Live classrooms" : "All upcoming classes"}</strong><span>{meetings.length} {title === "Ongoing meetings" ? "live" : "scheduled"}</span></div><span className="soft-chip"><Icon name="bi-calendar3" /> Upcoming</span></div>
        {meetings.length ? meetings.map((m) => <MeetingRow key={m.id} meeting={m} onStart={onStart} onDelete={onDelete} onReschedule={onReschedule} />) : <EmptyState icon="bi-calendar2-x" title="Nothing scheduled yet" text={title === "Ongoing meetings" ? "No live meetings are available to rejoin right now." : "Create a class and it will appear here."} />}
      </div>
    </div>
  );
}

function PreviousPage({ meetings, onStart, onPdf, onRecording }) {
  return <div className="list-page"><div className="page-title-row"><div><div className="eyebrow">CLASS HISTORY</div><h1>Previous classes</h1><p className="page-subtitle">Session details from your completed classes.</p></div><button className="btn-primary-custom" onClick={onStart}><Icon name="bi-plus-lg" /> New class</button></div><div className="list-panel"><div className="list-panel-head"><div><strong>Recent sessions</strong><span>{meetings.length} completed</span></div><span className="soft-chip"><Icon name="bi-check2-circle" /> Completed</span></div>{meetings.map((m) => <div className="previous-session" key={m.id}><div className="meeting-row"><div className="meeting-date-icon green"><Icon name="bi-check2" /></div><div className="meeting-row-main"><strong>{m.title}</strong><span>{m.date} · {m.time} · {m.duration || "Duration unavailable"}</span></div><div className="meeting-students"><Icon name="bi-people" /> {m.students ?? "—"} <span>participants</span></div></div><div className="previous-session-details"><span>Started: {m.startedAt ? new Date(m.startedAt).toLocaleString("en-IN") : "—"}</span><span>Ended: {m.endedAt ? new Date(m.endedAt).toLocaleString("en-IN") : "—"}</span><span>Duration: {m.duration || "—"}</span><span>Participants joined: {m.students ?? "—"}</span></div><div className="previous-session-links"><button className="btn-outline-custom" onClick={() => onPdf(m)}><Icon name="bi-file-earmark-pdf" /> View PDF</button><button className="btn-outline-custom" onClick={() => onRecording(m)}><Icon name="bi-play-circle" /> View recording</button></div></div>)}</div></div>;
}

function RecordingsPage({ recordings, whiteboards, onToast, focusId }) {
  useEffect(() => { if (focusId) window.setTimeout(() => document.getElementById(focusId)?.scrollIntoView({ behavior: "smooth", block: "center" }), 120); }, [focusId, recordings, whiteboards]);
  return <div className="list-page"><div className="page-title-row"><div><div className="eyebrow">YOUR CLASS LIBRARY</div><h1>Recordings</h1><p className="page-subtitle">Audio and video recordings from your completed classes.</p></div><button className="btn-outline-custom" onClick={() => onToast("Recordings are stored in the S3-compatible bucket configured on your server.")}><Icon name="bi-cloud-check" /> Storage details</button></div>{recordings.length ? <div className="recording-grid">{recordings.map((r) => <div id={`record-${r.id}`} className={`recording-card ${focusId === `record-${r.id}` ? "library-focus" : ""}`} key={r.id}><div className="recording-thumb purple"><span className="recording-symbol"><Icon name="bi-camera-video-fill" /></span>{r.status === "ready" && <a className="play-round" href={`${API_BASE}/recordings/${r.id}/play`} target="_blank" rel="noreferrer" aria-label="Play recording"><Icon name="bi-play-fill" /></a>}<span className="recording-length">{r.status === "recording" ? "Recording" : r.status === "processing" ? "Processing" : "MP4"}</span></div><div className="recording-info"><strong>Class {r.meeting_code}</strong><span>{new Date(r.created_at).toLocaleString("en-IN")} · {r.status}</span>{r.status === "failed" && <small>Recording upload failed. Check LiveKit Egress storage settings.</small>}</div></div>)}</div> : <EmptyState icon="bi-play-btn" title="No recordings yet" text="When you end a recorded class, its audio and video will appear here." />}{whiteboards?.length > 0 && <><h2 className="mt-4">Whiteboard PDFs</h2><div className="list-panel">{whiteboards.map(w => <div id={`pdf-${w.id}`} className={`meeting-row ${focusId === `pdf-${w.id}` ? "library-focus" : ""}`} key={w.id}><div className="meeting-date-icon green"><Icon name="bi-file-earmark-pdf" /></div><div className="meeting-row-main"><strong>Class {w.meeting_code} · Whiteboard</strong><span>{new Date(w.created_at).toLocaleString("en-IN")}</span></div><a className="btn-outline-custom" href={`${API_BASE}/whiteboards/${w.id}`}>Download PDF</a></div>)}</div></>}</div>;
}

function localDateValue(date = new Date()) {
  const y = date.getFullYear(); const m = String(date.getMonth() + 1).padStart(2, "0"); const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
function localTimeValue(date = new Date()) {
  const h = String(date.getHours()).padStart(2, "0"); const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

function MeetingModal({ type, onClose, onCreate, onJoin }) {
  const isJoin = type === "join";
  const isSchedule = type === "schedule";
  const initialDate = localDateValue();
  const initialTime = localTimeValue(new Date(Date.now() + 10 * 60 * 1000));
  const [title, setTitle] = useState(isJoin ? "" : isSchedule ? "Mathematics class" : "New class");
  const [code, setCode] = useState("");
  const [date, setDate] = useState(initialDate);
  const [time, setTime] = useState(initialTime);
  const [duration, setDuration] = useState("45 min");
  const [students, setStudents] = useState("30");
  const [startNow, setStartNow] = useState(type === "create");
  const [formError, setFormError] = useState("");
  const today = localDateValue();
  const minTime = date === today ? localTimeValue() : undefined;
  const heading = isJoin ? "Join a class" : isSchedule ? "Schedule a class" : "Start a new class";
  const submit = (e) => {
    e.preventDefault(); setFormError("");
    if (isJoin) { onJoin(code); return; }
    if (!title.trim()) { setFormError("Please enter a class title."); return; }
    if (!startNow) {
      if (!date || !time) { setFormError("Choose the class date and start time."); return; }
      const selected = new Date(`${date}T${time}`);
      if (date < today || selected.getTime() <= Date.now()) { setFormError("You cannot schedule a class in the past. Choose a future date and time."); return; }
    }
    onCreate({ title, date, time, duration, students, startNow: !isSchedule && startNow });
  };
  return <div className="modal-backdrop-custom" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="meeting-modal"><div className="modal-head"><div><span className="modal-kicker">MeetSpace CLASSROOM</span><h2>{heading}</h2><p>{isJoin ? "Enter the invitation code or paste the link shared by your teacher." : isSchedule ? "Plan your next lesson in a few simple steps." : "Set up your room and bring your students together."}</p></div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><Icon name="bi-x-lg" /></button></div><form onSubmit={submit}>
    {isJoin ? <div className="form-field"><label>Meeting code or link</label><div className="input-with-icon"><Icon name="bi-link-45deg" /><input autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste meeting code or invite link" required /></div><small>Ask your teacher for the class link or code.</small></div> : <>
      <div className="form-field"><label>Class name</label><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Algebra · Chapter 3" maxLength={150} required /></div>
      <div className="row g-3"><div className="col-6 form-field"><label>Class date</label><input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} required={!startNow} /></div><div className="col-6 form-field"><label>Start time</label><input type="time" value={time} min={minTime} onChange={(e) => setTime(e.target.value)} required={!startNow} /></div></div>
      <div className="row g-3"><div className="col-6 form-field"><label>Duration</label><select value={duration} onChange={(e) => setDuration(e.target.value)}><option>30 min</option><option>45 min</option><option>60 min</option><option>90 min</option><option>120 min</option></select></div><div className="col-6 form-field"><label>Expected students</label><input type="number" min="1" max="1000" value={students} onChange={(e) => setStudents(e.target.value)} required /></div></div>
      {!isSchedule && <label className="check-row"><input type="checkbox" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} /><span><strong>Start the class right away</strong><small>Create the meeting and open the room now.</small></span></label>}
    </>}
    {formError && <div className="form-error" role="alert">{formError}</div>}
    <div className="modal-actions"><button type="button" className="btn-outline-custom" onClick={onClose}>Cancel</button><button type="submit" className="btn-primary-custom">{isJoin ? "Join class" : isSchedule ? "Schedule class" : startNow ? "Create & start" : "Create class"} <Icon name="bi-arrow-right" /></button></div>
  </form></div></div>;
}

// Shown to a student who tried to join a locked class, until the teacher admits or rejects them.
function WaitingScreen({ waiting, onAdmitted, onCancel }) {
  const [status, setStatus] = useState(waiting.rejected ? "rejected" : "pending");
  const base = `${API_BASE}/meetings/${encodeURIComponent(waiting.id)}`;
  // Turns a server answer (PENDING / ADMITTED / REJECTED / OPEN / ENDED / NONE) into what this screen shows.
  const applyStatus = (value) => {
    const s = String(value || "").toUpperCase();
    if (s === "ADMITTED") setStatus("admitted");
    else if (s === "OPEN") setStatus("open");
    else if (s === "REJECTED") setStatus("rejected");
    else if (s === "ENDED") setStatus("ended");
  };
  useEffect(() => {
    if (status !== "pending") return;
    let alive = true;
    // Instant answer from the host (pushed by the server); the 2-second check below is only a fallback.
    let source = null;
    try {
      source = new EventSource(`${base}/events`, { withCredentials: true });
      source.addEventListener("decision", (event) => { if (alive) { try { applyStatus(JSON.parse(event.data).status); } catch {} } });
      source.addEventListener("lock", (event) => { if (alive) { try { if (JSON.parse(event.data).locked === false) setStatus("open"); } catch {} } });
    } catch {}
    const check = async () => {
      try {
        const response = await fetch(`${base}/waiting-status`, { credentials: "include", cache: "no-store" });
        const data = await response.json();
        if (!alive || !response.ok) return;
        if (String(data.status).toUpperCase() === "NONE") fetch(`${base}/token`, { method: "POST", credentials: "include" }).catch(() => {});
        else applyStatus(data.status);
      } catch {}
    };
    check();
    const timer = setInterval(check, 2000);
    return () => { alive = false; clearInterval(timer); if (source) source.close(); };
  }, [waiting.id, status]);
  // Admitted (or the class was unlocked): show the message for a moment, then join the meeting.
  useEffect(() => {
    if (status !== "admitted" && status !== "open") return;
    const timer = setTimeout(onAdmitted, 900);
    return () => clearTimeout(timer);
  }, [status]);
  // After a rejection the student may knock again; that is a brand-new request the host must decide again.
  const askAgain = async () => {
    try {
      const response = await fetch(`${base}/waiting/request-again`, { method: "POST", credentials: "include" });
      const data = await response.json().catch(() => ({}));
      const s = String(data.status || "").toUpperCase();
      if (s === "OPEN" || s === "ADMITTED" || s === "ENDED") applyStatus(s); else setStatus("pending");
    } catch {}
  };
  const cancel = async () => {
    try { await fetch(`${API_BASE}/meetings/${encodeURIComponent(waiting.id)}/waiting/cancel`, { method: "POST", credentials: "include" }); } catch {}
    onCancel();
  };
  return <div className="waiting-screen"><div className="waiting-card">
    {status === "pending" && <><div className="auth-spinner" /><span className="waiting-kicker">WAITING ROOM</span><h2>Waiting for the host to admit you...</h2><p>“{waiting.title}” is locked. The host has been told you want to join.</p><button className="btn-outline-custom" onClick={cancel}>Cancel request</button></>}
    {(status === "admitted" || status === "open") && <><div className="auth-spinner" /><span className="waiting-kicker">{status === "admitted" ? "ADMITTED" : "CLASS UNLOCKED"}</span><h2>{status === "admitted" ? "The host admitted you! Joining classroom..." : "The class was unlocked. Joining classroom..."}</h2></>}
    {status === "rejected" && <><span className="waiting-kicker">REQUEST DECLINED</span><h2>The host has declined your request to join this class.</h2><p>You cannot enter “{waiting.title}” while it is locked. You can ask again, and the host will decide again.</p><button className="btn-outline-custom" onClick={askAgain}>Ask to join again</button><button className="btn-primary-custom" onClick={onCancel}>Back to workspace</button></>}
    {status === "ended" && <><span className="waiting-kicker">CLASS ENDED</span><h2>This class has ended</h2><p>“{waiting.title}” is no longer running.</p><button className="btn-primary-custom" onClick={onCancel}>Back to workspace</button></>}
  </div></div>;
}

function RescheduleModal({ meeting, onClose, onSave }) {
  const current = new Date(meeting.scheduledAt);
  const base = current.getTime() > Date.now() ? current : new Date(Date.now() + 10 * 60 * 1000);
  const [date, setDate] = useState(localDateValue(base));
  const [time, setTime] = useState(localTimeValue(base));
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const today = localDateValue();
  const minTime = date === today ? localTimeValue() : undefined;
  const submit = async (e) => {
    e.preventDefault(); setFormError("");
    if (!date || !time) { setFormError("Choose the new class date and start time."); return; }
    const selected = new Date(`${date}T${time}`);
    if (date < today || selected.getTime() <= Date.now()) { setFormError("Choose a future date and time."); return; }
    setSaving(true);
    try { await onSave(meeting, selected.toISOString()); }
    catch (error) { setFormError(error.message || "Could not reschedule this class."); setSaving(false); }
  };
  return <div className="modal-backdrop-custom" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="meeting-modal"><div className="modal-head"><div><span className="modal-kicker">MeetSpace CLASSROOM</span><h2>Reschedule class</h2><p>Pick a new date and time for “{meeting.title}”. Your invite link stays the same.</p></div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><Icon name="bi-x-lg" /></button></div><form onSubmit={submit}>
    <div className="row g-3"><div className="col-6 form-field"><label>New date</label><input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} required /></div><div className="col-6 form-field"><label>New start time</label><input type="time" value={time} min={minTime} onChange={(e) => setTime(e.target.value)} required /></div></div>
    {formError && <div className="form-error" role="alert">{formError}</div>}
    <div className="modal-actions"><button type="button" className="btn-outline-custom" onClick={onClose}>Cancel</button><button type="submit" className="btn-primary-custom" disabled={saving}>{saving ? "Saving…" : "Reschedule class"} <Icon name="bi-arrow-right" /></button></div>
  </form></div></div>;
}

function MeetingCreatedModal({ meeting, onClose, onJoin, onToast }) {
  const copy = async (value, message) => {
    try { await navigator.clipboard.writeText(value); onToast(message); }
    catch { onToast("Copy wasn't available in this browser. You can select and copy the text."); }
  };
  return <div className="modal-backdrop-custom" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div className="meeting-modal meeting-created-modal"><div className="modal-head"><div><span className="modal-kicker">MEETING CREATED</span><h2>Your class is ready!</h2><p>Share this invite with your students so they can open the meeting.</p></div><button className="icon-button" onClick={onClose} aria-label="Close dialog"><Icon name="bi-x-lg" /></button></div><div className="created-invite"><label>Meeting code</label><div className="created-code"><strong>{meeting.code}</strong><button type="button" className="btn-outline-custom" onClick={() => copy(meeting.code, "Meeting code copied.")}><Icon name="bi-copy" /> Copy</button></div><label>Join link</label><div className="created-link"><span>{meeting.joinUrl}</span><button type="button" className="btn-primary-custom" onClick={() => copy(meeting.joinUrl, "Meeting link copied.")}><Icon name="bi-link-45deg" /> Copy link</button></div></div><div className="modal-actions"><button type="button" className="btn-outline-custom" onClick={onClose}>Done</button><button type="button" className="btn-primary-custom" onClick={onJoin}>Open classroom <Icon name="bi-arrow-right" /></button></div></div></div>;
}

function EmptyState({ icon, title, text }) {
  return <div className="empty-state"><div><Icon name={icon} /></div><strong>{title}</strong><p>{text}</p></div>;
}

export default App;