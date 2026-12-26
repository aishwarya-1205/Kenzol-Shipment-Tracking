import { useEffect, useMemo, useState } from "react";
import { Check, FileArrowUp, Lock, Plus, X } from "@phosphor-icons/react";
import { Notice, SearchField, Spinner } from "../components.jsx";
import { apiRequest, formatDate, inTeam, timeAgo } from "../lib.js";
import { ShipLoader } from "../Animations.jsx";

// How each order column is labelled and entered.
const FIELDS = {
  "EST NUMBER": { label: "EST no." },
  "PM EXPECTED DATE": { label: "PM expected at the plant on", date: true },
  "PM RECEIVED DATE": { label: "PM received on", date: true },
  "PRODUCTION EXPECTED DATE": { label: "Production expected on", date: true },
  "PRODUCTION ACTUAL DATE": { label: "Production done on", date: true },
  "LOADING EXPECTED DATE": { label: "Loading expected on", date: true },
  "LOADING ACTUAL DATE": { label: "Loading done on", date: true },
  "PL NUMBER": { label: "PL no." },
  "INVOICE NUMBER": { label: "Invoice no." },
  "INVOICE PAYMENT": { label: "Payment", choices: ["Received", "Pending"] }
};

// The order status board: one column per date or number the teams enter, from the EST to the payment.
const BOARD = [
  ["PM EXPECTED DATE", "PM expected"],
  ["PM RECEIVED DATE", "PM received"],
  ["PRODUCTION EXPECTED DATE", "Production expected"],
  ["PRODUCTION ACTUAL DATE", "Production done"],
  ["LOADING EXPECTED DATE", "Loading expected"],
  ["LOADING ACTUAL DATE", "Loading done"],
  ["PL NUMBER", "PL no."],
  ["INVOICE NUMBER", "Invoice no."],
  ["INVOICE PAYMENT", "Payment"]
];

const TABS = [
  { id: "mine", label: "Waiting for me" },
  { id: "open", label: "In progress" },
  { id: "done", label: "Completed" },
  { id: "all", label: "All" },
  { id: "board", label: "Order status" }
];

// Today on this computer, as YYYY-MM-DD: offered as the date when Purchase marks the PM received.
const todayIso = () => new Date().toLocaleDateString("sv-SE");

const post = (url, body) => apiRequest(url, { method: "POST", body: JSON.stringify(body) });
const asInput = (column, value) => {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return FIELDS[column]?.date ? (/^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "") : text;
};
const show = (column, value) => (value === null || value === undefined || value === "" ? "" : FIELDS[column]?.date ? formatDate(value) : String(value));

// The orders waiting for this person: those whose next step belongs to one of their teams, and for
// Customs those loaded with no export declaration filed yet.
export const waitingForMe = (data) => (data?.orders || []).filter((o) =>
  (o.waitingFor && data.myTeams.includes(o.waitingFor)) ||
  (data.myTeams.includes("customs") && o.values["LOADING ACTUAL DATE"] && !o.exports.length));

