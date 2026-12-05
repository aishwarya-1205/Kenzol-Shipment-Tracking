import { useEffect, useMemo, useState } from "react";
import { X } from "@phosphor-icons/react";
import { CARRIERS, apiRequest } from "./lib.js";
import { Spinner } from "./components.jsx";

const TYPES = ["EXPORT", "IMPORT", "TRANSIT", "LOCAL", "INTERNAL TRANSFER"];
const SHIPPING_LINES = CARRIERS.filter((c) => c.value).map((c) => c.value);

const FIELDS = [
  { column: "Exit No", label: "Exit no.", mono: true },
  { column: "BL NUMBER", label: "BL number", mono: true },
  { column: "Date", label: "Date", kind: "date" },
  { column: "TYPE", label: "Type", kind: "type" },
  { column: "EST NUMBER", label: "EST no." },
  { column: "CONSIGNEE NAME", label: "Consignee", wide: true },
  { column: "Agent Name", label: "Agent", kind: "agent" },
  { column: "Shipping Line", label: "Shipping line", kind: "line" },
  { column: "point of loading", label: "Loading point" },
  { column: "Destination", label: "Destination" },
  { column: "Container No", label: "Container numbers", wide: true, mono: true },
  { column: "NO. OF CONTAINERS", label: "No. of containers", numeric: true },
  { column: "VESSEL ETD", label: "Vessel ETD", kind: "date" },
  { column: "VESSEL ETA", label: "Vessel ETA", kind: "date" },
  { column: "CHEQUE NUMBER", label: "Cheque no." },
  { column: "CHEQUE AMOUNT", label: "Cheque amount", numeric: true },
  { column: "CHEQUE DATE", label: "Cheque date", kind: "date" }
];

// A date input can only hold a real date, so old text like "N/A" shows blank and is left
// untouched unless someone picks a date.
function toInput(field, value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (field.kind !== "date") return text;
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
}

export function EntryForm({ row, onClose, onSaved, canEditEst }) {
  const editing = row !== null && row !== undefined;
  const [agents, setAgents] = useState([]);
  const [original, setOriginal] = useState(null);
  const [values, setValues] = useState({});
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [duplicates, setDuplicates] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiRequest("/api/agents").then((data) => setAgents(data.agents)).catch((err) => setLoadError(err.message));
    if (!editing) {
      setOriginal({});
      return;
    }
    apiRequest(`/api/register/row?row=${row}`)
      .then((data) => {
        setOriginal(data.values);
        setValues(Object.fromEntries(FIELDS.map((f) => [f.column, toInput(f, data.values[f.column])])));
      })
      .catch((err) => setLoadError(err.message));
  }, [editing, row]);

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const changed = useMemo(() => {
    if (!original) return {};
    const out = {};
    for (const field of FIELDS) {
      const now = (values[field.column] ?? "").trim();
      if (now !== toInput(field, original[field.column]).trim()) out[field.column] = now;
    }
    return out;
  }, [values, original]);
  const dirty = Object.keys(changed).length > 0;

  // An agent or type already on the row stays selectable even if it is not on the list.
  const currentAgent = values["Agent Name"] || "";
  const activeAgents = agents.filter((a) => a.active).map((a) => a.name);
  const agentOptions = currentAgent && !activeAgents.some((name) => name.toUpperCase() === currentAgent.toUpperCase()) ? [currentAgent, ...activeAgents] : activeAgents;
  const currentType = values.TYPE || "";
  const typeOptions = currentType && !TYPES.includes(currentType) ? [currentType, ...TYPES] : TYPES;

  function set(column, value) {
    setValues((prev) => ({ ...prev, [column]: value }));
    if (column === "Exit No" || column === "CHEQUE NUMBER") setDuplicates([]);
    setError("");
  }

  async function save(allowDuplicate) {
    setSaving(true);
    setError("");
    try {
      const body = editing
        ? { row, values: changed, original: Object.fromEntries(Object.keys(changed).map((c) => [c, original[c] ?? null])), allowDuplicate }
        : { values: changed, allowDuplicate };
      const payload = await apiRequest(editing ? "/api/register/update" : "/api/register/create", { method: "POST", body: JSON.stringify(body) });
      await onSaved(payload.row, editing);
    } catch (err) {
      if (err.payload?.duplicates) setDuplicates(err.payload.duplicates);
      else setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <div className="modal modal-lg" role="dialog" aria-modal="true" aria-labelledby="entry-title">
        <header className="modal-head">
          <div>
            <h2 id="entry-title">{editing ? `Edit row ${row}` : "Add new entry"}</h2>
            <p className="muted">{editing ? "Only the values you change are saved." : "Enter an Exit no. or a BL number, and anything else you have."}</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>

        {loadError && <p className="form-error">{loadError}</p>}
        {!original && !loadError && <p className="loading modal-body"><Spinner /> Loading…</p>}
        {original && (
          <form className="modal-body" id="entry-form" onSubmit={(event) => { event.preventDefault(); if (dirty) save(false); }}>
            <div className="entry-grid">
              {FIELDS.map((field) => {
                const value = values[field.column] ?? "";
                // Only Sales sets the EST number: it starts an order (see the Orders page).
                const locked = field.column === "EST NUMBER" && !canEditEst;
                const common = { value, onChange: (event) => set(field.column, event.target.value), disabled: locked, title: locked ? "Only Sales can set the EST number" : undefined };
                return (
                  <label key={field.column} className={`form-field ${field.wide ? "is-wide" : ""}`}>
                    <span>{field.label}</span>
                    {field.kind === "agent" ? (
                      <select {...common}>
                        <option value="">No agent</option>
                        {agentOptions.map((name) => <option key={name} value={name}>{name}</option>)}
                      </select>
                    ) : field.kind === "type" ? (
                      <select {...common}>
                        <option value="">Not set</option>
                        {typeOptions.map((type) => <option key={type} value={type}>{type}</option>)}
                      </select>
                    ) : (
                      <input
                        {...common}
                        type={field.kind === "date" ? "date" : "text"}
                        className={field.mono ? "mono" : ""}
                        inputMode={field.numeric ? "decimal" : undefined}
                        list={field.kind === "line" ? "entry-lines" : undefined}
                        autoComplete="off"
                      />
                    )}
                  </label>
                );
              })}
            </div>
            <datalist id="entry-lines">{SHIPPING_LINES.map((line) => <option key={line} value={line} />)}</datalist>
          </form>
        )}

        {duplicates.length > 0 && (
          <div className="entry-duplicates" role="alert">
            <strong>This looks like a duplicate</strong>
            <ul>
              {duplicates.slice(0, 5).map((d) => <li key={d.row}>Row {d.row}: same {d.matched.join(" and ")} ({d.label})</li>)}
            </ul>
            {duplicates.length > 5 && <small className="muted">and {duplicates.length - 5} more</small>}
          </div>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}

        <footer className="modal-foot modal-foot-end">
          <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
          {duplicates.length > 0 ? (
            <button className="btn btn-danger" onClick={() => save(true)} disabled={saving}>{saving && <Spinner />} Save anyway</button>
          ) : (
            <button type="submit" form="entry-form" className="btn btn-primary" disabled={saving || !dirty}>{saving && <Spinner />} {editing ? "Save changes" : "Add entry"}</button>
          )}
        </footer>
      </div>
    </div>
  );
}
