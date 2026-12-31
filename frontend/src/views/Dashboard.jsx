import { useDeferredValue, useMemo, useState } from "react";
import { CaretDown, DownloadSimple } from "@phosphor-icons/react";
import { SearchField, ShipmentTable, hasCheque } from "../components.jsx";
import { ALERT_DAYS, formatAmount, formatDate, matchesQuery, timeAgo } from "../lib.js";

const COLUMNS = ["est", "date", "exitNo", "cheque", "agent", "eta", "bl", "telex", "payment", "refund"];

const FILTERS = [
  { id: "all", label: "All", test: () => true },
  { id: "arriving", label: `Arriving in ${ALERT_DAYS} days`, test: (s) => s.etaDays !== null && s.etaDays >= 0 && s.etaDays <= ALERT_DAYS },
  { id: "telex", label: "Telex pending", test: (s) => Boolean(s.bl) && s.telexStatus !== "Released" },
  // Marking payment or a refund received takes the row off these tabs, as releasing telex does.
  { id: "payment", label: "Payment pending", test: (s) => Boolean(s.bl) && s.paymentStatus !== "Received" },
  { id: "refund", label: "Refund pending", test: (s) => hasCheque(s) && s.refundStatus !== "Received" },
  { id: "refunds", label: "Refunds due", test: (s) => s.refundDays !== null && s.refundDays <= 0 && s.refundStatus !== "Received" }
];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// A row's date: its register Date, or for rows from a BL sync (no Date yet) their ETD.
const when = (s) => String(s.date || s.etd || "").slice(0, 10);
const ISO = /^(\d{4})-(\d{2})-\d{2}$/;

export function Dashboard({ data, onOpen }) {
  const [filter, setFilter] = useState("all");
  const [year, setYear] = useState("");
  const [month, setMonth] = useState(""); // "01".."12"
  const [query, setQuery] = useState("");
  const needle = useDeferredValue(query.trim().toLowerCase());
  const shipments = data?.shipments;

  // Years that have rows, newest first.
  const years = useMemo(() => {
    const found = new Set();
    for (const s of shipments || []) {
      const m = ISO.exec(when(s));
      if (m) found.add(m[1]);
    }
    return [...found].sort().reverse();
  }, [shipments]);

  // Rows in the chosen year and month. Rows without a date only show when neither is chosen.
  const inPeriod = useMemo(() => {
    if (!year && !month) return shipments || [];
    return (shipments || []).filter((s) => {
      const m = ISO.exec(when(s));
      return m && (!year || m[1] === year) && (!month || m[2] === month);
    });
  }, [shipments, year, month]);

  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((f) => [f.id, inPeriod.filter(f.test).length])),
    [inPeriod]
  );

  // Date-wise, newest first.
  const rows = useMemo(() => {
    const test = FILTERS.find((f) => f.id === filter).test;
    return inPeriod.filter((s) => test(s) && matchesQuery(s, needle))
      .sort((a, b) => when(b).localeCompare(when(a)) || b.row - a.row);
  }, [inPeriod, filter, needle]);

  // A cheque number typed in the search: the rows with exactly that cheque, to show their ID (Exit No).
  const chequeKey = (value) => String(value ?? "").replace(/\D/g, "").replace(/^0+/, "");
  const chequeHits = useMemo(() => {
    const wanted = chequeKey(needle);
    if (!wanted || !/^[\d\s/-]+$/.test(needle)) return [];
    return (shipments || []).filter((s) => String(s.chequeNumber ?? "").split(/[\s/,&-]+/).some((part) => chequeKey(part) === wanted));
  }, [shipments, needle]);

  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>Dashboard</h1>
          <p className="muted">{shipments ? `${shipments.length} register rows${data.modifiedAt ? ` · updated ${timeAgo(data.modifiedAt)}` : ""}` : "Loading register…"}</p>
        </div>
        <a className="btn" href="/api/excel/download" download><DownloadSimple size={15} /> Download .xlsx</a>
      </header>

      <div className="period-filter" role="group" aria-label="Filter by date">
        <div className="select">
          <select value={year} onChange={(event) => setYear(event.target.value)} aria-label="Year">
            <option value="">All years</option>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          <CaretDown size={13} />
        </div>
        <div className="select">
          <select value={month} onChange={(event) => setMonth(event.target.value)} aria-label="Month">
            <option value="">All months</option>
            {MONTHS.map((name, i) => <option key={name} value={String(i + 1).padStart(2, "0")}>{name}</option>)}
          </select>
          <CaretDown size={13} />
        </div>
        {(year || month) && (
          <>
            <span className="muted">{inPeriod.length} of {shipments?.length || 0} rows</span>
            <button className="btn btn-sm" onClick={() => { setYear(""); setMonth(""); }}>Clear</button>
          </>
        )}
      </div>

      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Filter shipments">
          {FILTERS.map((f) => (
            <button key={f.id} role="tab" aria-selected={filter === f.id} className={filter === f.id ? "on" : ""} onClick={() => setFilter(f.id)}>
              {f.label} <span className="count">{counts[f.id]}</span>
            </button>
          ))}
        </div>
        <SearchField value={query} onChange={setQuery} placeholder="Search BL, EST, exit, cheque no., agent…" />
      </div>

      {chequeHits.length > 0 && (
        <div className="cheque-hits" role="status">
          <strong>Cheque {query.trim()}</strong>
          <ul>
            {chequeHits.map((s) => (
              <li key={s.row}>
                <button className="link-btn" onClick={() => onOpen(s)}>
                  ID <span className="mono">{s.exitNo || `row ${s.row}`}</span>
                </button>
                <span className="muted">
                  {[s.date && formatDate(String(s.date).slice(0, 10)), s.consignee, s.chequeAmount !== null && s.chequeAmount !== undefined ? formatAmount(s.chequeAmount) : "", s.refundStatus ? `Refund ${s.refundStatus.toLowerCase()}` : "Refund pending"].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <ShipmentTable rows={rows} columns={COLUMNS} onOpen={onOpen} empty={shipments ? "No shipments match." : "Loading…"} />
      <p className="hint muted">Select a row to update the cheque amount, cheque issue date, telex, payment or refund status. Rows marked released or received leave the pending tabs.</p>
    </section>
  );
}
