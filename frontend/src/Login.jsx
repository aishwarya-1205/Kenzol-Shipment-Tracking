import { useState } from "react";
import { Spinner } from "./components.jsx";
import { apiRequest } from "./lib.js";
import { LoginScene } from "./Animations.jsx";

export function LoginPage({ onSignedIn }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shake, setShake] = useState(0); // bumped on a failed sign-in to replay the shake

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { user } = await apiRequest("/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
      onSignedIn(user);
    } catch (err) {
      setError(err.message);
      setPassword("");
      setShake((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page login-page">
      <LoginScene />
      <form className={`card auth-card login-card ${shake ? "is-shaking" : ""}`} key={shake} onSubmit={submit}>
        <img src="/kenzol-logo-tagline.png" alt="Kenzol, Powering Motion Worldwide" className="auth-logo" />
        <div className="login-title">
          <h1>Sign in</h1>
          <p className="muted">Track every shipment, cheque and document in one place.</p>
        </div>
        <label className="form-field">
          <span>Username</span>
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoFocus required />
        </label>
        <label className="form-field">
          <span>Password</span>
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy && <Spinner />} Sign in</button>
      </form>
    </main>
  );
}

// Shown on first sign-in and after an admin resets a password. Also used from the top bar.
export function PasswordForm({ forced, onDone, onCancel }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (next !== repeat) {
      setError("The new passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { user } = await apiRequest("/api/auth/password", { method: "POST", body: JSON.stringify({ currentPassword: current, newPassword: next }) });
      onDone(user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <h1>{forced ? "Choose a new password" : "Change password"}</h1>
      {forced && <p className="muted">You need your own password before you can continue.</p>}
      <label className="form-field">
        <span>Current password</span>
        <input type="password" value={current} onChange={(event) => setCurrent(event.target.value)} autoComplete="current-password" autoFocus required />
      </label>
      <label className="form-field">
        <span>New password <small className="muted">at least 10 characters</small></span>
        <input type="password" value={next} onChange={(event) => setNext(event.target.value)} autoComplete="new-password" minLength={10} required />
      </label>
      <label className="form-field">
        <span>Repeat new password</span>
        <input type="password" value={repeat} onChange={(event) => setRepeat(event.target.value)} autoComplete="new-password" required />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="auth-actions">
        <button type="button" className="btn" onClick={onCancel}>{forced ? "Sign out" : "Cancel"}</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy && <Spinner />} Save password</button>
      </div>
    </form>
  );
}
