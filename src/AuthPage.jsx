import React, { useEffect, useState } from "react";

const API = import.meta.env.VITE_API_URL || "/api";
const passwordRules = [
  { label: "At least 8 characters", test: (p) => p.length >= 8 },
  { label: "One uppercase and one lowercase letter", test: (p) => /[A-Z]/.test(p) && /[a-z]/.test(p) },
  { label: "At least one digit", test: (p) => /\d/.test(p) },
  { label: "At least one special character", test: (p) => /[^A-Za-z0-9]/.test(p) },
];

function passwordIsValid(password) { return passwordRules.every((rule) => rule.test(password)); }

export default function AuthPage({ initialView = "signup", onViewChange, onAuthenticated }) {
  const [view, setView] = useState(initialView);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pendingEmail, setPendingEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [resetCode, setResetCode] = useState("");
  const [newPassword, setNewPassword] = useState("");

  useEffect(() => { setView(initialView); }, [initialView]);
  function changeView(next) { setView(next); onViewChange?.(next); setError(""); setNotice(""); }
  async function request(path, body) {
    const response = await fetch(`${API}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      credentials: "include", body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || "Something went wrong. Please try again.");
    return data;
  }

  async function submitSignup(e) {
    e.preventDefault(); setError(""); setNotice("");
    if (!passwordIsValid(password)) { setError("Please meet all password requirements first."); return; }
    setBusy(true);
    try {
      const data = await request("/auth/signup", { name: name.trim(), email: email.trim().toLowerCase(), password });
      setPendingEmail(email.trim().toLowerCase()); setCode(""); changeView("verify");
      setNotice(data.message || "Verification code sent. Check your inbox.");
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function submitVerify(e) {
    e.preventDefault(); setError(""); setNotice(""); setBusy(true);
    try {
      const data = await request("/auth/verify-email", { email: pendingEmail, code: code.trim() });
      setNotice(data.message || "Email verified. Your account is ready.");
      setPassword(""); setTimeout(() => changeView("login"), 700);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function resendCode() {
    setError(""); setNotice(""); setBusy(true);
    try { const data = await request("/auth/resend-code", { email: pendingEmail }); setNotice(data.message || "A new code has been sent."); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function submitLogin(e) {
    e.preventDefault(); setError(""); setNotice(""); setBusy(true);
    try {
      const data = await request("/auth/login", { email: email.trim().toLowerCase(), password });
      onAuthenticated?.(data.user);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function submitForgot(e) {
    e.preventDefault(); setError(""); setNotice(""); setBusy(true);
    try {
      const target = email.trim().toLowerCase();
      const data = await request("/auth/forgot-password", { email: target });
      setResetEmail(target); setResetCode(""); setNewPassword("");
      setNotice(data.message || "If an account exists for that email, a reset code will be sent.");
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function resendResetCode() {
    setError(""); setNotice(""); setBusy(true);
    try { const data = await request("/auth/forgot-password", { email: resetEmail }); setNotice(data.message || "A new code has been sent."); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function submitReset(e) {
    e.preventDefault(); setError(""); setNotice("");
    if (!passwordIsValid(newPassword)) { setError("Please meet all password requirements first."); return; }
    setBusy(true);
    try {
      const data = await request("/auth/reset-password", { email: resetEmail, code: resetCode.trim(), password: newPassword });
      setPassword(""); setNewPassword(""); setResetCode("");
      changeView("login");
      setNotice(data.message || "Password updated. Please log in with your new password.");
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  return <main className="auth-page">
    <div className="auth-glow glow-one" /><div className="auth-glow glow-two" />
    <div className="auth-top-brand"><span className="auth-brand-mark"><i className="bi bi-camera-video-fill" /></span><span>MeetSpace<span className="brand-dot">.</span></span><small>CLASSROOM</small></div>
    <div className="auth-layout">
      <section className="auth-story">
        <div className="auth-story-tag"><span /> A calmer way to connect</div>
        <h1>Make room for<br /><em>great learning.</em></h1>
        <p>One classroom, every curious mind. Bring your lessons, students and ideas together in a space that feels a little more human.</p>
        <div className="auth-story-visual" aria-hidden="true">
          <div className="visual-orbit orbit-1" /><div className="visual-orbit orbit-2" />
          <div className="visual-card visual-card-main"><div className="visual-card-top"><span className="mini-live" /> LIVE CLASS <span className="visual-people"><i className="bi bi-people-fill" /> 24</span></div><div className="visual-board"><div className="board-spark">✳</div><div className="board-line line-a" /><div className="board-line line-b" /><div className="board-line line-c" /><span className="board-note">let's learn<br />something new</span></div><div className="visual-card-foot"><span className="tiny-avatar av-a">A</span><span className="tiny-avatar av-b">S</span><span className="tiny-avatar av-c">R</span><span className="tiny-avatar av-d">M</span><small>your classroom is together</small></div></div>
          <div className="floating-note note-top"><i className="bi bi-stars" /> Learning looks good on you</div><div className="floating-note note-bottom"><i className="bi bi-heart-fill" /> Made for meaningful moments</div>
        </div>
        <div className="auth-story-footer"><span>Designed for teachers & curious minds</span><span>© MeetSpace</span></div>
      </section>

      <section className="auth-form-side">
        <div className="auth-form-card">
          {view === "signup" && <>
            <div className="auth-step-label">YOUR SPACE STARTS HERE</div><h2>Create your account</h2><p className="auth-form-subtitle">A few details and you're on your way.</p>
            <form onSubmit={submitSignup} className="auth-form">
              <label>Full name<div className="auth-input-wrap"><i className="bi bi-person" /><input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Nandini Khara" required minLength={2} /></div></label>
              <label>Email address<div className="auth-input-wrap"><i className="bi bi-envelope" /><input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required /></div></label>
              <label>Create password<div className="auth-input-wrap"><i className="bi bi-lock" /><input type={showPassword ? "text" : "password"} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Create a strong password" required /><button type="button" className="password-toggle" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? "Hide password" : "Show password"}><i className={`bi ${showPassword ? "bi-eye-slash" : "bi-eye"}`} /></button></div></label>
              <div className="password-rules"><div className="rules-heading">PASSWORD CHECKLIST</div>{passwordRules.map((rule) => <div className={rule.test(password) ? "rule-ok" : ""} key={rule.label}><i className={`bi ${rule.test(password) ? "bi-check-circle-fill" : "bi-circle"}`} />{rule.label}</div>)}</div>
              {error && <div className="auth-alert error"><i className="bi bi-exclamation-circle-fill" />{error}</div>}
              <button className="auth-submit" type="submit" disabled={busy}>{busy ? "Sending code…" : "Create account"}<i className="bi bi-arrow-right" /></button>
            </form>
            <div className="auth-switch">Already have an account? <button onClick={() => changeView("login")}>Log in</button></div>
          </>}
          {view === "verify" && <>
            <div className="auth-step-label">ONE QUICK CHECK</div><div className="verify-icon"><i className="bi bi-envelope-check" /></div><h2>Check your inbox</h2><p className="auth-form-subtitle">We sent a 6-digit verification code to<br /><strong>{pendingEmail}</strong></p>
            <form onSubmit={submitVerify} className="auth-form verify-form"><label>Verification code<div className="auth-input-wrap code-input-wrap"><i className="bi bi-shield-lock" /><input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" maxLength={6} required /></div></label>
              {error && <div className="auth-alert error"><i className="bi bi-exclamation-circle-fill" />{error}</div>}{notice && <div className="auth-alert success"><i className="bi bi-check-circle-fill" />{notice}</div>}
              <button className="auth-submit" type="submit" disabled={busy || code.length !== 6}>{busy ? "Verifying…" : "Verify email"}<i className="bi bi-arrow-right" /></button>
            </form><div className="auth-switch">Didn't receive the code? <button type="button" className="auth-resend-button" disabled={busy} onClick={resendCode}>{busy ? "Sending code…" : "Resend code"}</button></div><button className="auth-back-link" onClick={() => changeView("signup")}><i className="bi bi-arrow-left" /> Back to sign up</button>
          </>}
          {view === "login" && <>
            <div className="auth-step-label">WELCOME BACK</div><h2>Good to see you.</h2><p className="auth-form-subtitle">Log in and pick up where your class left off.</p>
            <form onSubmit={submitLogin} className="auth-form login-form">
              <label>Email address<div className="auth-input-wrap"><i className="bi bi-envelope" /><input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required /></div></label>
              <label>Password<div className="auth-input-wrap"><i className="bi bi-lock" /><input type={showPassword ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password" required /><button type="button" className="password-toggle" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? "Hide password" : "Show password"}><i className={`bi ${showPassword ? "bi-eye-slash" : "bi-eye"}`} /></button></div></label>
              <div className="auth-forgot-row"><button type="button" className="auth-forgot-link" onClick={() => changeView("forgot")}>Forgot password?</button></div>
              {error && <div className="auth-alert error"><i className="bi bi-exclamation-circle-fill" />{error}</div>}{notice && <div className="auth-alert success"><i className="bi bi-check-circle-fill" />{notice}</div>}
              <button className="auth-submit" type="submit" disabled={busy}>{busy ? "Logging in…" : "Log in to workspace"}<i className="bi bi-arrow-right" /></button>
            </form><div className="auth-switch">New to MeetSpace? <button onClick={() => changeView("signup")}>Create an account</button></div>
          </>}
          {view === "forgot" && <>
            <div className="auth-step-label">FORGOT YOUR PASSWORD?</div><div className="verify-icon"><i className="bi bi-key" /></div><h2>Reset your password</h2><p className="auth-form-subtitle">Enter your account email and we'll send you a 6-digit reset code.</p>
            <form onSubmit={submitForgot} className="auth-form">
              <label>Email address<div className="auth-input-wrap"><i className="bi bi-envelope" /><input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required /></div></label>
              {error && <div className="auth-alert error"><i className="bi bi-exclamation-circle-fill" />{error}</div>}
              {notice && <div className="auth-alert success"><i className="bi bi-check-circle-fill" />{notice}</div>}
              <button className="auth-submit" type="submit" disabled={busy}>{busy ? "Sending code…" : "Send reset code"}<i className="bi bi-arrow-right" /></button>
            </form>
            {notice && <div className="auth-secondary-actions">
              <button className="auth-back-link" onClick={() => changeView("reset")}>Enter reset code <i className="bi bi-arrow-right" /></button>
              <button className="auth-back-link" onClick={() => changeView("login")}><i className="bi bi-arrow-left" /> Back to log in</button>
            </div>}
            {!notice && <button className="auth-back-link" onClick={() => changeView("login")}><i className="bi bi-arrow-left" /> Back to log in</button>}
          </>}
          {view === "reset" && <>
            <div className="auth-step-label">CHOOSE A NEW PASSWORD</div><div className="verify-icon"><i className="bi bi-envelope-check" /></div><h2>Enter your reset code</h2><p className="auth-form-subtitle">If an account exists for <strong>{resetEmail}</strong>, a reset code will be sent. A password can only be reset for an existing account.</p>
            <form onSubmit={submitReset} className="auth-form verify-form">
              <label>Reset code<div className="auth-input-wrap code-input-wrap"><i className="bi bi-shield-lock" /><input inputMode="numeric" autoComplete="one-time-code" value={resetCode} onChange={(e) => setResetCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" maxLength={6} required /></div></label>
              <label>New password<div className="auth-input-wrap"><i className="bi bi-lock" /><input type={showPassword ? "text" : "password"} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Create a new password" required /><button type="button" className="password-toggle" onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? "Hide password" : "Show password"}><i className={`bi ${showPassword ? "bi-eye-slash" : "bi-eye"}`} /></button></div></label>
              <div className="password-rules"><div className="rules-heading">PASSWORD CHECKLIST</div>{passwordRules.map((rule) => <div className={rule.test(newPassword) ? "rule-ok" : ""} key={rule.label}><i className={`bi ${rule.test(newPassword) ? "bi-check-circle-fill" : "bi-circle"}`} />{rule.label}</div>)}</div>
              {error && <div className="auth-alert error"><i className="bi bi-exclamation-circle-fill" />{error}</div>}{notice && <div className="auth-alert success"><i className="bi bi-check-circle-fill" />{notice}</div>}
              <button className="auth-submit" type="submit" disabled={busy || resetCode.length !== 6}>{busy ? "Updating…" : "Update password"}<i className="bi bi-arrow-right" /></button>
            </form><div className="auth-switch">Didn't receive the code? <button type="button" className="auth-resend-button" disabled={busy} onClick={resendResetCode}>{busy ? "Sending code…" : "Resend code"}</button></div>
            <div className="auth-secondary-actions">
              <button className="auth-back-link" onClick={() => changeView("signup")}>Create account <i className="bi bi-arrow-right" /></button>
              <button className="auth-back-link" onClick={() => changeView("login")}><i className="bi bi-arrow-left" /> Back to log in</button>
            </div>
          </>}
          <div className="auth-security-note"><i className="bi bi-shield-check" /><span>Your account details are protected with secure encryption.</span></div>
        </div>
      </section>
    </div>
  </main>;
}