// openOrderRow is the order open from the link (#orders/<row>); onOpenOrder(row | null) opens or closes one.
// onOpenRow is null for those who cannot open the register (everyone but Customs and admins);
// onUploadExport(est), for Customs, opens the scan page with the order's EST filled in.
export function OrdersView({ data, error, user, onReload, onOpenRow, openOrderRow, onOpenOrder, onUploadExport }) {
  const mine = useMemo(() => waitingForMe(data), [data]);
  const [tab, setTab] = useState(() => (user.role === "admin" ? "open" : "mine"));
  const [query, setQuery] = useState("");
  const openRow = openOrderRow;
  const setOpenRow = onOpenOrder;
  const [raising, setRaising] = useState(false);
  const [notice, setNotice] = useState(null);

  const teamLabel = (id) => data?.teams.find((t) => t.id === id)?.label ?? id;
  const stepOf = (id) => data?.steps.find((s) => s.id === id);
  const counts = useMemo(() => ({
    mine: mine.length,
    open: (data?.orders || []).filter((o) => o.nextStep).length,
    done: (data?.orders || []).filter((o) => !o.nextStep).length,
    all: data?.orders.length || 0,
    board: data?.orders.length || 0
  }), [data, mine]);

  const needle = query.trim().toUpperCase();
  const shown = (tab === "mine" ? mine : (data?.orders || []).filter((o) => tab === "all" || tab === "board" || (tab === "open" ? o.nextStep : !o.nextStep)))
    .filter((o) => !needle || [o.values["EST NUMBER"], o.values["PL NUMBER"], o.values["INVOICE NUMBER"], o.consignee, o.agent, ...o.exports.map((e) => e.exitNo)]
      .some((v) => String(v ?? "").toUpperCase().includes(needle)));
  const order = openRow !== null ? data?.orders.find((o) => o.row === openRow) : null;

  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>Orders</h1>
          <p className="muted">Each order goes from Sales to Purchase, Production, Dispatch and Accounts. When it reaches your team you are notified: open it and enter your part. Customs files the export declarations under the EST.</p>
        </div>
        {inTeam(user, "sales") && (
          <button className="btn btn-primary" onClick={() => setRaising(true)}><Plus size={15} /> Raise EST number</button>
        )}
      </header>

      <Notice notice={notice} onDismiss={() => setNotice(null)} />
      {error && !data && <p className="form-error">Could not load the orders: {error}</p>}

      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Orders">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
              {t.label} <span className="count">{counts[t.id]}</span>
            </button>
          ))}
        </div>
        <SearchField value={query} onChange={setQuery} placeholder="EST, PL, invoice, Exit No…" label="Search orders" />
      </div>

      {!data && !error && <ShipLoader size="sm" label="Loading orders…" />}
      {data && tab === "board" && <StatusBoard orders={shown} data={data} onOpen={setOpenRow} />}
      {data && tab !== "board" && (
        <div className="table-wrap">
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>EST no.</th>
                  <th>Consignee</th>
                  <th>Progress</th>
                  <th>Next step</th>
                  <th>Raised</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {shown.map((o) => {
                  const next = stepOf(o.nextStep);
                  const forMe = next && data.myTeams.includes(next.team);
                  return (
                    <tr key={o.row} className={forMe ? "is-unread" : ""}>
                      <td className="mono">{o.values["EST NUMBER"]}</td>
                      <td className="clamp">{[o.consignee, o.agent].filter(Boolean).join(" · ") || <span className="muted">Not set</span>}</td>
                      <td>
                        <span className="order-progress" aria-label={`${o.done.filter(Boolean).length} of ${o.done.length} steps done`}>
                          {o.done.map((d, i) => <span key={data.steps[i].id} className={d ? "is-done" : ""} title={`${data.steps[i].label}: ${d ? "done" : "not yet"}`} />)}
                        </span>
                      </td>
                      <td>
                        {next
                          ? <span className={`badge ${forMe ? "badge-accent" : "badge-wait"}`}>{next.label} · {teamLabel(next.team)}</span>
                          : <span className="badge badge-ok">Completed</span>}
                      </td>
                      <td className="nowrap muted">{timeAgo(o.raisedAt)} by {o.raisedBy}</td>
                      <td className="cell-action">
                        <button className={`btn btn-sm ${forMe ? "btn-primary" : ""}`} onClick={() => setOpenRow(o.row)}>{forMe ? "Fill in" : "Open"}</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!shown.length && (
              <p className="empty">
                {tab === "mine" ? (data.myTeams.length ? "Nothing is waiting for your team." : "You are not in a team yet. Ask an admin to add you to one.") : "No orders here."}
              </p>
            )}
          </div>
        </div>
      )}

      {order && <OrderPanel order={order} data={data} user={user} onClose={() => setOpenRow(null)} onSaved={onReload} onOpenRow={onOpenRow} onUploadExport={onUploadExport} teamLabel={teamLabel} />}
      {openRow !== null && data && !order && <p className="form-error">That order is no longer in the register.</p>}
      {raising && (
        <RaiseForm
          onClose={() => setRaising(false)}
          onRaised={async (row, est) => {
            setRaising(false);
            setNotice({ type: "success", title: `EST ${est} raised`, text: "Purchase has been notified to raise the PO." });
            await onReload();
            setOpenRow(row);
          }}
        />
      )}
    </section>
  );
}

// Every order on one line, with every date and number the teams have entered, so Sales (and anyone)
// can see where each order stands from the EST number to the payment.
function StatusBoard({ orders, data, onOpen }) {
  const stepOf = (id) => data.steps.find((s) => s.id === id);
  const teamLabel = (id) => data.teams.find((t) => t.id === id)?.label ?? id;
  return (
    <div className="table-wrap">
      <div className="table-scroll">
        <table className="table order-board">
          <thead>
            <tr>
              <th>EST no.</th>
              <th>Consignee</th>
              {BOARD.map(([column, label]) => <th key={column}>{label}</th>)}
              <th>Exports</th>
              <th>Waiting for</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => {
              const next = stepOf(o.nextStep);
              return (
                <tr key={o.row} className="is-clickable" onClick={() => onOpen(o.row)}>
                  <td className="mono"><button className="link-btn" onClick={(event) => { event.stopPropagation(); onOpen(o.row); }}>{o.values["EST NUMBER"]}</button></td>
                  <td className="clamp">{o.consignee || <span className="muted">Not set</span>}</td>
                  {BOARD.map(([column]) => {
                    const value = show(column, o.values[column]);
                    const pending = column === "INVOICE PAYMENT" && value === "Pending";
                    return <td key={column} className={`nowrap ${FIELDS[column]?.date ? "" : "mono"} ${pending ? "text-accent" : ""}`}>{value || <span className="muted">–</span>}</td>;
                  })}
                  <td className="nowrap">{o.exports.length ? o.exports.map((e) => e.exitNo).join(", ") : <span className="muted">None yet</span>}</td>
                  <td className="nowrap">{next ? <span className="badge badge-wait">{next.label} · {teamLabel(next.team)}</span> : <span className="badge badge-ok">Completed</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!orders.length && <p className="empty">No orders here.</p>}
      </div>
    </div>
  );
}

function useEscape(onClose, busy) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, busy]);
}

