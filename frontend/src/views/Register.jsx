import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, ArrowsClockwise, CaretLeft, CaretRight, Columns, DownloadSimple, FunnelSimple, PencilSimple, Plus, Trash, X } from "@phosphor-icons/react";
import { CarrierSelect, Nil, Notice, SearchField, Spinner } from "../components.jsx";
import { formatAmount, formatDate, readStorage, timeAgo, writeStorage } from "../lib.js";
import { ShipLoader } from "../Animations.jsx";

/* ------------------------------------------------------------------ */
/* Columns                                                             */
/* ------------------------------------------------------------------ */

// How each register column is shown. Columns not listed here (added later) show as plain text.
const META = {
  "Date": { label: "Date", kind: "date" },
  "Exit No": { label: "Exit no.", kind: "mono" },
  "TYPE": { label: "Type" },
  "EST NUMBER": { label: "EST no.", kind: "mono" },
  "CONSIGNEE NAME": { label: "Consignee", kind: "long" },
  "Agent Name": { label: "Agent", kind: "long" },
  "BL NUMBER": { label: "BL number", kind: "mono" },
  "Shipping Line": { label: "Line" },
  "Container No": { label: "Containers", kind: "containers" },
  "NO. OF CONTAINERS": { label: "Qty", kind: "number" },
  "point of loading": { label: "Loading point", kind: "long" },
  "Destination": { label: "Destination", kind: "long" },
  "VESSEL ETD": { label: "ETD", kind: "date" },
  "VESSEL ETA": { label: "ETA", kind: "date" },
  "CHEQUE NUMBER": { label: "Cheque no.", kind: "mono" },
  "CHEQUE AMOUNT": { label: "Amount", kind: "amount" },
  "CHEQUE DATE": { label: "Cheque date", kind: "date" },
  "REFUND STATUS": { label: "Refund", kind: "status" },
  "PAYMENT STATUS": { label: "Payment", kind: "status" },
  "TELEX STATUS": { label: "Telex", kind: "status" },
  "INVOICE NUMBER": { label: "Invoice no.", kind: "mono" },
  "PM ORDERED DATE": { label: "PM ordered", kind: "date" },
  "PM EXPECTED DATE": { label: "PM expected", kind: "date" },
  "PM RECEIVED DATE": { label: "PM received", kind: "date" },
  "PRODUCTION EXPECTED DATE": { label: "Production expected", kind: "date" },
  "PRODUCTION ACTUAL DATE": { label: "Production done", kind: "date" },
  "PM DELAY REASON": { label: "PM delay reason", kind: "text" },
  "PRODUCTION DELAY REASON": { label: "Production delay reason", kind: "text" },
  "LOADING EXPECTED DATE": { label: "Loading expected", kind: "date" },
  "LOADING ACTUAL DATE": { label: "Loading done", kind: "date" },
  "PL NUMBER": { label: "PL no.", kind: "mono" },
  "INVOICE PAYMENT": { label: "Invoice payment", kind: "status" }
};

// The everyday set: who, which voyage, and the money.
const STANDARD = [
  "Date", "Exit No", "TYPE", "CONSIGNEE NAME", "Agent Name", "BL NUMBER", "Shipping Line", "Container No",
  "Destination", "VESSEL ETA", "CHEQUE NUMBER", "CHEQUE AMOUNT", "CHEQUE DATE", "REFUND STATUS", "PAYMENT STATUS"
];

