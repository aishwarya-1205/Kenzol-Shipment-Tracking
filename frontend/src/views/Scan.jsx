import { useEffect, useRef, useState } from "react";
import { FileArrowUp } from "@phosphor-icons/react";
import { Notice } from "../components.jsx";
import { apiRequest, formatDate } from "../lib.js";
import { ScanLoader } from "../Animations.jsx";
import { DocumentsView } from "./Documents.jsx";

const BLANK = /^(N\/?A|NIL|NONE|-+|TBA|TBC)?$/i;
const ACCEPT = ".pdf,.png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp";

const asText = (value) => (value === null || value === undefined ? "" : String(value).trim());
const isBlank = (value) => BLANK.test(asText(value));

// Register dates may carry a time, and amounts may be stored as 18200 or "18200.00".
function sameValue(a, b) {
  const [x, y] = [asText(a), asText(b)];
  if (x === y || x.toUpperCase() === y.toUpperCase()) return true;
  if (/^\d{4}-\d{2}-\d{2}/.test(x) && x.slice(0, 10) === y.slice(0, 10)) return true;
  return x !== "" && y !== "" && Number(x) === Number(y);
}

// Blank register cells are filled by default. Replacing an existing value is always opt-in.
function initialReview(result) {
  const current = result.existing?.data || {};
  const values = {};
  const selected = {};
  for (const [column, field] of Object.entries(result.fields)) {
    values[column] = asText(field.value);
    selected[column] = values[column] !== "" && isBlank(current[column]);
  }
  return { values, selected };
}

