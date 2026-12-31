import { useEffect, useRef, useState } from "react";
import { Bell, X } from "@phosphor-icons/react";
import { Spinner } from "./components.jsx";
import { formatAmount, formatDate, relativeDays, setNotificationState, updateShipment } from "./lib.js";

// The kinds of notification, shown as separate sections in the bell and in the history.
export const SECTIONS = [
  { kind: "arrival", label: "Shipping & ETA" },
  { kind: "refund", label: "Cheque refunds" },
  { kind: "order", label: "Orders" }
];

const TEAM_NAMES = { customs: "Customs", sales: "Sales", purchase: "Purchase", production: "Production", dispatch: "Dispatch", accounts: "Accounts" };

// What an order notification says, by what happened:
//  - pm-expected: Purchase raised the PO, so Production learns when the PM should arrive;
//  - export-docs: loading is done, so Customs uploads the export declaration under the EST;
//  - waiting: the order has reached the team's step.
export function orderMessage(item) {
  const message = stepMessage(item);
  if (item.event === "pm-expected" && item.po) return message.replace(/^PO raised/, `PO ${item.po} raised`);
  // On an order with several POs or dispatches, say which one.
  const which = item.po ? `PO ${item.po}` : item.dispatch ? `Dispatch ${item.dispatch}` : "";
  return which ? `${which}: ${message.charAt(0).toLowerCase()}${message.slice(1)}` : message;
}

function stepMessage(item) {
  const on = (date) => formatDate(date, { short: true });
  if (item.event === "pm-expected") return `PO raised: PM expected at the plant ${on(item.date)}${item.days !== null && item.days !== undefined ? `, ${relativeDays(item.days)}` : ""}`;
  if (item.event === "export-docs") return `Loading done${item.date ? ` ${on(item.date)}` : ""}: upload the export declaration`;
  switch (item.step) {
    case "pm-ordered": return "New EST: raise the PO and enter the PM expected date";
    case "pm-received": return `Mark the PM received when it arrives${item.date ? ` (expected ${on(item.date)})` : ""}`;
    case "production-planned": return `PM received${item.date ? ` ${on(item.date)}` : ""}: enter the production expected date`;
    case "production-done": return "Enter the date production is done";
    case "loading-planned": return `Production done${item.date ? ` ${on(item.date)}` : ""}: enter the expected loading date`;
    case "loading-done": return `Enter the date loading is done${item.date ? ` (expected ${on(item.date)})` : ""}`;
    case "pl": return "Loading done: enter the PL number";
    case "invoice": return "PL number entered: enter the invoice number";
    case "payment": return "Invoice raised: mark the payment received or pending";
    default: return `Waiting for ${TEAM_NAMES[item.team] || item.team}: ${item.stepLabel}`;
  }
}

export function chequeExpiry(item) {
  if (item.expiryDays === null || item.expiryDays === undefined) return "";
  const on = formatDate(item.expires, { short: true });
  return item.expiryDays < 0 ? `cheque expired ${on}` : `cheque expires ${on}, ${relativeDays(item.expiryDays)}`;
}

// Urgent: arriving within 3 days, or a cheque within 3 days of expiring (or expired).
export const isUrgent = (item) => (item.kind === "order" ? false : item.kind === "refund" ? item.expiryDays !== null && item.expiryDays <= 3 : item.days <= 3);

function when(item) {
  if (item.kind === "order") return orderMessage(item);
  if (item.kind === "refund") return `Issued ${formatDate(item.issued, { short: true })}${item.issuedEstimated ? " (declaration date)" : ""} · ${chequeExpiry(item)}`;
  return item.days < 0 ? `ETA ${formatDate(item.date, { short: true })} passed ${relativeDays(item.days)}` : `ETA ${formatDate(item.date, { short: true })}, ${relativeDays(item.days)}`;
}

