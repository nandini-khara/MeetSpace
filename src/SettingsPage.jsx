import React, { useRef, useState } from "react";

const API_BASE = import.meta.env.VITE_API_URL || "/api";

export function avatarSrc(user) {
  return user?.id && user?.avatarVersion ? `${API_BASE}/account/avatar/${user.id}?v=${user.avatarVersion}` : null;
}

export function initialsOf(name) {
  return (name || "T").split(" ").filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "T";
}

// Round profile picture with the initials as a fallback. Used in the sidebar, the top bar and Settings.
export function UserAvatar({ user, className = "" }) {
  const src = avatarSrc(user);
  return (
    <div className={`avatar avatar-teacher ${className}`}>
      {src ? <img src={src} alt="" /> : initialsOf(user?.name)}
    </div>
  );
}

async function api(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, { credentials: "include", ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Something went wrong. Please try again.");
  return data;
}

const jsonOptions = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// Crops the picture to a centred square and shrinks it before it is uploaded.
async function squareJpeg(file, size = 320) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("That file could not be read as a picture."));
      image.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = size; canvas.height = size;
    canvas.getContext("2d").drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("Could not prepare the picture.");
    return blob;
  } finally { URL.revokeObjectURL(url); }
}

function Message({ state }) {
  if (!state?.text) return null;
  return <div className={`settings-message ${state.type === "error" ? "is-error" : "is-ok"}`} role={state.type === "error" ? "alert" : "status"}>{state.text}</div>;
}

