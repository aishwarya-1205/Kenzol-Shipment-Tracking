import { useCallback, useEffect, useState } from "react";
import { Notice, SearchField } from "../components.jsx";
import { TEAM_LABELS, apiRequest, timeAgo } from "../lib.js";
import { ShipLoader } from "../Animations.jsx";

const post = (url, body) => apiRequest(url, { method: "POST", body: JSON.stringify(body) });

export const ADMIN_TABS = [
  { id: "users", label: "Users" },
  { id: "agents", label: "Agent Master" },
  { id: "activity", label: "Activity log" },
  { id: "deleted", label: "Deleted rows" }
];

/* ---------- Users ---------- */

const TEAM_IDS = Object.keys(TEAM_LABELS);
const EMPTY_USER = { username: "", displayName: "", role: "user", teams: [], password: "" };

// Admin, or the teams a person belongs to (several allowed). An admin may do every team's steps.
function AccessPicker({ role, teams, onChange, disabled, name }) {
  const admin = role === "admin";
  const toggle = (team) => onChange({ role, teams: teams.includes(team) ? teams.filter((t) => t !== team) : TEAM_IDS.filter((t) => t === team || teams.includes(t)) });
  return (
    <div className="access-picker" role="group" aria-label={`Access for ${name}`}>
      <label className="check"><input type="checkbox" checked={admin} disabled={disabled} onChange={() => onChange({ role: admin ? "user" : "admin", teams })} /><span>Admin</span></label>
      {/* Teams stay editable for an admin, so their teams are ready if they stop being one. */}
      {TEAM_IDS.map((team) => (
        <label key={team} className={`check ${admin ? "is-muted" : ""}`} title={admin ? "As an admin they can do every team's steps anyway" : undefined}>
          <input type="checkbox" checked={teams.includes(team)} disabled={disabled} onChange={() => toggle(team)} />
          <span>{TEAM_LABELS[team]}</span>
        </label>
      ))}
    </div>
  );
}