export function ScanView({ onSaved, onOpenRegister, sub, onSub, version, onOpenRow }) {
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [values, setValues] = useState({});
  const [selected, setSelected] = useState({});
  const [notice, setNotice] = useState(null);
  const [agents, setAgents] = useState([]);
  const [copyVoyage, setCopyVoyage] = useState(true);

  useEffect(() => { apiRequest("/api/agents").then((data) => setAgents(data.agents.filter((a) => a.active))).catch(() => {}); }, []);

  async function scan(file) {
    if (!file || scanning) return;
    setScanning(true);
    setNotice(null);
    setResult(null);
    try {
      const body = new FormData();
      body.append("file", file);
      const payload = await apiRequest("/api/scan", { method: "POST", body });
      const review = initialReview(payload);
      setResult(payload);
      setValues(review.values);
      setSelected(review.selected);
      setCopyVoyage(true);
    } catch (err) {
      setNotice({ type: "error", title: "The document was not scanned", text: err.message });
    } finally {
      setScanning(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function edit(column, value) {
    setValues((prev) => ({ ...prev, [column]: value }));
    setSelected((prev) => ({ ...prev, [column]: value.trim() !== "" }));
  }

  const existing = result?.existing;
  const linked = result?.linked;
  const exitNo = asText(values["Exit No"]);
  const toSave = Object.keys(values).filter((column) => selected[column] && asText(values[column]) && !(existing && sameValue(values[column], existing.data[column])));

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      const payload = await apiRequest("/api/scan/save", {
        method: "POST",
        body: JSON.stringify({
          exitNo,
          values: Object.fromEntries(toSave.map((column) => [column, values[column]])),
          // The server re-checks the match with these, and refuses if the target row has changed.
          containers: values["Container No"] ?? "",
          date: values["Date"] ?? "",
          expectRow: existing?.rownum ?? null,
          copyFrom: linked && copyVoyage ? linked.rownum : null,
          documentId: result.documentId ?? null
        })
      });
      setNotice({
        type: "success",
        title: payload.action === "created" ? `Added to the register as row ${payload.row}` : `Register row ${payload.row} updated`,
        text: payload.fieldsUpdated.join(", ")
      });
      setResult(null);
      await onSaved();
    } catch (err) {
      setNotice({ type: "error", title: "The register was not updated", text: err.message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>{sub === "documents" ? "Scanned documents" : "Scan document"}</h1>
          <p className="muted">
            {sub === "documents"
              ? "Every document read here, filed by the month it was scanned."
              : "Upload a scanned customs declaration and deposit receipt, check the values, then save them to the register."}
          </p>
        </div>
        <div className="tabs" role="tablist" aria-label="Scan">
          <button role="tab" aria-selected={sub !== "documents"} className={sub !== "documents" ? "on" : ""} onClick={() => onSub("")}>Scan</button>
          <button role="tab" aria-selected={sub === "documents"} className={sub === "documents" ? "on" : ""} onClick={() => onSub("documents")}>Documents</button>
        </div>
      </header>

      {sub === "documents" ? <DocumentsView version={version} onOpenRow={onOpenRow} /> : (<>

      <div
        className={`scan-drop ${over ? "is-over" : ""}`}
        onDragOver={(event) => { event.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => { event.preventDefault(); setOver(false); scan(event.dataTransfer.files[0]); }}
      >
        {scanning ? (
          <ScanLoader />
        ) : (
          <>
            <FileArrowUp size={28} />
            <strong>Drop a PDF or image here</strong>
            <span>PDF, PNG, JPG, TIFF, BMP or WEBP, up to 20 MB</span>
            <button className="btn" onClick={() => inputRef.current?.click()}>Choose file</button>
          </>
        )}
        <input ref={inputRef} type="file" accept={ACCEPT} hidden aria-label="Choose a document to scan" onChange={(event) => scan(event.target.files[0])} />
      </div>

      <Notice notice={notice} onDismiss={() => setNotice(null)}>
        {notice?.type === "success" && <button className="link-btn" onClick={onOpenRegister}>Open register</button>}
      </Notice>

      {result && (
        <div className="scan-review">
          <p className="muted">
            {result.filename}, {result.pages} {result.pages === 1 ? "page" : "pages"}.{" "}
            {!existing && "No register row has this Exit No or these containers, so saving adds a new row."}
            {existing?.how === "exit" && `Exit No already in the register at row ${existing.rownum}. Tick a value to replace what is there.`}
            {existing?.how === "container" && `Row ${existing.rownum} has the same containers and no Exit No yet, so this document is saved there, with its Exit No. Tick a value to replace what is there.`}
          </p>
          {linked && (
            <label className="check scan-link">
              <input type="checkbox" checked={copyVoyage} onChange={(event) => setCopyVoyage(event.target.checked)} />
              <span>
                Take the voyage from row {linked.rownum}{linked.exitNo ? ` (Exit ${linked.exitNo})` : ""}, which shares{" "}
                {linked.shared.length === 1 ? "container" : `${linked.shared.length} containers`} <span className="mono">{linked.shared.join(", ")}</span>:{" "}
                {Object.entries(linked.values).map(([column, value]) => `${column} ${/ET[AD]$/.test(column) ? formatDate(String(value).slice(0, 10)) : value}`).join(" · ")}
                <small className="muted"> Only fills columns that are blank; the ETA keeps this exit in the arrival reminders.</small>
              </span>
            </label>
          )}
          <div className="table-wrap">
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Column</th>
                    <th>From document</th>
                    {existing && <th>In register now</th>}
                    <th>Save</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(result.fields).map(([column, field]) => {
                    const current = existing?.data[column];
                    const matches = existing && asText(values[column]) !== "" && sameValue(values[column], current);
                    return (
                      <tr key={column}>
                        <td className="scan-col">{column}</td>
                        <td>
                          {column === "Agent Name" ? (
                            <select className="input" aria-label={column} value={values[column] ?? ""} onChange={(event) => edit(column, event.target.value)}>
                              <option value="">Not on this document</option>
                              {agents.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}
                            </select>
                          ) : (
                            <input
                              className="input"
                              aria-label={column}
                              value={values[column] ?? ""}
                              placeholder="Not on this document"
                              onChange={(event) => edit(column, event.target.value)}
                            />
                          )}
                          {field.note && <span className="scan-note">{field.note}</span>}
                        </td>
                        {existing && <td className="scan-current">{asText(current) || <span className="muted">Blank</span>}</td>}
                        <td>
                          {matches ? <span className="muted">Same</span> : (
                            <input
                              type="checkbox"
                              aria-label={`Save ${column}`}
                              checked={Boolean(selected[column])}
                              disabled={!asText(values[column]) || column === "Exit No"}
                              onChange={(event) => setSelected((prev) => ({ ...prev, [column]: event.target.checked }))}
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <div className="scan-actions">
            <span className="muted">
              {exitNo
                ? `${toSave.length} ${toSave.length === 1 ? "value" : "values"}${linked && copyVoyage ? ` and the voyage from row ${linked.rownum}` : ""} will be saved.`
                : "Enter the Exit No to save this document."}
            </span>
            <button className="btn btn-primary" disabled={saving || !exitNo || (!toSave.length && !(linked && copyVoyage))} onClick={save}>
              {saving ? "Saving…" : "Save to register"}
            </button>
          </div>
          <details className="scan-raw">
            <summary>All text read from the document</summary>
            <pre>{result.text}</pre>
          </details>
        </div>
      )}
      </>)}
    </section>
  );
}