function NotificationItem({ item, busy, onDone, onOpen, onToggleRead, onDismiss }) {
  const refund = item.kind === "refund";
  const order = item.kind === "order";
  const title = order
    ? `EST ${item.est || `on row ${item.row}`}`
    : refund
      ? `Cheque ${item.chequeNumber || `on row ${item.row}`}`
      : item.bl ? `BL ${item.bl}` : `Exit ${item.exitNo || `row ${item.row}`}`;
  const detail = order
    ? [TEAM_NAMES[item.team], item.consignee, item.agent]
    : refund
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
        {order ? (
          // An order notification clears once the team enters its step on the order itself.
          <button className="btn btn-sm" onClick={() => onOpen(item.row)} disabled={busy}>Open order</button>
        ) : (
          <button className="btn btn-sm" onClick={() => onDone(item)} disabled={busy}>
            {busy && <Spinner size={13} />} {refund ? "Refund received" : "Payment received"}
          </button>
        )}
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

/* Two-way slider choosing which kind of notification is shown; the dark thumb glides under the
   chosen one. counts: {kind: number}; unread: {kind: true when some are unread}. */
export function KindGlider({ kind, onChange, counts, unread = {}, className = "" }) {
  const index = SECTIONS.findIndex((s) => s.kind === kind);
  return (
    <div className={`glider has-${SECTIONS.length} ${className}`} role="tablist" aria-label="Kind of notification">
      <span className="glider-thumb" style={{ transform: `translateX(${index * 100}%)` }} aria-hidden="true" />
      {SECTIONS.map((s) => (
        <button key={s.kind} role="tab" aria-selected={kind === s.kind} className={kind === s.kind ? "on" : ""} onClick={() => onChange(s.kind)}>
          {unread[s.kind] && <span className="unread-dot" aria-label="Has unread" />}
          {s.label} <span className="count">{counts[s.kind] ?? 0}</span>
        </button>
      ))}
    </div>
  );
}

export const byKind = (items, value) => Object.fromEntries(SECTIONS.map((s) => [s.kind, value(items.filter((item) => item.kind === s.kind))]));

/* Bell in the top bar: the open notifications of one kind at a time, chosen with the slider. */
export function NotificationBell({ data, onChanged, onOpenRow, onOpenOrder, onHistory }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState(SECTIONS[0].kind); // kept while the page is open, so the bell reopens where it was
  const ref = useRef(null);
  const { busyId, error, done, toggleRead, dismiss, markRead, opened } = useNotificationActions(onChanged);
  const items = data?.items || [];
  const unread = data?.unread || 0;
  const section = SECTIONS.find((s) => s.kind === kind);
  const list = items.filter((item) => item.kind === kind);
  const listUnread = list.filter((item) => !item.read);
  const hint = kind === "order"
    ? "Orders waiting for your team, and PM dates for Production"
    : kind === "refund"
      ? `${data?.refundReminderDays ?? 30} days after the cheque is issued; valid for ${data?.chequeValidDays ?? 45}`
      : `Vessels arriving within ${data?.thresholdDays ?? 15} days`;
  // Opening the bell on a kind with nothing unread moves to the first kind that has something unread.
  const toggleOpen = () => {
    if (!open && !items.some((item) => item.kind === kind && !item.read)) {
      const first = SECTIONS.find((s) => items.some((item) => item.kind === s.kind && !item.read));
      if (first) setKind(first.kind);
    }
    setOpen((v) => !v);
  };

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
      <button className={`icon-btn bell-btn ${ringing ? "is-ringing" : ""}`} onClick={toggleOpen} aria-expanded={open} aria-label={`Notifications (${unread} unread)`}>
        <Bell size={18} />
        {unread > 0 && <span className="bell-count">{unread}</span>}
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Notifications">
          <header className="popover-head">
            <strong>Notifications</strong>
            <KindGlider kind={kind} onChange={setKind} counts={byKind(items, (l) => l.length)} unread={byKind(items, (l) => l.some((item) => !item.read))} />
          </header>
          <div className="popover-body" role="tabpanel" aria-label={section.label}>
            <p className="glider-hint muted">{hint}</p>
            {list.length ? (
              <ul className="note-list">
                {list.map((item) => (
                  <NotificationItem key={item.id} item={item} busy={busyId === item.id || busyId === "all"} onDone={done} onToggleRead={toggleRead} onDismiss={dismiss} onOpen={(row) => { setOpen(false); opened(item); (item.kind === "order" ? onOpenOrder : onOpenRow)(row); }} />
                ))}
              </ul>
            ) : <p className="empty empty-sm">Nothing due.</p>}
          </div>
          {error && <p className="form-error popover-error">{error}</p>}
          <footer className="popover-foot">
            <button className="link-btn" onClick={() => { setOpen(false); onHistory(); }}>
              History{data?.dismissed ? ` and ${data.dismissed} dismissed` : ""}
            </button>
            {listUnread.length > 0 && <button className="link-btn" disabled={busyId === "all"} onClick={() => markRead(listUnread)}>Mark these read</button>}
          </footer>
        </div>
      )}
    </div>
  );
}