function UsersTab({ currentUser }) {
  const [users, setUsers] = useState(null);
  const [form, setForm] = useState(EMPTY_USER);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => apiRequest("/api/users").then((d) => setUsers(d.users)).catch((err) => setNotice({ type: "error", text: err.message })), []);
  useEffect(() => { load(); }, [load]);

  async function run(action, success) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      await load();
      setNotice({ type: "success", title: success });
      return true;
    } catch (err) {
      setNotice({ type: "error", title: "That did not save", text: err.message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event) {
    event.preventDefault();
    if (await run(() => post("/api/users", form), `Added ${form.username}. They choose their own password when they first sign in.`)) {
      setForm(EMPTY_USER);
    }
  }

  function rename(user) {
    const next = window.prompt(`Name shown for ${user.username}. They still sign in as ${user.username}.`, user.displayName);
    if (next && next.trim() && next.trim() !== user.displayName) {
      run(() => post("/api/users/update", { id: user.id, displayName: next.trim() }), `${user.username} is now shown as ${next.trim()}.`);
    }
  }

  function resetPassword(user) {
    const password = window.prompt(`Temporary password for ${user.username} (at least 10 characters). They must change it at next sign-in.`);
    if (password) run(() => post("/api/users/update", { id: user.id, password }), `Password reset for ${user.username}.`);
  }

  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }));

  return (
    <>
      <Notice notice={notice} onDismiss={() => setNotice(null)} />
      <form className="card admin-form" onSubmit={add}>
        <h2>Add user</h2>
        <div className="admin-form-row">
          <label className="form-field"><span>Username</span><input value={form.username} onChange={set("username")} autoComplete="off" required /></label>
          <label className="form-field"><span>Full name</span><input value={form.displayName} onChange={set("displayName")} autoComplete="off" /></label>
          <label className="form-field"><span>Temporary password</span><input type="text" value={form.password} onChange={set("password")} autoComplete="off" minLength={10} required /></label>
        </div>
        <div className="admin-form-row">
          <div className="form-field"><span>Access</span>
            <AccessPicker name="the new user" role={form.role} teams={form.teams} disabled={busy} onChange={(access) => setForm((prev) => ({ ...prev, ...access }))} />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy || (form.role !== "admin" && !form.teams.length)}>Add user</button>
        </div>
      </form>

      {!users && <ShipLoader size="sm" label="Loading users…" />}
      {users && (
        <div className="table-wrap">
          <div className="table-scroll">
            <table className="table">
              <thead><tr><th>Username</th><th>Name</th><th>Access</th><th>Status</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <td className="mono">{user.username}{user.id === currentUser.id && <span className="muted"> (you)</span>}</td>
                    <td>{user.displayName}</td>
                    <td>
                      <AccessPicker
                        name={user.username}
                        role={user.role}
                        teams={user.teams}
                        disabled={busy}
                        onChange={(access) => run(() => post("/api/users/update", { id: user.id, ...access }), `Access updated for ${user.username}.`)}
                      />
                      {user.role !== "admin" && !user.teams.length && <small className="text-accent">No team yet: tick at least one.</small>}
                    </td>
                    <td><span className={`badge ${user.active ? "badge-ok" : ""}`}>{user.active ? "Active" : "Disabled"}</span></td>
                    <td className="cell-action">
                      <button className="btn btn-sm" disabled={busy} onClick={() => rename(user)}>Rename</button>
                      <button className="btn btn-sm" disabled={busy} onClick={() => resetPassword(user)}>Reset password</button>
                      <button className="btn btn-sm" disabled={busy} onClick={() => run(() => post("/api/users/update", { id: user.id, active: !user.active }), `${user.username} ${user.active ? "disabled" : "enabled"}.`)}>
                        {user.active ? "Disable" : "Enable"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <p className="hint muted">
        Customs runs the shipment side: the dashboard, tracking, the register, scanned declarations, cheque refunds and arrival reminders. It also uploads each order's export declarations from its EST number (one EST can have several).
        The other teams see Orders, where each enters only its own step, in this order: Sales the EST number; Purchase the PO with the expected PM date, then the date the PM is received;
        Production the expected and actual production dates; Dispatch the expected and actual loading dates and the PL number; Accounts the invoice number, then payment received or pending.
        Each team is notified when an order reaches it, Production also when the PM is expected, and Customs once loading is done. Everyone can see the Order status board.
        A person can be in several teams. Admins can do everything, delete rows, manage users and agents, and see this page.
      </p>
    </>
  );
}

/* ---------- Agent Master ---------- */

function AgentsTab({ onChanged }) {
  const [agents, setAgents] = useState(null);
  const [name, setName] = useState("");
  const [similar, setSimilar] = useState([]);
  const [merge, setMerge] = useState({ fromId: "", intoId: "" });
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");

  const load = useCallback(() => apiRequest("/api/agents").then((d) => setAgents(d.agents)).catch((err) => setNotice({ type: "error", text: err.message })), []);
  useEffect(() => { load(); }, [load]);

  async function run(action, success) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await action();
      await Promise.all([load(), onChanged()]);
      setNotice({ type: "success", title: success(result) });
      return true;
    } catch (err) {
      if (err.payload?.similar) setSimilar(err.payload.similar);
      else setNotice({ type: "error", title: "That did not save", text: err.message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(force) {
    if (await run(() => post("/api/agents", { name, force }), () => `Added ${name}.`)) {
      setName("");
      setSimilar([]);
    }
  }

  function rename(agent) {
    const next = window.prompt(`New name for ${agent.name}. Every register row using it will change too.`, agent.name);
    if (next && next !== agent.name) run(() => post("/api/agents/update", { id: agent.id, name: next, force: true }), (r) => `Renamed, ${r.rows} register rows updated.`);
  }

  async function doMerge() {
    const from = agents.find((a) => a.id === Number(merge.fromId));
    const into = agents.find((a) => a.id === Number(merge.intoId));
    if (!window.confirm(`Merge ${from.name} into ${into.name}? ${from.shipments} register rows move to ${into.name} and ${from.name} leaves the list.`)) return;
    if (await run(() => post("/api/agents/merge", { fromId: from.id, intoId: into.id }), (r) => `Merged, ${r.rows} register rows updated.`)) {
      setMerge({ fromId: "", intoId: "" });
    }
  }

  const needle = query.trim().toLowerCase();
  const shown = (agents || []).filter((a) => a.name.toLowerCase().includes(needle));

  return (
    <>
      <Notice notice={notice} onDismiss={() => setNotice(null)} />
      <div className="admin-split">
        <form className="card admin-form" onSubmit={(event) => { event.preventDefault(); add(false); }}>
          <h2>Add agent</h2>
          <div className="admin-form-row">
            <label className="form-field"><span>Agent name</span><input value={name} onChange={(event) => { setName(event.target.value); setSimilar([]); }} autoComplete="off" required /></label>
            <button type="submit" className="btn btn-primary" disabled={busy || !name.trim()}>Add agent</button>
          </div>
          {similar.length > 0 && (
            <div className="entry-duplicates" role="alert">
              <strong>Similar agents are already on the list</strong>
              <ul>{similar.map((s) => <li key={s}>{s}</li>)}</ul>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => add(true)}>Add as a separate agent</button>
            </div>
          )}
        </form>

        <div className="card admin-form">
          <h2>Merge duplicates</h2>
          <div className="admin-form-row">
            <label className="form-field"><span>Duplicate to remove</span>
              <select value={merge.fromId} onChange={(event) => setMerge((m) => ({ ...m, fromId: event.target.value }))}>
                <option value="">Choose…</option>
                {(agents || []).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.shipments})</option>)}
              </select>
            </label>
            <label className="form-field"><span>Agent to keep</span>
              <select value={merge.intoId} onChange={(event) => setMerge((m) => ({ ...m, intoId: event.target.value }))}>
                <option value="">Choose…</option>
                {(agents || []).filter((a) => String(a.id) !== merge.fromId).map((a) => <option key={a.id} value={a.id}>{a.name} ({a.shipments})</option>)}
              </select>
            </label>
            <button className="btn" disabled={busy || !merge.fromId || !merge.intoId} onClick={doMerge}>Merge</button>
          </div>
        </div>
      </div>

      <div className="toolbar"><span className="muted">{agents ? `${agents.length} agents` : ""}</span><SearchField value={query} onChange={setQuery} placeholder="Find agent" /></div>
      {!agents && <ShipLoader size="sm" label="Loading agents…" />}
      {agents && (
        <div className="table-wrap">
          <div className="table-scroll">
            <table className="table">
              <thead><tr><th>Agent</th><th>Register rows</th><th>Status</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {shown.map((agent) => (
                  <tr key={agent.id}>
                    <td>{agent.name}</td>
                    <td>{agent.shipments}</td>
                    <td><span className={`badge ${agent.active ? "badge-ok" : ""}`}>{agent.active ? "Active" : "Inactive"}</span></td>
                    <td className="cell-action">
                      <button className="btn btn-sm" disabled={busy} onClick={() => rename(agent)}>Rename</button>
                      <button className="btn btn-sm" disabled={busy} onClick={() => run(() => post("/api/agents/update", { id: agent.id, active: !agent.active }), () => `${agent.name} ${agent.active ? "deactivated" : "reactivated"}.`)}>
                        {agent.active ? "Deactivate" : "Reactivate"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!shown.length && <p className="empty">No agents match.</p>}
          </div>
        </div>
      )}
      <p className="hint muted">The list started from the names in the register, so some are the same agent spelled differently. Merge those to clean up the dropdown and the Shipping agents page.</p>
    </>
  );
}

/* ---------- Activity log ---------- */

const ACTION_LABELS = {
  "row.create": "Created",
  "row.update": "Updated",
  "row.delete": "Deleted",
  "row.restore": "Restored",
  "auth.login": "Signed in",
  "user.create": "User added",
  "user.update": "User changed",
  "user.password": "Password changed",
  "agent.create": "Agent added",
  "agent.update": "Agent changed",
  "agent.merge": "Agents merged",
  "agent.delete": "Agent deleted",
  "order.create": "Order raised",
  "order.update": "Order step",
  "order.dispatch": "Dispatch added",
  "order.hold": "Order on hold",
  "order.release": "Order off hold",
  "order.cancel": "Order cancelled",
  "order.reopen": "Order reopened",
  "order.est": "EST changed",
  "order.po": "PO"
};
const AUDIT_PAGE = 100;
const show = (value) => (value === null || value === undefined || value === "" ? "blank" : String(value));

function ActivityTab() {
  const [entries, setEntries] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");

  const fetchPage = useCallback(async (offset) => {
    const params = new URLSearchParams({ q: query, limit: String(AUDIT_PAGE), offset: String(offset) });
    const page = await apiRequest(`/api/audit?${params}`);
    setHasMore(page.hasMore);
    setEntries((prev) => (offset ? [...prev, ...page.entries] : page.entries));
  }, [query]);

  useEffect(() => {
    const id = setTimeout(() => fetchPage(0).catch((err) => setError(err.message)), 250);
    return () => clearTimeout(id);
  }, [fetchPage]);

  return (
    <>
      <div className="toolbar"><span className="muted">Who did what, newest first.</span><SearchField value={query} onChange={setQuery} placeholder="Search user, row, BL, value…" /></div>
      {error && <p className="form-error">{error}</p>}
      {!entries && !error && <ShipLoader size="sm" label="Loading activity…" />}
      {entries && (
        <div className="table-wrap">
          <div className="table-scroll">
            <table className="table">
              <thead><tr><th>When</th><th>User</th><th>Action</th><th>Details</th></tr></thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td className="nowrap" title={new Date(entry.at).toLocaleString()}>{timeAgo(entry.at)}</td>
                    <td className="mono">{entry.username}</td>
                    <td className="nowrap">{ACTION_LABELS[entry.action] || entry.action}</td>
                    <td>
                      {entry.summary}
                      {entry.changes && (
                        <details className="audit-changes">
                          <summary>{Object.keys(entry.changes).length} {Object.keys(entry.changes).length === 1 ? "change" : "changes"}</summary>
                          <ul>
                            {Object.entries(entry.changes).map(([column, change]) => (
                              <li key={column}><strong>{column}:</strong> {show(change.from)} → {show(change.to)}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!entries.length && <p className="empty">No activity found.</p>}
          </div>
          {hasMore && <div className="table-foot"><span /><button className="btn btn-sm" onClick={() => fetchPage(entries.length).catch((err) => setError(err.message))}>Show more</button></div>}
        </div>
      )}
    </>
  );
}

/* ---------- Deleted rows ---------- */

function DeletedTab({ onChanged }) {
  const [rows, setRows] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => apiRequest("/api/register/deleted").then((d) => setRows(d.rows)).catch((err) => setNotice({ type: "error", text: err.message })), []);
  useEffect(() => { load(); }, [load]);

  async function restore(row) {
    setBusy(true);
    setNotice(null);
    try {
      await post("/api/register/restore", { row });
      await Promise.all([load(), onChanged()]);
      setNotice({ type: "success", title: `Row ${row} restored to the register` });
    } catch (err) {
      setNotice({ type: "error", title: "The row was not restored", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Notice notice={notice} onDismiss={() => setNotice(null)} />
      {!rows && <ShipLoader size="sm" label="Loading…" />}
      {rows && (
        <div className="table-wrap">
          <div className="table-scroll">
            <table className="table">
              <thead><tr><th className="cell-num">Row</th><th>Entry</th><th>Deleted by</th><th>When</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.row}>
                    <td className="cell-num muted">{r.row}</td>
                    <td>{r.label}</td>
                    <td className="mono">{r.deletedBy}</td>
                    <td className="nowrap">{timeAgo(r.deletedAt)}</td>
                    <td className="cell-action"><button className="btn btn-sm" disabled={busy} onClick={() => restore(r.row)}>Restore</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && <p className="empty">No deleted rows.</p>}
          </div>
        </div>
      )}
    </>
  );
}

export function AdminView({ tab, onTab, currentUser, onChanged }) {
  const active = ADMIN_TABS.some((t) => t.id === tab) ? tab : "users";
  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>Admin</h1>
          <p className="muted">Users, the Agent Master list, activity and deleted rows.</p>
        </div>
      </header>
      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Admin sections">
          {ADMIN_TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={active === t.id} className={active === t.id ? "on" : ""} onClick={() => onTab(t.id)}>{t.label}</button>
          ))}
        </div>
      </div>
      {active === "users" && <UsersTab currentUser={currentUser} />}
      {active === "agents" && <AgentsTab onChanged={onChanged} />}
      {active === "activity" && <ActivityTab />}
      {active === "deleted" && <DeletedTab onChanged={onChanged} />}
    </section>
  );
}
