import { useCallback, useEffect, useMemo, useState } from "react";
import { Notice, Spinner } from "../components.jsx";
import { KindGlider, SECTIONS, byKind, isUrgent, orderMessage } from "../Notifications.jsx";
import { TEAM_LABELS, apiRequest, formatAmount, formatDate, relativeDays, setNotificationState, timeAgo, updateShipment } from "../lib.js";
import { ShipLoader } from "../Animations.jsx";

const stateOf = (item) => (item.resolvedAt ? "resolved" : item.dismissed ? "dismissed" : "open");

const TABS = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "dismissed", label: "Dismissed" },
  { id: "resolved", label: "Resolved" }
];

const BADGES = {
  open: ["badge-accent", "Open"],
  dismissed: ["", "Dismissed"],
  resolved: ["badge-ok", "Resolved"]
};

export function NotificationHistory({ version, onChanged, onOpenRow, onOpenOrder }) {
  const [items, setItems] = useState(null);
  const [tab, setTab] = useState("all");
  const [kind, setKind] = useState(SECTIONS[0].kind);
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    try {
      setItems((await apiRequest("/api/notifications/history")).items);
    } catch (err) {
      setNotice({ type: "error", title: "Could not load the history", text: err.message });
    }
  }, []);
  useEffect(() => { load(); }, [load, version]);

  const counts = useMemo(() => {
    const out = { all: items?.length || 0, open: 0, dismissed: 0, resolved: 0 };
    for (const item of items || []) out[stateOf(item)]++;
    return out;
  }, [items]);
  const shown = (items || []).filter((item) => tab === "all" || stateOf(item) === tab);

  async function act(item, action) {
    setBusyId(item.id);
    setNotice(null);
    try {
      await action();
      await Promise.all([load(), onChanged()]);
    } catch (err) {
      setNotice({ type: "error", title: "That did not save", text: err.message });
    } finally {
      setBusyId("");
    }
  }

  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>Notification history</h1>
          <p className="muted">Every arrival, cheque refund and order alert (orders only for your teams). Read and dismissed apply only to you.</p>
        </div>
      </header>

      <Notice notice={notice} onDismiss={() => setNotice(null)} />

      <div className="toolbar">
        <KindGlider className="glider-wide" kind={kind} onChange={setKind}
          counts={byKind(shown, (l) => l.length)}
          unread={byKind(shown, (l) => l.some((item) => !item.read && stateOf(item) === "open"))} />
        <div className="tabs" role="tablist" aria-label="Notification state">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
              {t.label} <span className="count">{counts[t.id]}</span>
            </button>
          ))}
        </div>
      </div>

      {!items && !notice && <ShipLoader size="sm" label="Loading history…" />}
      {items && <div className="history-columns">{SECTIONS.filter((section) => section.kind === kind).map((section) => {
        const list = shown.filter((item) => item.kind === section.kind);
        const refund = section.kind === "refund";
        const order = section.kind === "order";
        return (
          <section key={section.kind} className="history-section" role="tabpanel" aria-label={section.label}>
            <p className="muted">
              {order
                ? "Each team is told when an order reaches its step, and Production when the PM is expected and when it arrives. An alert is resolved once the step is entered."
                : refund
                  ? "A reminder starts 30 days after the cheque is issued; the cheque is valid for 45 days."
                  : "Payment reminders for vessels arriving within 15 days."}
            </p>
            <div className="table-wrap">
              <div className="table-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Status</th>
                      <th>Reference</th>
                      <th>Details</th>
                      {order ? <th>Date</th> : refund ? <><th>Issued</th><th>Reminder from</th><th>Cheque expiry</th></> : <th>ETA</th>}
                      <th>First seen</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((item) => {
                      const state = stateOf(item);
                      const [tone, label] = BADGES[state];
                      const busy = busyId === item.id;
                      const live = state !== "resolved";
                      return (
                        <tr key={item.id} className={!item.read && state === "open" ? "is-unread" : ""}>
                          <td><span className={`badge ${tone}`}>{label}</span></td>
                          <td>
                            <button className="link-btn" onClick={() => (order ? onOpenOrder : onOpenRow)(item.row)}>
                              {order ? `EST ${item.est || `on row ${item.row}`}` : refund ? `Cheque ${item.chequeNumber || `on row ${item.row}`}` : item.bl ? `BL ${item.bl}` : `Exit ${item.exitNo || `row ${item.row}`}`}
                            </button>
                          </td>
                          <td className="clamp">{order ? [orderMessage(item), TEAM_LABELS[item.team] || item.team, item.consignee].filter(Boolean).join(" · ") : [refund ? (item.bl ? `BL ${item.bl}` : item.exitNo) : "", item.consignee, item.agent, refund && item.chequeAmount !== null ? formatAmount(item.chequeAmount) : ""].filter(Boolean).join(" · ")}</td>
                          {order ? (
                            <td className="nowrap">{item.date ? formatDate(item.date) : <span className="muted">—</span>}</td>
                          ) : refund ? (
                            <>
                              <td className="nowrap">
                                <span className="stack">
                                  <span>{formatDate(item.issued)}</span>
                                  {item.issuedEstimated && <small className="muted">declaration date</small>}
                                </span>
                              </td>
                              <td className="nowrap">{formatDate(item.date)}</td>
                              <td className="nowrap">
                                <span className="stack">
                                  <span className={live && isUrgent(item) ? "text-accent" : ""}>{formatDate(item.expires)}</span>
                                  {live && item.expiryDays !== null && <small className="muted">{item.expiryDays < 0 ? `expired ${relativeDays(item.expiryDays)}` : relativeDays(item.expiryDays)}</small>}
                                </span>
                              </td>
                            </>
                          ) : (
                            <td className="nowrap">
                              <span className="stack">
                                <span>{formatDate(item.date)}</span>
                                {item.days !== null && live && <small className="muted">{relativeDays(item.days)}</small>}
                              </span>
                            </td>
                          )}
                          <td className="nowrap muted">{timeAgo(item.firstSeen)}</td>
                          <td className="cell-action">
                            {busy && <Spinner size={13} />}
                            {state === "open" && (
                              <button className="btn btn-sm" disabled={busy} onClick={() => act(item, () => setNotificationState([item.id], { read: !item.read }))}>
                                Mark {item.read ? "unread" : "read"}
                              </button>
                            )}
                            {state === "open" && (
                              <button className="btn btn-sm" disabled={busy} onClick={() => act(item, () => setNotificationState([item.id], { dismissed: true }))}>Dismiss</button>
                            )}
                            {state === "dismissed" && (
                              <button className="btn btn-sm" disabled={busy} onClick={() => act(item, () => setNotificationState([item.id], { dismissed: false, read: false }))}>Restore</button>
                            )}
                            {item.canReopen && (
                              <button className="btn btn-sm" disabled={busy} onClick={() => act(item, () => updateShipment(item.row, refund ? { refundStatus: null } : { paymentStatus: null }))}>
                                Undo {refund ? "refund" : "payment"} received
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!list.length && <p className="empty">Nothing here.</p>}
              </div>
            </div>
          </section>
        );
      })}</div>}
    </section>
  );
}
