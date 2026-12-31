import { useEffect, useMemo, useState } from "react";
import { ArrowCounterClockwise, Check, FileArrowUp, Lock, Pause, PencilSimple, Play, Plus, X, XCircle } from "@phosphor-icons/react";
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

// A step done later than expected needs the reason for the delay (the server refuses it without).
const DELAYS = {
  "pm-received": { actual: "PM RECEIVED DATE", expected: "PM EXPECTED DATE", reason: "PM DELAY REASON" },
  "production-done": { actual: "PRODUCTION ACTUAL DATE", expected: "PRODUCTION EXPECTED DATE", reason: "PRODUCTION DELAY REASON" }
};
const isLate = (actual, expected) => Boolean(actual && expected && String(actual).slice(0, 10) > String(expected).slice(0, 10));
const daysLate = (actual, expected) => Math.round((Date.parse(String(actual).slice(0, 10)) - Date.parse(String(expected).slice(0, 10))) / 864e5);

function ReasonField({ actual, expected, value, onChange, disabled }) {
  const late = daysLate(actual, expected);
  return (
    <label className="form-field delay-reason">
      <span>Reason for the delay ({late} {late === 1 ? "day" : "days"} late)</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} required maxLength={300} disabled={disabled} autoComplete="off" placeholder="Why was it later than expected?" />
    </label>
  );
}