// Groups for the row panel, in the order a person reads a declaration.
const GROUPS = [
  { title: "Declaration", keys: ["Date", "Exit No", "TYPE", "EST NUMBER", "CONSIGNEE NAME", "Agent Name"] },
  { title: "Voyage", keys: ["BL NUMBER", "Shipping Line", "point of loading", "Destination", "VESSEL ETD", "VESSEL ETA", "NO. OF CONTAINERS", "Container No"] },
  { title: "Cheque and payment", keys: ["CHEQUE NUMBER", "CHEQUE AMOUNT", "CHEQUE DATE", "REFUND STATUS", "PAYMENT STATUS", "TELEX STATUS"] },
  { title: "Order", keys: ["INVOICE NUMBER", "PM ORDERED DATE", "PM EXPECTED DATE", "PM RECEIVED DATE", "PRODUCTION EXPECTED DATE", "PRODUCTION ACTUAL DATE", "PM DELAY REASON", "PRODUCTION DELAY REASON", "LOADING EXPECTED DATE", "LOADING ACTUAL DATE", "PL NUMBER", "INVOICE PAYMENT"] }
];

const COLUMNS_KEY = "kenzol-register-columns";
const SORT_KEY = "kenzol-register-sort";
const ROW_ORDER = "\u0000row"; // sort key for "recently added" (row number)
const DEFAULT_SORT = { key: "Date", dir: -1 }; // date-wise, newest first

// The order menu above the table; any column heading also sorts.
const ORDERS = [
  { id: "date-desc", label: "Date: newest first", sort: { key: "Date", dir: -1 } },
  { id: "date-asc", label: "Date: oldest first", sort: { key: "Date", dir: 1 } },
  { id: "row-desc", label: "Recently added first", sort: { key: ROW_ORDER, dir: -1 } },
  { id: "row-asc", label: "Recently added last", sort: { key: ROW_ORDER, dir: 1 } }
];
const BLANK = "\u0000blank";
const FILLED = "\u0000filled";
const PICK_LIMIT = 15; // columns with this many distinct values or fewer get a dropdown filter
const PAGE = 150;

const metaOf = (key) => META[key] || { label: key, kind: /\b(date|eta|etd)\b/i.test(key) ? "date" : "text" };
const isBlankValue = (v) => v === null || v === undefined || /^\s*(N\/?A|NIL|NONE|-+|TBA|TBC)?\s*$/i.test(String(v));
const isoOf = (v) => /^\d{4}-\d{2}-\d{2}/.test(String(v ?? "")) ? String(v).slice(0, 10) : null;
const containersOf = (v) => (String(v ?? "").toUpperCase().replace(/\s+/g, "").match(/[A-Z]{4}\d{7}/g) || []);

// What a cell shows, as text: used for display, search, filters and the tooltip.
function displayText(key, value) {
  if (isBlankValue(value)) return "";
  const kind = metaOf(key).kind;
  if (kind === "date") return isoOf(value) ? formatDate(isoOf(value)) : String(value);
  if (kind === "amount") return typeof value === "number" ? formatAmount(value) : String(value);
  return String(value).replace(/\s+/g, " ").trim();
}

// Rows added by a BL sync have no declaration Date yet; their sailing date (ETD) places them instead.
function sortValue(key, value, values) {
  if (key === "Date" && isBlankValue(value) && values) return sortValue("VESSEL ETD", values["VESSEL ETD"]);
  if (isBlankValue(value)) return null;
  const kind = metaOf(key).kind;
  if (kind === "date") return isoOf(value) ?? String(value);
  if (kind === "amount" || kind === "number") return Number(value);
  return String(value).toUpperCase();
}

function Cell({ column, value }) {
  const text = displayText(column, value);
  if (!text) return <Nil />;
  const kind = metaOf(column).kind;
  if (kind === "status") return <span className={`badge ${/received|released/i.test(text) ? "badge-ok" : ""}`}>{text}</span>;
  if (kind === "containers") {
    const list = containersOf(value);
    if (list.length <= 1) return <span className="mono">{list[0] || text}</span>;
    return <span className="mono">{list[0]} <span className="more">+{list.length - 1}</span></span>;
  }
  return text;
}

/* ------------------------------------------------------------------ */
/* Column picker                                                       */
/* ------------------------------------------------------------------ */

