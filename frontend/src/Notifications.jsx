import { useEffect, useRef, useState } from "react";
import { Bell, X } from "@phosphor-icons/react";
import { Spinner } from "./components.jsx";
import { formatAmount, formatDate, relativeDays, setNotificationState, updateShipment } from "./lib.js";

// The two kinds of notification, shown as separate sections in the bell and in the history.
export const SECTIONS = [
  { kind: "arrival", label: "Shipping & ETA" },
  { kind: "refund", label: "Cheque refunds" }
];

export function chequeExpiry(item) {
  if (item.expiryDays === null || item.expiryDays === undefined) return "";
  const on = formatDate(item.expires, { short: true });
  return item.expiryDays < 0 ? `cheque expired ${on}` : `cheque expires ${on}, ${relativeDays(item.expiryDays)}`;
}

// Urgent: arriving within 3 days, or a cheque within 3 days of expiring (or expired).
export const isUrgent = (item) => (item.kind === "refund" ? item.expiryDays !== null && item.expiryDays <= 3 : item.days <= 3);

function when(item) {
  if (item.kind === "refund") return `Issued ${formatDate(item.issued, { short: true })}${item.issuedEstimated ? " (declaration date)" : ""} · ${chequeExpiry(item)}`;
  return item.days < 0 ? `ETA ${formatDate(item.date, { short: true })} passed ${relativeDays(item.days)}` : `ETA ${formatDate(item.date, { short: true })}, ${relativeDays(item.days)}`;
}

function NotificationItem({ item, busy, onDone, onOpen, onToggleRead, onDismiss }) {
  const refund = item.kind === "refund";
  const title = refund
    ? `Cheque ${item.chequeNumber || `on row ${item.row}`}`
    : item.bl ? `BL ${item.bl}` : `Exit ${item.exitNo || `row ${item.row}`}`;
  const detail = refund
    ? [item.bl ? `BL ${item.bl}` : item.exitNo, item.chequeAmount !== null ? formatAmount(item.chequeAmount) : ""]
    : [item.consignee, item.agent];
  return (
    <li className={`note ${item.read ? "" : "is-unread"}`}>
      <button className="note-main" onClick={() => onOpen(item.row)}>
        <strong className="note-title">
          {!item.read && <span className="unread-dot" aria-label="Unread" />}
          {title}
        </strong>
        <span className={isUrgent(item) ? "text-accent" : ""}>{when(item)}</span>
        <small className="muted">{detail.filter(Boolean).join(" · ")}</small>
      </button>
      <div className="note-actions">
        <button className="btn btn-sm btn-quiet" onClick={() => onToggleRead(item)} disabled={busy}>Mark {item.read ? "unread" : "read"}</button>
        <button className="btn btn-sm btn-quiet" onClick={() => onDismiss(item)} disabled={busy}>Dismiss</button>
        <button className="btn btn-sm" onClick={() => onDone(item)} disabled={busy}>
          {busy && <Spinner size={13} />} {refund ? "Refund received" : "Payment received"}
        </button>
      </div>
    </li>
  );
}

export function useNotificationActions(onChanged) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  async function run(id, action) {
    setBusyId(id);
    setError("");
    try {
      await action();
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  }
  return {
    busyId,
    error,
    done: (item) => run(item.id, () => updateShipment(item.row, item.kind === "refund" ? { refundStatus: "Received" } : { paymentStatus: "Received" })),
    toggleRead: (item) => run(item.id, () => setNotificationState([item.id], { read: !item.read })),
    dismiss: (item) => run(item.id, () => setNotificationState([item.id], { dismissed: true })),
    markRead: (items) => run("all", () => setNotificationState(items.map((item) => item.id), { read: true })),
    // Opening an item counts as reading it. A failure here is not worth interrupting anyone for.
    opened: (item) => { if (!item.read) setNotificationState([item.id], { read: true }).then(onChanged).catch(() => {}); }
  };
}

/* Bell in the top bar: every open notification, in one section per kind. */
export function NotificationBell({ data, onChanged, onOpenRow, onHistory }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const { busyId, error, done, toggleRead, dismiss, markRead, opened } = useNotificationActions(onChanged);
  const items = data?.items || [];
  const unread = data?.unread || 0;

  // A rise in unread notifications rings the bell once; the first load does not.
  const [ringing, setRinging] = useState(false);
  const lastUnread = useRef(null);
  useEffect(() => {
    if (lastUnread.current !== null && unread > lastUnread.current) {
      setRinging(true);
      const id = setTimeout(() => setRinging(false), 2000);
      lastUnread.current = unread;
      return () => clearTimeout(id);
    }
    if (data) lastUnread.current = unread;
    return undefined;
  }, [unread, data]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === "Escape") setOpen(false); };
    const onRoute = () => setOpen(false); // moving to another page closes the panel
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("hashchange", onRoute);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("hashchange", onRoute);
    };
  }, [open]);

  return (
    <div className="bell" ref={ref}>
      <button className={`icon-btn bell-btn ${ringing ? "is-ringing" : ""}`} onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`Notifications (${unread} unread)`}>
        <Bell size={18} />
        {unread > 0 && <span className="bell-count">{unread}</span>}
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Notifications">
          <header className="popover-head">
            <strong>Notifications</strong>
          </header>
          <div className="popover-body">
            {SECTIONS.map((section) => {
              const list = items.filter((item) => item.kind === section.kind);
              const hint = section.kind === "refund"
                ? `${data?.refundReminderDays ?? 30} days after the cheque is issued; valid for ${data?.chequeValidDays ?? 45}`
                : `Vessels arriving within ${data?.thresholdDays ?? 15} days`;
              return (
                <section key={section.kind} className="note-section" aria-label={section.label}>
                  <h3 className="note-section-head">
                    <span>{section.label} <span className="count">{list.length}</span></span>
                    <small className="muted">{hint}</small>
                  </h3>
                  {list.length ? (
                    <ul className="note-list">
                      {list.map((item) => (
                        <NotificationItem key={item.id} item={item} busy={busyId === item.id || busyId === "all"} onDone={done} onToggleRead={toggleRead} onDismiss={dismiss} onOpen={(row) => { setOpen(false); opened(item); onOpenRow(row); }} />
                      ))}
                    </ul>
                  ) : <p className="empty empty-sm">Nothing due.</p>}
                </section>
              );
            })}
          </div>
          {error && <p className="form-error popover-error">{error}</p>}
          <footer className="popover-foot">
            <button className="link-btn" onClick={() => { setOpen(false); onHistory(); }}>
              History{data?.dismissed ? ` and ${data.dismissed} dismissed` : ""}
            </button>
            {unread > 0 && <button className="link-btn" disabled={busyId === "all"} onClick={() => markRead(items.filter((item) => !item.read))}>Mark all read</button>}
          </footer>
        </div>
      )}
    </div>
  );
}