export default function SettingsPage({ user, onUserChange, onLogout, onAccountDeleted, onToast }) {
  const fileRef = useRef(null);
  const [photoMsg, setPhotoMsg] = useState(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  const [name, setName] = useState(user?.name || "");
  const [nameMsg, setNameMsg] = useState(null);
  const [nameBusy, setNameBusy] = useState(false);

  const [pw, setPw] = useState({ current: "", next: "", confirm: "" });
  const [pwMsg, setPwMsg] = useState(null);
  const [pwBusy, setPwBusy] = useState(false);

  const [reset, setReset] = useState({ step: "idle", code: "", password: "" });
  const [resetMsg, setResetMsg] = useState(null);
  const [resetBusy, setResetBusy] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteMsg, setDeleteMsg] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  async function choosePhoto(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setPhotoMsg(null);
    if (!/^image\//.test(file.type)) { setPhotoMsg({ type: "error", text: "Please choose an image file (JPG, PNG or WebP)." }); return; }
    setPhotoBusy(true);
    try {
      const blob = await squareJpeg(file);
      const form = new FormData();
      form.append("file", blob, "avatar.jpg");
      const data = await api("/account/avatar", { method: "POST", body: form });
      onUserChange(data.user);
      setPhotoMsg({ type: "ok", text: "Profile picture updated." });
    } catch (error) { setPhotoMsg({ type: "error", text: error.message }); }
    finally { setPhotoBusy(false); }
  }

  async function removePhoto() {
    setPhotoMsg(null); setPhotoBusy(true);
    try {
      const data = await api("/account/avatar", { method: "DELETE" });
      onUserChange(data.user);
      setPhotoMsg({ type: "ok", text: "Profile picture removed." });
    } catch (error) { setPhotoMsg({ type: "error", text: error.message }); }
    finally { setPhotoBusy(false); }
  }

  async function saveName(event) {
    event.preventDefault();
    setNameMsg(null);
    const value = name.replace(/\s+/g, " ").trim();
    if (value.length < 2) { setNameMsg({ type: "error", text: "Enter at least 2 characters." }); return; }
    if (value === user.name) { setNameMsg({ type: "ok", text: "That is already your name." }); return; }
    setNameBusy(true);
    try {
      const data = await api("/account/profile", jsonOptions("PATCH", { name: value }));
      onUserChange(data.user);
      setName(data.user.name);
      setNameMsg({ type: "ok", text: "Your name was updated." });
    } catch (error) { setNameMsg({ type: "error", text: error.message }); }
    finally { setNameBusy(false); }
  }

  async function changePassword(event) {
    event.preventDefault();
    setPwMsg(null);
    if (!pw.current) { setPwMsg({ type: "error", text: "Enter your current password." }); return; }
    if (pw.next !== pw.confirm) { setPwMsg({ type: "error", text: "The new passwords do not match." }); return; }
    setPwBusy(true);
    try {
      await api("/account/password", jsonOptions("POST", { currentPassword: pw.current, newPassword: pw.next }));
      setPw({ current: "", next: "", confirm: "" });
      setPwMsg({ type: "ok", text: "Password changed." });
    } catch (error) { setPwMsg({ type: "error", text: error.message }); }
    finally { setPwBusy(false); }
  }

  async function sendResetCode() {
    setResetMsg(null); setResetBusy(true);
    try {
      const data = await api("/auth/forgot-password", jsonOptions("POST", { email: user.email }));
      setReset({ step: "code", code: "", password: "" });
      setResetMsg({ type: "ok", text: data.message });
    } catch (error) { setResetMsg({ type: "error", text: error.message }); }
    finally { setResetBusy(false); }
  }

  async function submitReset(event) {
    event.preventDefault();
    setResetMsg(null);
    if (!/^\d{6}$/.test(reset.code.trim())) { setResetMsg({ type: "error", text: "Enter the 6-digit code from your email." }); return; }
    setResetBusy(true);
    try {
      await api("/auth/reset-password", jsonOptions("POST", { email: user.email, code: reset.code.trim(), password: reset.password }));
      setReset({ step: "idle", code: "", password: "" });
      setResetMsg({ type: "ok", text: "Password reset. Use your new password the next time you log in." });
    } catch (error) { setResetMsg({ type: "error", text: error.message }); }
    finally { setResetBusy(false); }
  }

  async function deleteAccount(event) {
    event.preventDefault();
    setDeleteMsg(null);
    if (!deletePassword) { setDeleteMsg({ type: "error", text: "Enter your password to confirm." }); return; }
    if (!window.confirm("Delete your account permanently? Your classes, chats, recordings and whiteboards will be removed. This cannot be undone.")) return;
    setDeleteBusy(true);
    try {
      await api("/account", jsonOptions("DELETE", { password: deletePassword }));
      onAccountDeleted();
    } catch (error) { setDeleteMsg({ type: "error", text: error.message }); setDeleteBusy(false); }
  }

  const hasPhoto = Boolean(user?.avatarVersion);

  return (
    <div className="list-page settings-page">
      <div className="page-title-row">
        <div>
          <div className="eyebrow">YOUR ACCOUNT</div>
          <h1>Settings</h1>
          <p className="page-subtitle">Manage your profile, password and account.</p>
        </div>
      </div>

      <section className="settings-card">
        <h2>Profile</h2>
        <div className="settings-photo-row">
          <UserAvatar user={user} className="settings-avatar" />
          <div className="settings-photo-actions">
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={choosePhoto} />
            <button type="button" className="btn-primary-custom" disabled={photoBusy} onClick={() => fileRef.current?.click()}>
              <i className="bi bi-camera" /> {photoBusy ? "Working…" : hasPhoto ? "Change picture" : "Upload picture"}
            </button>
            {hasPhoto && <button type="button" className="btn-outline-custom" disabled={photoBusy} onClick={removePhoto}>Remove picture</button>}
            <small>JPG, PNG or WebP. It is cropped to a square.</small>
          </div>
        </div>
        <Message state={photoMsg} />

        <form onSubmit={saveName} className="settings-form">
          <div className="form-field">
            <label htmlFor="settings-name">Your name</label>
            <input id="settings-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </div>
          <div className="form-field">
            <label htmlFor="settings-email">Email</label>
            <input id="settings-email" value={user?.email || ""} disabled readOnly />
            <small>Your email is used to log in and cannot be changed here.</small>
          </div>
          <button type="submit" className="btn-primary-custom" disabled={nameBusy}>{nameBusy ? "Saving…" : "Save name"}</button>
          <Message state={nameMsg} />
        </form>
      </section>

      <section className="settings-card">
        <h2>Password</h2>
        <form onSubmit={changePassword} className="settings-form">
          <div className="form-field">
            <label htmlFor="settings-current">Current password</label>
            <input id="settings-current" type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" />
          </div>
          <div className="form-field">
            <label htmlFor="settings-new">New password</label>
            <input id="settings-new" type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" />
            <small>8–72 characters with uppercase, lowercase, a number and a special character.</small>
          </div>
          <div className="form-field">
            <label htmlFor="settings-confirm">Confirm new password</label>
            <input id="settings-confirm" type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} autoComplete="new-password" />
          </div>
          <button type="submit" className="btn-primary-custom" disabled={pwBusy}>{pwBusy ? "Saving…" : "Change password"}</button>
          <Message state={pwMsg} />
        </form>

        <div className="settings-divider" />
        <h3>Forgot your password?</h3>
        <p className="settings-help">We will email a 6-digit reset code to <b>{user?.email}</b>. You can then choose a new password without the old one.</p>
        {reset.step === "idle" ? (
          <button type="button" className="btn-outline-custom" disabled={resetBusy} onClick={sendResetCode}>{resetBusy ? "Sending…" : "Email me a reset code"}</button>
        ) : (
          <form onSubmit={submitReset} className="settings-form">
            <div className="form-field">
              <label htmlFor="settings-code">6-digit code</label>
              <input id="settings-code" inputMode="numeric" maxLength={6} value={reset.code} onChange={(e) => setReset({ ...reset, code: e.target.value.replace(/\D/g, "") })} autoComplete="one-time-code" />
            </div>
            <div className="form-field">
              <label htmlFor="settings-reset-password">New password</label>
              <input id="settings-reset-password" type="password" value={reset.password} onChange={(e) => setReset({ ...reset, password: e.target.value })} autoComplete="new-password" />
            </div>
            <div className="settings-inline-actions">
              <button type="submit" className="btn-primary-custom" disabled={resetBusy}>{resetBusy ? "Saving…" : "Reset password"}</button>
              <button type="button" className="btn-outline-custom" disabled={resetBusy} onClick={sendResetCode}>Send a new code</button>
              <button type="button" className="btn-outline-custom" onClick={() => { setReset({ step: "idle", code: "", password: "" }); setResetMsg(null); }}>Cancel</button>
            </div>
          </form>
        )}
        <Message state={resetMsg} />
      </section>

      <section className="settings-card">
        <h2>Session</h2>
        <p className="settings-help">Log out of MeetSpace on this device.</p>
        <button type="button" className="btn-outline-custom" onClick={onLogout}><i className="bi bi-box-arrow-right" /> Log out</button>
      </section>

      <section className="settings-card settings-danger">
        <h2>Delete account</h2>
        <p className="settings-help">This permanently removes your account together with your classes, chat history, recordings and whiteboard PDFs.</p>
        {!deleteOpen ? (
          <button type="button" className="settings-danger-button" onClick={() => setDeleteOpen(true)}><i className="bi bi-trash" /> Delete my account</button>
        ) : (
          <form onSubmit={deleteAccount} className="settings-form">
            <div className="form-field">
              <label htmlFor="settings-delete-password">Enter your password to confirm</label>
              <input id="settings-delete-password" type="password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} autoComplete="current-password" />
            </div>
            <div className="settings-inline-actions">
              <button type="submit" className="settings-danger-button" disabled={deleteBusy}>{deleteBusy ? "Deleting…" : "Permanently delete account"}</button>
              <button type="button" className="btn-outline-custom" disabled={deleteBusy} onClick={() => { setDeleteOpen(false); setDeletePassword(""); setDeleteMsg(null); }}>Cancel</button>
            </div>
          </form>
        )}
        <Message state={deleteMsg} />
      </section>
    </div>
  );
}