function ColumnPicker({ available, visible, onChange }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [open]);
  const shown = new Set(visible);
  const standard = STANDARD.filter((key) => available.includes(key));
  const toggle = (key) => onChange(available.filter((k) => (k === key ? !shown.has(k) : shown.has(k))));
  return (
    <div className="picker" ref={ref}>
      <button className="btn" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Columns size={15} /> Columns <span className="count">{visible.length}/{available.length}</span>
      </button>
      {open && (
        <div className="popover picker-pop" role="dialog" aria-label="Choose columns">
          <div className="picker-presets">
            <button className="btn btn-sm" onClick={() => onChange(standard)}>Standard</button>
            <button className="btn btn-sm" onClick={() => onChange(available)}>All</button>
          </div>
          <ul className="picker-list">
            {available.map((key) => (
              <li key={key}>
                <label className="check">
                  <input type="checkbox" checked={shown.has(key)} onChange={() => toggle(key)} disabled={shown.has(key) && visible.length === 1} />
                  <span>{metaOf(key).label}{metaOf(key).label !== key && <small className="muted"> {key}</small>}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Row panel: the whole row, grouped, with next / previous             */
/* ------------------------------------------------------------------ */

function RowPanel({ row, columns, position, total, paused, onPrev, onNext, onClose, onEdit, onTrack, onDelete, isAdmin, blKey }) {
  const closeRef = useRef(null);
  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (event) => {
      if (paused || event.target.closest?.("input, select, textarea")) return;
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowDown" || event.key === "j") { event.preventDefault(); onNext(); }
      else if (event.key === "ArrowUp" || event.key === "k") { event.preventDefault(); onPrev(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paused, onClose, onNext, onPrev]);

  const grouped = new Set(GROUPS.flatMap((g) => g.keys));
  const groups = [...GROUPS, { title: "Other", keys: columns.filter((key) => !grouped.has(key)) }]
    .map((g) => ({ ...g, keys: g.keys.filter((key) => columns.includes(key)) }))
    .filter((g) => g.keys.length);
  const bl = row.hasBL ? String(row.values[blKey] ?? "") : "";

  return (
    <div className="drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="row-title">
        <header className="drawer-head">
          <div>
            <span className="eyebrow">Row {row.row} · {position + 1} of {total}</span>
            <h2 id="row-title" className="mono">{displayText("Exit No", row.values["Exit No"]) || bl || `Row ${row.row}`}</h2>
          </div>
          <div className="row-nav">
            <button className="icon-btn" onClick={onPrev} disabled={position === 0} aria-label="Previous row" title="Previous row (↑)"><CaretLeft size={16} /></button>
            <button className="icon-btn" onClick={onNext} disabled={position === total - 1} aria-label="Next row" title="Next row (↓)"><CaretRight size={16} /></button>
            <button ref={closeRef} className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
          </div>
        </header>
        <div className="drawer-body">
          {groups.map((group) => (
            <section key={group.title} className="row-group">
              <h3>{group.title}</h3>
              <dl className="details">
                {group.keys.map((key) => {
                  const value = row.values[key];
                  const list = metaOf(key).kind === "containers" ? containersOf(value) : [];
                  return (
                    <div key={key} className={`detail ${list.length || metaOf(key).kind === "long" ? "is-wide" : ""}`}>
                      <dt>{metaOf(key).label}</dt>
                      <dd>
                        {list.length ? (
                          <span className="container-list">{list.map((c) => <span key={c} className="mono container-chip">{c}</span>)}</span>
                        ) : <Cell column={key} value={value} />}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </section>
          ))}
          <div className="drawer-actions">
            {isAdmin && <button className="btn btn-danger-quiet" onClick={() => onDelete(row, bl)}><Trash size={14} /> Delete</button>}
            {bl && <button className="btn" onClick={() => onTrack(bl)}>Track BL <ArrowUpRight size={14} /></button>}
            <button className="btn btn-primary" onClick={() => onEdit(row.row)}><PencilSimple size={14} /> Edit row</button>
          </div>
          <p className="hint muted">↑ ↓ move between rows · Esc closes</p>
        </div>
      </aside>
    </div>
  );
}

function ConfirmDelete({ target, busy, error, onCancel, onConfirm }) {
  const cancelRef = useRef(null);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (event) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onCancel]);
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
      <div className="modal modal-sm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <header className="modal-head">
          <div>
            <h2 id="confirm-title">Delete row {target.row}?</h2>
            <p className="muted">{target.bl ? `BL ${target.bl}. ` : ""}The row leaves the register and every dashboard. An admin can restore it from Deleted rows.</p>
          </div>
        </header>
        {error && <p className="form-error">{error}</p>}
        <footer className="modal-foot modal-foot-end">
          <button ref={cancelRef} className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button className="btn btn-danger" onClick={onConfirm} disabled={busy}>{busy && <Spinner />} Delete</button>
        </footer>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Register                                                            */
/* ------------------------------------------------------------------ */

export function RegisterView({ excel, onReload, onSync, onDelete, onUndoDelete, onAdd, onEdit, isAdmin, onTrack, savingExcel, notice, onDismissNotice, highlightRows }) {
  const { data, loading, error } = excel;
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState({});
  const [sort, setSortState] = useState(() => {
    const saved = readStorage(SORT_KEY, DEFAULT_SORT);
    return saved && typeof saved.key === "string" && (saved.dir === 1 || saved.dir === -1) ? saved : DEFAULT_SORT;
  }); // { key, dir: 1 | -1 }, remembered per browser
  const setSort = (next) => setSortState((prev) => {
    const value = typeof next === "function" ? next(prev) : next;
    writeStorage(SORT_KEY, value);
    return value;
  });
  const [limit, setLimit] = useState(PAGE);
  const [panelRow, setPanelRow] = useState(null);
  const [showSync, setShowSync] = useState(false);
  const [syncBl, setSyncBl] = useState("");
  const [syncCarrier, setSyncCarrier] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [chosen, setChosen] = useState(() => readStorage(COLUMNS_KEY, null));
  const needle = useDeferredValue(query.trim().toLowerCase());
  const deferredFilters = useDeferredValue(filters);

  const available = data?.columns || [];
  const visible = useMemo(() => {
    const wanted = chosen || STANDARD;
    const out = wanted.filter((key) => available.includes(key));
    return out.length ? out : available;
  }, [chosen, available]);
  const blKey = available.find((key) => key.toLowerCase() === "bl number") ?? "BL NUMBER";

  function chooseColumns(next) {
    setChosen(next);
    writeStorage(COLUMNS_KEY, next);
    // A filter on a column that is no longer shown would hide rows for no visible reason.
    setFilters((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => next.includes(key))));
  }

  // Display text per cell is built once per load, so typing only runs substring checks.
  const prepared = useMemo(
    () => (data?.rows || []).map((row) => {
      const text = {};
      for (const key of available) text[key] = displayText(key, row.values[key]);
      const iso = Object.fromEntries(available.filter((key) => metaOf(key).kind === "date").map((key) => [key, isoOf(row.values[key]) || ""]));
      return { row, text, iso, search: Object.values(text).join(" ").toLowerCase() };
    }),
    [data, available]
  );

  // Columns with only a few distinct values filter from a list; the rest by typing.
  const options = useMemo(() => {
    const out = {};
    for (const key of visible) {
      const kind = metaOf(key).kind;
      if (kind === "date" || kind === "amount" || kind === "containers") continue;
      const values = new Set();
      for (const p of prepared) {
        if (p.text[key]) values.add(p.text[key]);
        if (values.size > PICK_LIMIT) break;
      }
      if (values.size <= PICK_LIMIT) out[key] = [...values].sort((a, b) => a.localeCompare(b));
    }
    return out;
  }, [prepared, visible]);

  const rows = useMemo(() => {
    const active = Object.entries(deferredFilters).filter(([, v]) => v !== "" && v !== undefined);
    const out = prepared.filter((p) => {
      if (needle && !p.search.includes(needle)) return false;
      for (const [key, want] of active) {
        const have = p.text[key] || "";
        if (want === BLANK) { if (have) return false; continue; }
        if (want === FILLED) { if (!have) return false; continue; }
        if (options[key]) { if (have !== want) return false; continue; }
        const w = want.toLowerCase();
        if (!have.toLowerCase().includes(w) && !(p.iso?.[key] || "").includes(w)) return false;
      }
      return true;
    });
    if (sort.key === ROW_ORDER || !available.includes(sort.key)) return out.sort((a, b) => (a.row.row - b.row.row) * (sort.key === ROW_ORDER ? sort.dir : -1));
    return out.sort((a, b) => {
      const x = sortValue(sort.key, a.row.values[sort.key], a.row.values);
      const y = sortValue(sort.key, b.row.values[sort.key], b.row.values);
      if (x === null && y === null) return b.row.row - a.row.row;
      if (x === null) return 1; // blanks last either way
      if (y === null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || b.row.row - a.row.row;
    });
  }, [prepared, needle, deferredFilters, options, sort, available]);

  useEffect(() => setLimit(PAGE), [needle, deferredFilters, sort]);

  const activeFilters = Object.values(filters).filter((v) => v !== "" && v !== undefined).length;
  const total = rows.reduce((sum, p) => sum + (typeof p.row.values["CHEQUE AMOUNT"] === "number" ? p.row.values["CHEQUE AMOUNT"] : 0), 0);
  const setFilter = (key, value) => setFilters((prev) => ({ ...prev, [key]: value }));
  // A heading click sorts by that column, then flips between ascending and descending.
  const cycleSort = (key) => setSort((prev) => (prev.key !== key ? { key, dir: key === "Date" ? -1 : 1 } : { key, dir: -prev.dir }));
  const orderId = ORDERS.find((o) => o.sort.key === sort.key && o.sort.dir === sort.dir)?.id ?? "";
  const sortLabel = sort.key === ROW_ORDER ? (sort.dir === -1 ? "recently added first" : "recently added last")
    : `${metaOf(sort.key).label}, ${sort.dir === 1 ? (metaOf(sort.key).kind === "date" ? "oldest first" : "ascending") : (metaOf(sort.key).kind === "date" ? "newest first" : "descending")}`;

  const position = panelRow === null ? -1 : rows.findIndex((p) => p.row.row === panelRow);
  const move = useCallback((step) => {
    if (position < 0) return;
    const next = rows[Math.min(rows.length - 1, Math.max(0, position + step))];
    if (next) {
      setPanelRow(next.row.row);
      if (position + step >= limit) setLimit((n) => n + PAGE);
    }
  }, [position, rows, limit]);

  async function confirmDelete() {
    setDeleting(true);
    setDeleteError("");
    try {
      await onDelete(deleteTarget.row, deleteTarget.bl);
      setDeleteTarget(null);
      setPanelRow(null);
    } catch (err) {
      setDeleteError(err.message);
    } finally {
      setDeleting(false);
    }
  }

  const canSync = syncBl.trim().length >= 5 && !savingExcel;

  return (
    <section className="view view-register">
      <header className="view-head">
        <div>
          <h1>Register</h1>
          <p className="muted">
            {data ? `${data.totalRecords} rows · ${data.trackedRecords} with a BL${data.modifiedAt ? ` · saved ${timeAgo(data.modifiedAt)}` : ""}` : "The shipment database behind every page."}
          </p>
        </div>
        <div className="head-actions">
          <button className="btn btn-primary" onClick={onAdd}><Plus size={15} /> Add entry</button>
          <button className={`btn ${showSync ? "is-on" : ""}`} onClick={() => setShowSync((v) => !v)} aria-expanded={showSync}>Sync BL</button>
          <button className="btn" onClick={onReload} disabled={loading} aria-label="Reload" title="Reload">{loading ? <Spinner /> : <ArrowsClockwise size={15} />}</button>
          <a className="btn" href="/api/excel/download" download title="Download the whole register as .xlsx"><DownloadSimple size={15} /> .xlsx</a>
        </div>
      </header>

      <Notice notice={notice} onDismiss={onDismissNotice}>
        {notice?.undoRow && <button className="link-btn" onClick={() => onUndoDelete(notice.undoRow)}>Undo</button>}
      </Notice>

      {showSync && (
        <form
          className="track-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (canSync && (await onSync(syncBl.trim().replace(/\s+/g, ""), syncCarrier))) setSyncBl("");
          }}
        >
          <input className="input mono" value={syncBl} onChange={(event) => setSyncBl(event.target.value)} placeholder="BL or container number to sync from the carrier" aria-label="BL or container number to sync" autoComplete="off" spellCheck="false" autoFocus />
          <CarrierSelect id="sync-carrier" value={syncCarrier} onChange={setSyncCarrier} />
          <button type="submit" className="btn btn-primary" disabled={!canSync}>{savingExcel && <Spinner />} {savingExcel ? "Syncing…" : "Sync"}</button>
          <span className="hint muted">A BL writes the carrier and vessel dates to every row of that BL; containers and ports fill only rows that have none, so a declaration keeps its own. A container number (e.g. SUDU7520214) updates the rows holding that container, filling the BL if the carrier gives it. Either adds a new row if none match.</span>
        </form>
      )}

      {error && !data && <Notice notice={{ type: "error", title: "Could not load the register", text: error }} onDismiss={onReload} />}

      {data && (
        <>
          <div className="toolbar">
            <SearchField value={query} onChange={setQuery} placeholder="Search every column…" label="Search register" />
            <div className="toolbar-group">
              {activeFilters > 0 && (
                <button className="btn" onClick={() => setFilters({})}><FunnelSimple size={15} /> Clear {activeFilters} {activeFilters === 1 ? "filter" : "filters"}</button>
              )}
              <label className="order-pick">
                <span className="muted">Order</span>
                <select className="input input-sm" value={orderId} onChange={(event) => { const o = ORDERS.find((x) => x.id === event.target.value); if (o) setSort(o.sort); }} aria-label="Order rows">
                  {!orderId && <option value="">{sortLabel}</option>}
                  {ORDERS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </label>
              <ColumnPicker available={available} visible={visible} onChange={chooseColumns} />
            </div>
          </div>

          <div className="table-wrap">
            <div className="table-scroll register-scroll">
              <table className="table table-compact register-table">
                <thead>
                  <tr className="head-row">
                    <th className="cell-num sticky-col">Row</th>
                    {visible.map((key) => {
                      const sorted = sort?.key === key ? sort.dir : 0;
                      return (
                        <th key={key} aria-sort={sorted === 1 ? "ascending" : sorted === -1 ? "descending" : "none"} className={metaOf(key).kind === "amount" || metaOf(key).kind === "number" ? "num" : ""}>
                          <button className="sort-btn" onClick={() => cycleSort(key)} title={`Sort by ${metaOf(key).label}`}>
                            {metaOf(key).label}
                            {sorted === 1 && <ArrowUp size={11} />}
                            {sorted === -1 && <ArrowDown size={11} />}
                          </button>
                        </th>
                      );
                    })}
                    <th aria-label="Actions" />
                  </tr>
                  <tr className="filter-row">
                    <th className="sticky-col"><FunnelSimple size={13} aria-label="Filters" /></th>
                    {visible.map((key) => {
                      const value = filters[key] ?? "";
                      const label = `Filter ${metaOf(key).label}`;
                      return (
                        <th key={key}>
                          {options[key] ? (
                            <select className={`filter-input ${value ? "is-set" : ""}`} aria-label={label} value={value} onChange={(event) => setFilter(key, event.target.value)}>
                              <option value="">All</option>
                              {options[key].map((option) => <option key={option} value={option}>{option}</option>)}
                              <option value={BLANK}>(Blank)</option>
                              <option value={FILLED}>(Not blank)</option>
                            </select>
                          ) : (
                            <input
                              className={`filter-input ${value ? "is-set" : ""}`}
                              aria-label={label}
                              value={value === BLANK ? "(blank)" : value === FILLED ? "(not blank)" : value}
                              onChange={(event) => setFilter(key, event.target.value === "(blank)" ? BLANK : event.target.value)}
                              placeholder={metaOf(key).kind === "date" ? "e.g. Oct 2026" : "Filter…"}
                              spellCheck="false"
                            />
                          )}
                        </th>
                      );
                    })}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, limit).map(({ row, text }) => {
                    const bl = row.hasBL ? String(row.values[blKey] ?? "") : "";
                    return (
                      <tr key={row.row} className={`is-clickable ${highlightRows.includes(row.row) ? "is-updated" : ""} ${panelRow === row.row ? "is-selected" : ""}`} onClick={(event) => { if (!event.target.closest("button, a")) setPanelRow(row.row); }}>
                        <td className="cell-num sticky-col muted">{row.row}</td>
                        {visible.map((key) => {
                          const kind = metaOf(key).kind;
                          const cls = [kind === "mono" && "mono", (kind === "long" || kind === "text") && "clamp", (kind === "date" || kind === "containers" || kind === "status") && "nowrap", (kind === "amount" || kind === "number") && "num"].filter(Boolean).join(" ");
                          return <td key={key} className={cls} title={text[key] && text[key].length > 18 ? text[key] : undefined}><Cell column={key} value={row.values[key]} /></td>;
                        })}
                        <td className="cell-action">
                          {bl && <button className="link-btn" onClick={() => onTrack(bl)}>Track <ArrowUpRight size={13} /></button>}
                          <button className="icon-btn" onClick={() => onEdit(row.row)} aria-label={`Edit row ${row.row}`} title="Edit row"><PencilSimple size={14} /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!rows.length && <p className="empty">No rows match{activeFilters || needle ? " these filters" : ""}.</p>}
              {rows.length > limit && (
                <div className="more-rows"><button className="btn btn-sm" onClick={() => setLimit((n) => n + PAGE * 2)}>Show {Math.min(PAGE * 2, rows.length - limit)} more</button></div>
              )}
            </div>
            <div className="table-foot">
              <span>{rows.length} of {data.totalRecords} rows · {sortLabel} · click a row for every detail</span>
              {total > 0 && <span>Cheque amounts: <strong>{formatAmount(total)}</strong></span>}
            </div>
          </div>
        </>
      )}

      {loading && !data && <ShipLoader label="Loading the register…" />}
      {position >= 0 && (
        <RowPanel
          row={rows[position].row}
          columns={available}
          position={position}
          total={rows.length}
          paused={Boolean(deleteTarget)}
          onPrev={() => move(-1)}
          onNext={() => move(1)}
          onClose={() => setPanelRow(null)}
          onEdit={(n) => { setPanelRow(null); onEdit(n); }}
          onTrack={(bl) => { setPanelRow(null); onTrack(bl); }}
          onDelete={(row, bl) => { setDeleteError(""); setDeleteTarget({ row: row.row, bl }); }}
          isAdmin={isAdmin}
          blKey={blKey}
        />
      )}
      {deleteTarget && <ConfirmDelete target={deleteTarget} busy={deleting} error={deleteError} onCancel={() => setDeleteTarget(null)} onConfirm={confirmDelete} />}
    </section>
  );
}