const TABS = [
  { id: "mine", label: "Waiting for me" },
  { id: "open", label: "In progress" },
  { id: "done", label: "Completed" },
  { id: "cancelled", label: "Cancelled" },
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

// The orders waiting for this person: those with a step (on the order or one of its dispatches)
// that belongs to one of their teams, and for Customs those with a loaded dispatch that has no
// export declaration yet. An order on hold waits for nobody.
export const waitingForMe = (data) => (data?.orders || []).filter((o) => o.waiting.some((w) => data.myTeams.includes(w.team)));

const dispatchFromOf = (data) => data.steps.findIndex((s) => s.id === "loading-planned");
const dispatchName = (order, d) => (order.dispatches.length > 1 ? `Dispatch ${d.n}` : "Dispatch");

// What an order is waiting for, as badges: on hold, completed, or each team it waits for now.
function WaitingBadges({ order, data, max = 3 }) {
  const teamLabel = (id) => data.teams.find((t) => t.id === id)?.label ?? id;
  const stepLabel = (id) => (id === "export-docs" ? "Export declaration" : data.steps.find((s) => s.id === id)?.label ?? id);
  if (order.cancelled) return <span className="badge badge-cancelled" title={order.cancelled.reason || undefined}>Cancelled</span>;
  if (order.held) return <span className="badge badge-hold" title={order.held.reason || undefined}>On hold</span>;
  if (!order.waiting.length) return order.nextStep ? null : <span className="badge badge-ok">Completed</span>;
  const shown = order.waiting.slice(0, max);
  return (
    <span className="order-waiting">
      {shown.map((w) => {
        const forMe = data.myTeams.includes(w.team);
        return (
          <span key={`${w.row}:${w.step}`} className={`badge ${forMe ? "badge-accent" : "badge-wait"}`}>
            {w.n && order.dispatches.length > 1 ? `D${w.n} · ` : ""}{stepLabel(w.step)} · {teamLabel(w.team)}
          </span>
        );
      })}
      {order.waiting.length > max && <span className="muted">+{order.waiting.length - max}</span>}
    </span>
  );
}

// Which list an order is in: cancelled orders only under Cancelled (and All); the board leaves them out.
const inTab = (o, tab) =>
  tab === "all" ? true
  : tab === "cancelled" ? Boolean(o.cancelled)
  : o.cancelled ? false
  : tab === "open" ? Boolean(o.nextStep)
  : tab === "done" ? !o.nextStep
  : true;

// openOrderRow is the order open from the link (#orders/<row>); onOpenOrder(row | null) opens or closes one.
// onOpenRow is null for those who cannot open the register (everyone but Customs and admins);
// onUploadExport(est, dispatch), for Customs, opens the scan page with the order's EST filled in
// and the declaration aimed at that dispatch.
export function OrdersView({ data, error, user, onReload, onOpenRow, openOrderRow, onOpenOrder, onUploadExport }) {
  const mine = useMemo(() => waitingForMe(data), [data]);
  const [tab, setTab] = useState(() => (user.role === "admin" ? "open" : "mine"));
  const [query, setQuery] = useState("");
  const openRow = openOrderRow;
  const setOpenRow = onOpenOrder;
  const [raising, setRaising] = useState(false);
  const [notice, setNotice] = useState(null);

  const teamLabel = (id) => data?.teams.find((t) => t.id === id)?.label ?? id;
  const counts = useMemo(() => ({
    mine: mine.length,
    open: (data?.orders || []).filter((o) => inTab(o, "open")).length,
    done: (data?.orders || []).filter((o) => inTab(o, "done")).length,
    cancelled: (data?.orders || []).filter((o) => inTab(o, "cancelled")).length,
    all: data?.orders.length || 0,
    board: data?.orders.length || 0
  }), [data, mine]);

  const needle = query.trim().toUpperCase();
  const shown = (tab === "mine" ? mine : (data?.orders || []).filter((o) => inTab(o, tab)))
    .filter((o) => !needle || [
      o.values["EST NUMBER"], o.consignee, o.agent, ...o.exports.map((e) => e.exitNo),
      ...o.dispatches.flatMap((d) => [d.values["PL NUMBER"], d.values["INVOICE NUMBER"]])
    ].some((v) => String(v ?? "").toUpperCase().includes(needle)));
  const order = openRow !== null ? data?.orders.find((o) => o.row === openRow) : null;

  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>Orders</h1>
          <p className="muted">Each order goes from Sales to Purchase, Production, Dispatch and Accounts. When it reaches your team you are notified: open it and enter your part. An order can be dispatched several times, each with its own PL number, export declaration and invoice.</p>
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
                  <th>Waiting for</th>
                  <th>Raised</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {shown.map((o) => {
                  const forMe = o.waiting.some((w) => data.myTeams.includes(w.team));
                  const from = dispatchFromOf(data);
                  return (
                    <tr key={o.row} className={forMe ? "is-unread" : ""}>
                      <td className="mono">{o.values["EST NUMBER"]}{o.dispatches.length > 1 && <span className="muted"> · {o.dispatches.length} dispatches</span>}</td>
                      <td className="clamp">{[o.consignee, o.agent].filter(Boolean).join(" · ") || <span className="muted">Not set</span>}</td>
                      <td>
                        <span className="order-progress">
                          {o.done.slice(0, from).map((d, i) => <span key={data.steps[i].id} className={d ? "is-done" : ""} title={`${data.steps[i].label}: ${d ? "done" : "not yet"}`} />)}
                          {o.dispatches.map((d) => (
                            <span key={d.row} className="order-progress-group">
                              {d.done.map((x, j) => <span key={j} className={x ? "is-done" : ""} title={`${dispatchName(o, d)}, ${data.steps[from + j].label}: ${x ? "done" : "not yet"}`} />)}
                            </span>
                          ))}
                        </span>
                      </td>
                      <td><WaitingBadges order={o} data={data} max={2} /></td>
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

// Every dispatch of every order on one line, with every date and number the teams have entered, so
// Sales (and anyone) can see where each order stands from the EST number to the payment.
function StatusBoard({ orders, data, onOpen }) {
  const lines = orders.flatMap((o) => {
    const own = new Set(o.dispatches.map((d) => d.row));
    const extra = o.exports.filter((e) => !own.has(e.row)).map((e) => e.exitNo);
    return o.dispatches.map((d, k) => ({ o, d, exits: [d.exitNo, ...(k === 0 ? extra : [])].filter(Boolean) }));
  });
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
            {lines.map(({ o, d, exits }) => {
              const several = o.dispatches.length > 1;
              const mine = { ...o, waiting: o.waiting.filter((w) => w.row === d.row || (d.n === 1 && !w.n)) };
              return (
                <tr key={d.row} className={`is-clickable ${d.n > 1 ? "is-continued" : ""}`} onClick={() => onOpen(o.row)}>
                  <td className="mono">
                    <button className="link-btn" onClick={(event) => { event.stopPropagation(); onOpen(o.row); }}>{o.values["EST NUMBER"]}</button>
                    {several && <span className="muted"> · D{d.n}</span>}
                  </td>
                  <td className="clamp">{o.consignee || <span className="muted">Not set</span>}</td>
                  {BOARD.map(([column]) => {
                    const poKey = column === "PM EXPECTED DATE" ? "expected" : column === "PM RECEIVED DATE" ? "received" : null;
                    const value = poKey && o.pos.length > 1
                      ? o.pos.map((p) => (p[poKey] ? formatDate(p[poKey]) : "–")).join(", ")
                      : show(column, column in d.values ? d.values[column] : o.values[column]);
                    const pending = column === "INVOICE PAYMENT" && value === "Pending";
                    const reasons = column === "PM RECEIVED DATE" ? o.pos.filter((p) => p.delayReason).map((p) => (o.pos.length > 1 ? `PO ${p.n}: ${p.delayReason}` : p.delayReason))
                      : column === "PRODUCTION ACTUAL DATE" && o.values["PRODUCTION DELAY REASON"] ? [o.values["PRODUCTION DELAY REASON"]] : [];
                    return (
                      <td key={column} className={`nowrap ${FIELDS[column]?.date ? "" : "mono"} ${pending || reasons.length ? "text-accent" : ""}`} title={reasons.length ? `Delayed: ${reasons.join("; ")}` : undefined}>
                        {value || <span className="muted">–</span>}{reasons.length > 0 && " · late"}
                      </td>
                    );
                  })}
                  <td className="nowrap">{exits.length ? exits.join(", ") : <span className="muted">None yet</span>}</td>
                  <td className="nowrap">
                    {o.cancelled ? <span className="badge badge-cancelled">Cancelled</span>
                      : o.held ? <span className="badge badge-hold">On hold</span>
                      : mine.waiting.length ? <WaitingBadges order={mine} data={data} />
                      : <span className="badge badge-ok">{d.nextStep === null && !o.done.slice(0, dispatchFromOf(data)).includes(false) ? "Completed" : "–"}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!lines.length && <p className="empty">No orders here.</p>}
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
  const [adding, setAdding] = useState(false);
  const [loadingDate, setLoadingDate] = useState("");
  useEscape(onClose, saving);

  const from = dispatchFromOf(data);
  const orderSteps = data.steps.slice(0, from);
  const dispatchSteps = data.steps.slice(from);
  const orderDone = order.done.slice(0, from).every(Boolean);
  const cancelled = Boolean(order.cancelled);
  // Nothing can be entered on a cancelled order, as on one on hold.
  const held = Boolean(order.held) || cancelled;
  const isSales = inTeam(user, "sales");
  const mayAdd = inTeam(user, "dispatch") && !held && orderDone && order.dispatches.every((d) => d.values["LOADING EXPECTED DATE"]);
  const isPurchase = inTeam(user, "purchase");
  const own = new Set(order.dispatches.map((d) => d.row));
  const extraExports = order.exports.filter((e) => !own.has(e.row));

  async function act(key, url, body) {
    setSaving(key);
    setError(null);
    try {
      await post(url, body);
      await onSaved();
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setSaving("");
    }
  }

  function changeEst() {
    const others = new Set([...order.dispatches.map((d) => d.row), ...order.exports.map((e) => e.row)]);
    others.delete(order.row);
    const also = others.size ? `\n\nIt also changes on this order's ${others.size} other register ${others.size === 1 ? "row" : "rows"} (dispatches and export declarations).` : "";
    const est = window.prompt(`New EST number for this order (now ${order.values["EST NUMBER"]}).${also}`, String(order.values["EST NUMBER"] ?? ""));
    if (est !== null && est.trim() && est.trim() !== String(order.values["EST NUMBER"])) act("est", "/api/orders/est", { row: order.row, est: est.trim() });
  }

  function toggleCancel() {
    if (cancelled) {
      if (window.confirm(`Reopen EST ${order.values["EST NUMBER"]}? The teams carry on from where it stopped.`)) act("cancel", "/api/orders/cancel", { row: order.row, cancel: false });
      return;
    }
    const reason = window.prompt(`Cancel EST ${order.values["EST NUMBER"]}? It stays on record, but no team can enter anything on it and nobody is notified. Sales can reopen it.\n\nReason (optional):`, "");
    if (reason !== null) act("cancel", "/api/orders/cancel", { row: order.row, cancel: true, reason });
  }

  function toggleHold() {
    if (order.held) {
      act("hold", "/api/orders/hold", { row: order.row, hold: false });
      return;
    }
    const reason = window.prompt(`Put EST ${order.values["EST NUMBER"]} on hold? No team can enter a step on it until Sales takes it off hold.\n\nReason (optional):`, "");
    if (reason !== null) act("hold", "/api/orders/hold", { row: order.row, hold: true, reason });
  }

  const stepItem = (step, i, current, done, unlocked, row, key) => (
    <OrderStep
      key={key}
      step={step}
      current={current}
      orderValues={order.values}
      done={done[i]}
      unlocked={unlocked}
      mayEdit={unlocked && !held && step.id !== "est" && inTeam(user, step.team)}
      teamLabel={teamLabel}
      saving={saving === key}
      disabled={Boolean(saving)}
      onSave={(values, original) => act(key, "/api/orders/update", { row, values, original })}
    />
  );

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <div className="modal modal-lg" role="dialog" aria-modal="true" aria-labelledby="order-title">
        <header className="modal-head">
          <div>
            <h2 id="order-title">
              EST {order.values["EST NUMBER"]}{" "}
              {cancelled ? <span className="badge badge-cancelled">Cancelled</span> : order.held && <span className="badge badge-hold">On hold</span>}
            </h2>
            <p className="muted">
              {[order.consignee, order.agent].filter(Boolean).join(" · ") || "No consignee yet"}
              {onOpenRow && <>{" · "}<button className="link-btn" onClick={() => { onClose(); onOpenRow(order.row); }}>Register row {order.row}</button></>}
            </p>
          </div>
          <div className="order-head-actions">
            {isSales && !cancelled && (
              <>
                <button className="btn btn-sm" disabled={Boolean(saving)} onClick={changeEst}>
                  {saving === "est" ? <Spinner /> : <PencilSimple size={14} />} Change EST
                </button>
                <button className="btn btn-sm" disabled={Boolean(saving)} onClick={toggleHold}>
                  {saving === "hold" ? <Spinner /> : order.held ? <Play size={14} /> : <Pause size={14} />} {order.held ? "Take off hold" : "Put on hold"}
                </button>
              </>
            )}
            {isSales && (
              <button className={`btn btn-sm ${cancelled ? "" : "btn-danger"}`} disabled={Boolean(saving)} onClick={toggleCancel}>
                {saving === "cancel" ? <Spinner /> : cancelled ? <ArrowCounterClockwise size={14} /> : <XCircle size={14} />} {cancelled ? "Reopen order" : "Cancel order"}
              </button>
            )}
            <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
          </div>
        </header>
        <div className="modal-body">
          {cancelled && (
            <p className="order-hold" role="status">
              <strong>Cancelled</strong> on {formatDate(order.cancelled.at)} by {order.cancelled.by}{order.cancelled.reason ? `: ${order.cancelled.reason}` : "."}{" "}
              Nothing can be entered on it. Sales can reopen it.
            </p>
          )}
          {order.held && (
            <p className="order-hold" role="status">
              <strong>On hold</strong> since {formatDate(order.held.at)} by {order.held.by}{order.held.reason ? `: ${order.held.reason}` : "."}{" "}
              No team can enter a step until Sales takes it off hold.
            </p>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          <ol className="order-steps">
            {orderSteps.map((step, i) => {
              const unlocked = order.done.slice(0, i).every(Boolean);
              if (step.id === "pm-ordered" || step.id === "pm-received") {
                const Step = step.id === "pm-ordered" ? PoRaisedStep : PmReceivedStep;
                return (
                  <Step
                    key={step.id}
                    step={step}
                    order={order}
                    done={order.done[i]}
                    unlocked={unlocked}
                    mayEdit={unlocked && !held && isPurchase}
                    teamLabel={teamLabel}
                    saving={saving}
                    disabled={Boolean(saving)}
                    act={act}
                  />
                );
              }
              return stepItem(step, i, order.values, order.done, unlocked, order.row, step.id);
            })}
          </ol>

          {order.dispatches.map((d) => (
            <section key={d.row} className="order-dispatch">
              <div className="order-exports-head">
                <strong>{dispatchName(order, d)}</strong>
                <span className="muted">
                  {d.exitNo ? <>Export declaration: <span className="mono">Exit {d.exitNo}</span></> : d.values["LOADING ACTUAL DATE"] ? "Export declaration not uploaded yet" : ""}
                  {onOpenRow && d.n > 1 && <>{" · "}<button className="link-btn" onClick={() => { onClose(); onOpenRow(d.row); }}>Register row {d.row}</button></>}
                </span>
                {onUploadExport && !held && d.values["LOADING ACTUAL DATE"] && !d.exitNo && (
                  <button className="btn btn-sm btn-primary" onClick={() => { onClose(); onUploadExport(order.values["EST NUMBER"], { row: d.row, n: d.n, several: order.dispatches.length > 1 }); }}>
                    <FileArrowUp size={15} /> Upload export declaration
                  </button>
                )}
              </div>
              <ol className="order-steps">
                {dispatchSteps.map((step, j) => stepItem(step, j, d.values, d.done, orderDone && d.done.slice(0, j).every(Boolean), d.row, `${d.row}:${step.id}`))}
              </ol>
            </section>
          ))}

          {mayAdd && (
            adding ? (
              <form
                className="order-step-form order-add-dispatch"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (await act("dispatch", "/api/orders/dispatch", { row: order.row, loadingExpected: loadingDate })) { setAdding(false); setLoadingDate(""); }
                }}
              >
                <label className="form-field"><span>Dispatch {order.dispatches.length + 1}: loading expected on</span>
                  <input type="date" value={loadingDate} onChange={(event) => setLoadingDate(event.target.value)} required disabled={Boolean(saving)} />
                </label>
                <button type="submit" className="btn btn-primary" disabled={Boolean(saving) || !loadingDate}>{saving === "dispatch" && <Spinner />} Add dispatch</button>
                <button type="button" className="btn" onClick={() => setAdding(false)} disabled={Boolean(saving)}>Cancel</button>
              </form>
            ) : (
              <button className="btn btn-sm order-add-dispatch" onClick={() => setAdding(true)}><Plus size={14} /> Add another dispatch</button>
            )
          )}

          <section className="order-exports">
            <div className="order-exports-head">
              <strong>Export declarations</strong>
              {onUploadExport && !held && extraExports.length + order.dispatches.filter((d) => d.exitNo).length > 0 && (
                <button className="btn btn-sm" onClick={() => { onClose(); onUploadExport(order.values["EST NUMBER"], null); }}>
                  <FileArrowUp size={15} /> Upload another
                </button>
              )}
            </div>
            {order.exports.length ? (
              <ul className="order-export-list">
                {order.exports.map((e) => {
                  const d = order.dispatches.find((x) => x.row === e.row);
                  return (
                    <li key={e.row}>
                      <span className="mono">Exit {e.exitNo}</span>
                      {d && order.dispatches.length > 1 && <span className="badge">Dispatch {d.n}</span>}
                      <span className="muted">{[e.date && formatDate(e.date), e.destination, e.bl && `BL ${e.bl}`].filter(Boolean).join(" · ")}</span>
                      {onOpenRow && <button className="link-btn" onClick={() => { onClose(); onOpenRow(e.row); }}>Row {e.row}</button>}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="muted">None yet. {onUploadExport ? "Each dispatch gets its own once loading is done." : "Customs uploads one per dispatch once loading is done."}</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

// Saving one PO's date: the first PO's dates are columns of the order's row, a further PO is its own record.
const savePo = (act, order, po, column, value, reason) =>
  po.id
    ? act(`po${po.n}`, "/api/orders/po/update", { id: po.id, [column === "PM EXPECTED DATE" ? "expected" : "received"]: value, ...(reason !== undefined ? { delayReason: reason } : {}) })
    : act(`po${po.n}`, "/api/orders/update", {
        row: order.row,
        values: { [column]: value, ...(reason !== undefined ? { "PM DELAY REASON": reason } : {}) },
        original: { [column]: order.values[column] ?? null }
      });

function StepHead({ step, done, unlocked, mayEdit, teamLabel, status }) {
  return (
    <div className="order-step-head">
      <span className="order-step-mark" aria-hidden="true">{done ? <Check size={12} weight="bold" /> : !unlocked ? <Lock size={11} /> : null}</span>
      <strong>{step.label}</strong>
      <span className="muted">{teamLabel(step.team)}</span>
      <span className={`badge ${done ? "badge-ok" : unlocked && mayEdit ? "badge-accent" : "badge-wait"}`}>{status}</span>
    </div>
  );
}

// One line per PO: its date, editable by Purchase, saved on its own.
// value: the saved date; start: what the input begins with when nothing is saved yet.
// lateAfter: the expected date; a date after it asks for the reason for the delay (savedReason).
function PoDateLine({ label, hint, value, start = "", lateAfter = null, savedReason = "", mayEdit, disabled, saving, button, onSave, onRemove }) {
  const [date, setDate] = useState(value || start);
  const [reason, setReason] = useState(savedReason);
  useEffect(() => setDate(value || start), [value, start]);
  useEffect(() => setReason(savedReason), [savedReason]);
  const late = lateAfter !== null && isLate(date, lateAfter);
  if (!mayEdit) {
    return (
      <div className="po-line">
        <strong>{label}</strong>
        <span>{value ? formatDate(value) : <span className="muted">Not yet</span>}</span>
        {hint && <span className="muted">{hint}</span>}
        {savedReason && <span className="delay-note">Delayed: {savedReason}</span>}
      </div>
    );
  }
  const changed = date !== (value || "") || (late && reason.trim() !== savedReason);
  return (
    <form className="po-line" onSubmit={(event) => { event.preventDefault(); if (date && changed && (!late || reason.trim())) onSave(date, lateAfter === null ? undefined : late ? reason.trim() : ""); }}>
      <strong>{label}</strong>
      <input type="date" value={date} onChange={(event) => setDate(event.target.value)} disabled={disabled} aria-label={label} />
      <button type="submit" className="btn btn-sm btn-primary" disabled={disabled || !date || !changed || (late && !reason.trim())}>{saving && <Spinner />} {button(Boolean(value))}</button>
      {onRemove && <button type="button" className="btn btn-sm" onClick={onRemove} disabled={disabled}>Remove</button>}
      {hint && <span className="muted">{hint}</span>}
      {late && <ReasonField actual={date} expected={lateAfter} value={reason} onChange={setReason} disabled={disabled} />}
    </form>
  );
}

// PO raised: every PO with the date its PM is expected at the plant, and Purchase adds more with +.
function PoRaisedStep({ step, order, done, unlocked, mayEdit, teamLabel, saving, disabled, act }) {
  const [adding, setAdding] = useState(false);
  const [date, setDate] = useState("");
  const first = order.pos[0];
  const several = order.pos.length > 1;
  const mayAdd = mayEdit && Boolean(first.expected) && !order.values["PRODUCTION ACTUAL DATE"];
  const status = done ? (several ? `${order.pos.length} POs raised` : "Done") : !unlocked ? "Not yet" : mayEdit ? "Waiting for you" : `Waiting for ${teamLabel(step.team)}`;
  return (
    <li className={`order-step ${done ? "is-done" : ""} ${!unlocked ? "is-locked" : ""} ${unlocked && !done && mayEdit ? "is-mine" : ""}`}>
      <StepHead step={step} done={done} unlocked={unlocked} mayEdit={mayEdit} teamLabel={teamLabel} status={status} />
      {unlocked && (
        <div className="po-lines">
          {order.pos.map((po) => (
            <PoDateLine
              key={po.n}
              label={several || po.n > 1 ? `PO ${po.n}: PM expected on` : "PM expected at the plant on"}
              value={po.expected}
              mayEdit={mayEdit && !po.received}
              disabled={disabled}
              saving={saving === `po${po.n}`}
              button={(has) => (has ? "Save" : "Raise PO")}
              onSave={(value) => savePo(act, order, po, "PM EXPECTED DATE", value)}
              onRemove={po.id && !po.received ? () => { if (window.confirm(`Remove PO ${po.n}?`)) act(`po${po.n}`, "/api/orders/po/remove", { id: po.id }); } : null}
            />
          ))}
          {mayAdd && (adding ? (
            <form
              className="po-line"
              onSubmit={async (event) => {
                event.preventDefault();
                if (await act("po-add", "/api/orders/po", { row: order.row, expected: date })) { setAdding(false); setDate(""); }
              }}
            >
              <strong>PO {order.pos.length + 1}: PM expected on</strong>
              <input type="date" value={date} onChange={(event) => setDate(event.target.value)} required disabled={disabled} autoFocus aria-label={`PO ${order.pos.length + 1}: PM expected on`} />
              <button type="submit" className="btn btn-sm btn-primary" disabled={disabled || !date}>{saving === "po-add" && <Spinner />} Add PO</button>
              <button type="button" className="btn btn-sm" onClick={() => { setAdding(false); setDate(""); }} disabled={disabled}>Cancel</button>
            </form>
          ) : (
            <button type="button" className="btn btn-sm po-add" onClick={() => setAdding(true)} disabled={disabled}><Plus size={14} /> Add PO</button>
          ))}
        </div>
      )}
    </li>
  );
}

// PM received: the day each PO's PM arrived, entered PO by PO. Production can plan once all are in.
function PmReceivedStep({ step, order, done, unlocked, mayEdit, teamLabel, saving, disabled, act }) {
  const several = order.pos.length > 1;
  const received = order.pos.filter((po) => po.received).length;
  const status = done ? "Done"
    : !unlocked ? "Not yet"
    : several && received ? `${received} of ${order.pos.length} received`
    : mayEdit ? "Waiting for you" : `Waiting for ${teamLabel(step.team)}`;
  return (
    <li className={`order-step ${done ? "is-done" : ""} ${!unlocked ? "is-locked" : ""} ${unlocked && !done && mayEdit ? "is-mine" : ""}`}>
      <StepHead step={step} done={done} unlocked={unlocked} mayEdit={mayEdit} teamLabel={teamLabel} status={status} />
      {unlocked && (
        <div className="po-lines">
          {order.pos.map((po) => (
            <PoDateLine
              key={po.n}
              label={several ? `PO ${po.n}: received on` : "PM received on"}
              hint={po.expected ? `Expected ${formatDate(po.expected)}` : ""}
              // Starts at today, so the usual case is one click; another day can be picked.
              value={po.received}
              start={todayIso()}
              lateAfter={po.expected}
              savedReason={po.delayReason || ""}
              mayEdit={mayEdit}
              disabled={disabled}
              saving={saving === `po${po.n}`}
              button={() => (po.received ? "Save" : "PM received")}
              onSave={(value, reason) => savePo(act, order, po, "PM RECEIVED DATE", value, reason)}
            />
          ))}
          {!done && unlocked && <p className="muted order-step-hint">{several ? "Production is told once every PO's PM is received." : "Saving tells Production."}</p>}
        </div>
      )}
    </li>
  );
}

// current: the values of the row this step is on (the order's, or a dispatch's); orderValues: the order's.
function OrderStep({ step, current, orderValues, done, unlocked, mayEdit, teamLabel, saving, disabled, onSave }) {
  const initial = useMemo(() => Object.fromEntries(step.columns.map((c) => [c, asInput(c, current[c])])), [step, current]);
  // The PM received date starts at today, so the usual case is one click; another day can be picked.
  const start = useMemo(() => (step.id === "pm-received" && !initial["PM RECEIVED DATE"] ? { ...initial, "PM RECEIVED DATE": todayIso() } : initial), [step, initial]);
  const [values, setValues] = useState(start);
  useEffect(() => setValues(start), [start]);
  const delay = DELAYS[step.id];
  const savedReason = delay ? String(current[delay.reason] ?? "") : "";
  const [reason, setReason] = useState(savedReason);
  useEffect(() => setReason(savedReason), [savedReason]);
  const late = Boolean(delay) && isLate(values[delay.actual], current[delay.expected]);
  const reasonChanged = late && reason.trim() !== savedReason;
  const changed = step.columns.filter((c) => (values[c] ?? "").trim() !== initial[c]);
  const status = done ? "Done"
    : !unlocked ? "Not yet"
    : step.id === "payment" && current["INVOICE PAYMENT"] === "Pending" ? (mayEdit ? "Pending: update when received" : "Payment pending")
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
            if (!changed.length && !reasonChanged) return;
            if (late && !reason.trim()) return;
            const out = Object.fromEntries(changed.map((c) => [c, values[c].trim()]));
            if (delay && (late || savedReason)) out[delay.reason] = late ? reason.trim() : "";
            onSave(out, Object.fromEntries(changed.map((c) => [c, current[c] ?? null])));
          }}
        >
          {step.id === "pm-received" && !done && orderValues["PM EXPECTED DATE"] && (
            <p className="muted order-step-hint">Expected on {show("PM EXPECTED DATE", orderValues["PM EXPECTED DATE"])}. Saving tells Production.</p>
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
          {late && <ReasonField actual={values[delay.actual]} expected={current[delay.expected]} value={reason} onChange={setReason} disabled={disabled} />}
          <button type="submit" className="btn btn-primary" disabled={disabled || (!changed.length && !reasonChanged) || (late && !reason.trim())}>
            {saving ? <Spinner /> : step.id === "pm-received" && !done ? <Check size={15} /> : null} {step.id === "pm-received" && !done ? "PM received" : done ? "Save changes" : "Save"}
          </button>
        </form>
      ) : (
        <dl className="order-step-values">
          {step.columns.map((column) => (
            <div key={column}>
              <dt>{FIELDS[column]?.label ?? column}</dt>
              <dd>{show(column, current[column]) || <span className="muted">Not entered</span>}</dd>
            </div>
          ))}
          {savedReason && <div><dt>Reason for the delay</dt><dd className="delay-note">{savedReason}</dd></div>}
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
