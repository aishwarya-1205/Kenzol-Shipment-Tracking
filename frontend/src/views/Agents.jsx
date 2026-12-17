import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { PencilSimple, Plus, Trash, X } from "@phosphor-icons/react";
import { Notice, SearchField, ShipmentTable, Spinner } from "../components.jsx";
import { ALERT_DAYS, apiRequest, matchesQuery } from "../lib.js";

const COLUMNS = ["date", "exitNo", "bl", "consignee", "destination", "eta", "telex"];
const NO_AGENT = "Not recorded";

// Same key the server uses for the Agent Master list, so register spellings line up with it.
const agentKey = (name) => String(name || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const post = (url, body) => apiRequest(url, { method: "POST", body: JSON.stringify(body) });

export function AgentsView({ data, onOpen, onTrack, isAdmin, onChanged }) {
  const [selected, setSelected] = useState(null); // an agent key; "" is the "Not recorded" group
  const [agentQuery, setAgentQuery] = useState("");
  const [query, setQuery] = useState("");
  const [master, setMaster] = useState(null);
  const [dialog, setDialog] = useState(null); // "add" | "edit" | "delete"
  const [notice, setNotice] = useState(null);
  const needle = useDeferredValue(query.trim().toLowerCase());

  const loadMaster = useCallback(() => apiRequest("/api/agents").then((d) => setMaster(d.agents)).catch(() => setMaster([])), []);
  useEffect(() => { loadMaster(); }, [loadMaster]);

  // Register rows grouped by agent; the most frequent spelling is shown unless the Agent Master
  // list has the agent, whose spelling wins. Agents on the list with no rows yet are included too.
  const agents = useMemo(() => {
    const groups = new Map();
    const group = (key) => {
      if (!groups.has(key)) groups.set(key, { key, spellings: {}, shipments: [], master: null });
      return groups.get(key);
    };
    for (const s of data?.shipments || []) {
      const name = s.agent && agentKey(s.agent) ? s.agent : NO_AGENT;
      const g = group(name === NO_AGENT ? "" : agentKey(name));
      g.spellings[name] = (g.spellings[name] || 0) + 1;
      g.shipments.push(s);
    }
    for (const a of master || []) {
      const key = agentKey(a.name);
      if (key) group(key).master = a;
    }
    return [...groups.values()]
      .map((g) => ({
        key: g.key,
        master: g.master,
        name: g.master?.name || Object.entries(g.spellings).sort((a, b) => b[1] - a[1])[0][0],
        shipments: g.shipments.sort((a, b) => b.row - a.row),
        bls: new Set(g.shipments.map((s) => s.blKey).filter(Boolean)).size,
        arriving: g.shipments.filter((s) => s.etaDays !== null && s.etaDays >= 0 && s.etaDays <= ALERT_DAYS).length
      }))
      .sort((a, b) => (a.key === "") - (b.key === "") || b.shipments.length - a.shipments.length || a.name.localeCompare(b.name));
  }, [data, master]);

  const visibleAgents = agents.filter((a) => a.name.toLowerCase().includes(agentQuery.trim().toLowerCase()));
  const agent = agents.find((a) => a.key === selected) || visibleAgents[0];
  const rows = useMemo(() => (agent ? agent.shipments.filter((s) => matchesQuery(s, needle)) : []), [agent, needle]);

  // After a change: refresh the list and the register, then show the agent the change landed on.
  async function done(message, selectKey) {
    setDialog(null);
    await Promise.all([loadMaster(), onChanged?.()]);
    if (selectKey !== undefined) setSelected(selectKey);
    setNotice({ type: "success", title: message });
  }

  const editable = Boolean(agent?.master);
  const notOnList = agent && !editable ? (agent.key ? `${agent.name} is not on the Agent Master list.` : "Pick an agent first.") : undefined;

  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>Shipping agents</h1>
          <p className="muted">{agents.length} agents. Pick one to see every shipment they handle.</p>
        </div>
        {isAdmin && (
          <div className="head-actions">
            <button className="btn btn-primary" onClick={() => setDialog("add")}><Plus size={15} /> Add agent</button>
            <button className="btn" onClick={() => setDialog("edit")} disabled={!editable} title={notOnList || `Rename ${agent?.name} or change whether it can be chosen`}>
              <PencilSimple size={15} /> Edit agent
            </button>
            <button className="btn" onClick={() => setDialog("delete")} disabled={!editable} title={notOnList || `Delete ${agent?.name}`}>
              <Trash size={15} /> Delete agent
            </button>
          </div>
        )}
      </header>

      <Notice notice={notice} onDismiss={() => setNotice(null)} />

      <div className="split">
        <aside className="agent-list">
          <SearchField value={agentQuery} onChange={setAgentQuery} placeholder="Find agent" />
          <ul>
            {visibleAgents.map((a) => (
              <li key={a.key}>
                <button className={agent?.key === a.key ? "on" : ""} onClick={() => setSelected(a.key)} aria-current={agent?.key === a.key ? "true" : undefined}>
                  <span className={`clamp ${a.master && !a.master.active ? "muted" : ""}`}>{a.name}</span>
                  <span className="count">{a.shipments.length}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <div className="agent-detail">
          {agent ? (
            <>
              <div className="agent-head">
                <h2>
                  {agent.name}
                  {agent.master && !agent.master.active && <> <span className="badge">Inactive</span></>}
                </h2>
                <dl className="inline-stats">
                  <div><dt>Register rows</dt><dd>{agent.shipments.length}</dd></div>
                  <div><dt>BLs</dt><dd>{agent.bls}</dd></div>
                  <div><dt>Arriving in {ALERT_DAYS} days</dt><dd>{agent.arriving}</dd></div>
                </dl>
              </div>
              <div className="toolbar">
                <span />
                <SearchField value={query} onChange={setQuery} placeholder={`Search ${agent.name}'s shipments`} />
              </div>
              <ShipmentTable rows={rows} columns={COLUMNS} onOpen={onOpen} onTrack={onTrack} empty={agent.shipments.length ? undefined : "No shipments for this agent yet."} />
            </>
          ) : <p className="empty">{data ? "No agents match." : "Loading…"}</p>}
        </div>
      </div>

      {dialog === "add" && (
        <AgentForm onClose={() => setDialog(null)} onSaved={(name) => done(`Added ${name}.`, agentKey(name))} />
      )}
      {dialog === "edit" && editable && (
        <AgentForm
          agent={agent.master}
          onClose={() => setDialog(null)}
          onSaved={(name, rows) => done(rows ? `Saved ${name}. ${rows} register rows now use the new name.` : `Saved ${name}.`, agentKey(name))}
        />
      )}
      {dialog === "delete" && editable && (
        <DeleteAgent
          agent={agent.master}
          others={(master || []).filter((a) => a.id !== agent.master.id)}
          onClose={() => setDialog(null)}
          onDeleted={(message, into) => done(message, into ? agentKey(into) : null)}
        />
      )}
    </section>
  );
}

function Dialog({ id, title, subtitle, busy, onClose, children, footer, alert = false }) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div className="modal modal-sm" role={alert ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby={id}>
        <header className="modal-head">
          <div>
            <h2 id={id}>{title}</h2>
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          <button className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close"><X size={16} /></button>
        </header>
        {children}
        <footer className="modal-foot modal-foot-end">{footer}</footer>
      </div>
    </div>
  );
}

// Add a new agent, or edit an existing one's name and whether it can be chosen on new entries.
function AgentForm({ agent, onClose, onSaved }) {
  const [name, setName] = useState(agent?.name || "");
  const [active, setActive] = useState(agent ? agent.active : true);
  const [similar, setSimilar] = useState([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const renamed = agent && name.trim().replace(/\s+/g, " ") !== agent.name;
  const changed = !agent || renamed || active !== agent.active;

  async function save(force) {
    setSaving(true);
    setError("");
    try {
      const clean = name.trim().replace(/\s+/g, " ");
      const result = agent
        ? await post("/api/agents/update", { id: agent.id, ...(renamed ? { name: clean } : {}), active, force })
        : await post("/api/agents", { name: clean, force });
      await onSaved(clean, result?.rows || 0);
    } catch (err) {
      if (err.payload?.similar) setSimilar(err.payload.similar);
      else setError(err.message);
      setSaving(false);
    }
  }

  return (
    <Dialog
      id="agent-form-title"
      title={agent ? `Edit ${agent.name}` : "Add shipping agent"}
      subtitle={agent ? "A new name is written to every register row that uses this agent." : "The agent can then be chosen on register entries, orders and scans."}
      busy={saving}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form="agent-form" className="btn btn-primary" disabled={saving || !name.trim() || !changed}>
            {saving && <Spinner />} {agent ? "Save" : "Add agent"}
          </button>
        </>
      }
    >
      <form className="modal-body raise-form" id="agent-form" onSubmit={(event) => { event.preventDefault(); save(false); }}>
        <label className="form-field">
          <span>Agent name</span>
          <input value={name} onChange={(event) => { setName(event.target.value); setSimilar([]); setError(""); }} maxLength={120} autoComplete="off" required autoFocus />
        </label>
        {agent && (
          <label className="check">
            <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />
            <span>Active: can be chosen on new entries</span>
          </label>
        )}
        {similar.length > 0 && (
          <div className="entry-duplicates" role="alert">
            <strong>Similar agents are already on the list</strong>
            <ul>{similar.map((s) => <li key={s}>{s}</li>)}</ul>
            <button type="button" className="btn btn-sm" disabled={saving} onClick={() => save(true)}>
              {agent ? "Save anyway" : "Add as a separate agent"}
            </button>
          </div>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}

// An agent with no register rows is simply removed. One still in use has its rows moved to
// another agent first, so no row is left naming an agent that is not on the list.
function DeleteAgent({ agent, others, onClose, onDeleted }) {
  const [intoId, setIntoId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inUse = agent.shipments > 0;
  const into = others.find((a) => String(a.id) === intoId);

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      if (inUse) {
        const result = await post("/api/agents/merge", { fromId: agent.id, intoId: into.id });
        await onDeleted(`Deleted ${agent.name}. ${result.rows} register rows moved to ${into.name}.`, into.name);
      } else {
        await post("/api/agents/delete", { id: agent.id });
        await onDeleted(`Deleted ${agent.name}.`);
      }
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog
      id="agent-delete-title"
      title={`Delete ${agent.name}?`}
      subtitle={inUse
        ? `${agent.name} is on ${agent.shipments} register row${agent.shipments === 1 ? "" : "s"}. Choose the agent those rows should move to. To keep the rows as they are, edit the agent and make it inactive instead.`
        : `${agent.name} is not on any register row. It leaves the Agent Master list and can no longer be chosen.`}
      busy={busy}
      onClose={onClose}
      alert
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-danger" onClick={confirm} disabled={busy || (inUse && !into)}>
            {busy && <Spinner />} {inUse ? "Move rows and delete" : "Delete"}
          </button>
        </>
      }
    >
      {(inUse || error) && (
        <div className="modal-body raise-form">
          {inUse && (
            <label className="form-field">
              <span>Move rows to</span>
              <select value={intoId} onChange={(event) => setIntoId(event.target.value)} autoFocus>
                <option value="">Choose…</option>
                {others.map((a) => <option key={a.id} value={a.id}>{a.name}{a.active ? "" : " (inactive)"}</option>)}
              </select>
            </label>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}