function OrderPanel({ order, data, user, onClose, onSaved, onOpenRow, onUploadExport, teamLabel }) {
  const [saving, setSaving] = useState("");
  const [error, setError] = useState(null);
  useEscape(onClose, saving);

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <div className="modal modal-lg" role="dialog" aria-modal="true" aria-labelledby="order-title">
        <header className="modal-head">
          <div>
            <h2 id="order-title">EST {order.values["EST NUMBER"]}</h2>
            <p className="muted">
              {[order.consignee, order.agent].filter(Boolean).join(" · ") || "No consignee yet"}
              {onOpenRow && <>{" · "}<button className="link-btn" onClick={() => { onClose(); onOpenRow(order.row); }}>Register row {order.row}</button></>}
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>
        <div className="modal-body">
          {error && <p className="form-error" role="alert">{error}</p>}
          <ol className="order-steps">
            {data.steps.map((step, i) => {
              const unlocked = order.done.slice(0, i).every(Boolean);
              const mayEdit = unlocked && inTeam(user, step.team);
              return (
                <OrderStep
                  key={step.id}
                  step={step}
                  order={order}
                  done={order.done[i]}
                  unlocked={unlocked}
                  mayEdit={mayEdit}
                  teamLabel={teamLabel}
                  saving={saving === step.id}
                  disabled={Boolean(saving)}
                  onSave={async (values, original) => {
                    setSaving(step.id);
                    setError(null);
                    try {
                      await post("/api/orders/update", { row: order.row, values, original });
                      await onSaved();
                    } catch (err) {
                      setError(err.message);
                    } finally {
                      setSaving("");
                    }
                  }}
                />
              );
            })}
          </ol>
          <section className="order-exports">
            <div className="order-exports-head">
              <strong>Export declarations</strong>
              {onUploadExport && (
                <button className="btn btn-sm btn-primary" onClick={() => { onClose(); onUploadExport(order.values["EST NUMBER"]); }}>
                  <FileArrowUp size={15} /> Upload export declaration
                </button>
              )}
            </div>
            {order.exports.length ? (
              <ul className="order-export-list">
                {order.exports.map((e) => (
                  <li key={e.row}>
                    <span className="mono">Exit {e.exitNo}</span>
                    <span className="muted">{[e.date && formatDate(e.date), e.destination, e.bl && `BL ${e.bl}`].filter(Boolean).join(" · ")}</span>
                    {onOpenRow && <button className="link-btn" onClick={() => { onClose(); onOpenRow(e.row); }}>Row {e.row}</button>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">None yet. {onUploadExport ? "Upload the export ED copy; an EST can have several exports." : "Customs uploads them under this EST."}</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function OrderStep({ step, order, done, unlocked, mayEdit, teamLabel, saving, disabled, onSave }) {
  const initial = useMemo(() => Object.fromEntries(step.columns.map((c) => [c, asInput(c, order.values[c])])), [step, order]);
  // The PM received date starts at today, so the usual case is one click; another day can be picked.
  const start = useMemo(() => (step.id === "pm-received" && !initial["PM RECEIVED DATE"] ? { ...initial, "PM RECEIVED DATE": todayIso() } : initial), [step, initial]);
  const [values, setValues] = useState(start);
  useEffect(() => setValues(start), [start]);
  const changed = step.columns.filter((c) => (values[c] ?? "").trim() !== initial[c]);
  const status = done ? "Done"
    : !unlocked ? "Not yet"
    : step.id === "payment" && order.values["INVOICE PAYMENT"] === "Pending" ? (mayEdit ? "Pending: update when received" : "Payment pending")
    : mayEdit ? "Waiting for you" : `Waiting for ${teamLabel(step.team)}`;

  return (
    <li className={`order-step ${done ? "is-done" : ""} ${!unlocked ? "is-locked" : ""} ${unlocked && !done && mayEdit ? "is-mine" : ""}`}>
      <div className="order-step-head">
        <span className="order-step-mark" aria-hidden="true">{done ? <Check size={12} weight="bold" /> : !unlocked ? <Lock size={11} /> : null}</span>
        <strong>{step.label}</strong>
        <span className="muted">{teamLabel(step.team)}</span>
        <span className={`badge ${done ? "badge-ok" : unlocked && mayEdit ? "badge-accent" : "badge-wait"}`}>{status}</span>
      </div>
      {mayEdit ? (
        <form
          className="order-step-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (changed.length) onSave(Object.fromEntries(changed.map((c) => [c, values[c].trim()])), Object.fromEntries(changed.map((c) => [c, order.values[c] ?? null])));
          }}
        >
          {step.id === "pm-received" && !done && order.values["PM EXPECTED DATE"] && (
            <p className="muted order-step-hint">Expected on {show("PM EXPECTED DATE", order.values["PM EXPECTED DATE"])}. Saving tells Production.</p>
          )}
          {step.columns.map((column) => (
            <label key={column} className="form-field">
              <span>{FIELDS[column]?.label ?? column}</span>
              {FIELDS[column]?.choices ? (
                <select value={values[column] ?? ""} onChange={(event) => setValues((prev) => ({ ...prev, [column]: event.target.value }))} disabled={disabled}>
                  <option value="">Choose…</option>
                  {FIELDS[column].choices.map((choice) => <option key={choice} value={choice}>Payment {choice.toLowerCase()}</option>)}
                </select>
              ) : (
                <input
                  type={FIELDS[column]?.date ? "date" : "text"}
                  className={FIELDS[column]?.date ? "" : "mono"}
                  value={values[column] ?? ""}
                  onChange={(event) => setValues((prev) => ({ ...prev, [column]: event.target.value }))}
                  disabled={disabled}
                  autoComplete="off"
                />
              )}
            </label>
          ))}
          <button type="submit" className="btn btn-primary" disabled={disabled || !changed.length}>
            {saving ? <Spinner /> : step.id === "pm-received" && !done ? <Check size={15} /> : null} {step.id === "pm-received" && !done ? "PM received" : done ? "Save changes" : "Save"}
          </button>
        </form>
      ) : (
        <dl className="order-step-values">
          {step.columns.map((column) => (
            <div key={column}>
              <dt>{FIELDS[column]?.label ?? column}</dt>
              <dd>{show(column, order.values[column]) || <span className="muted">Not entered</span>}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

function RaiseForm({ onClose, onRaised }) {
  const [form, setForm] = useState({ est: "", consignee: "", agent: "" });
  const [agents, setAgents] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEscape(onClose, saving);
  useEffect(() => { apiRequest("/api/agents").then((d) => setAgents(d.agents.filter((a) => a.active))).catch(() => {}); }, []);
  const set = (key) => (event) => { setForm((prev) => ({ ...prev, [key]: event.target.value })); setError(""); };

  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const payload = await post("/api/orders/create", form);
      await onRaised(payload.row, form.est.trim());
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <div className="modal modal-sm" role="dialog" aria-modal="true" aria-labelledby="raise-title">
        <header className="modal-head">
          <div>
            <h2 id="raise-title">Raise EST number</h2>
            <p className="muted">Starts a new order. Purchase is notified to raise the PO next.</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>
        <form className="modal-body raise-form" id="raise-form" onSubmit={submit}>
          <label className="form-field"><span>EST no.</span><input className="mono" value={form.est} onChange={set("est")} autoComplete="off" required autoFocus /></label>
          <label className="form-field"><span>Consignee (optional)</span><input value={form.consignee} onChange={set("consignee")} autoComplete="off" /></label>
          <label className="form-field"><span>Agent (optional)</span>
            <select value={form.agent} onChange={set("agent")}>
              <option value="">No agent</option>
              {agents.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}
            </select>
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
        </form>
        <footer className="modal-foot modal-foot-end">
          <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form="raise-form" className="btn btn-primary" disabled={saving || !form.est.trim()}>{saving && <Spinner />} Raise</button>
        </footer>
      </div>
    </div>
  );
}
