import { useEffect, useRef, useState } from "react";
import { FileArrowUp, PencilSimple } from "@phosphor-icons/react";
import { Notice } from "../components.jsx";
import { apiRequest, formatDate } from "../lib.js";
import { ScanLoader } from "../Animations.jsx";
import { DocumentsView } from "./Documents.jsx";

// The scanner sleeps when unused and takes about a minute to start. A scan sent to it asleep ran
// too long and failed, so it is woken first: when this page opens, and again before each upload
// unless it answered recently (Cloud Run keeps it up for some minutes after the last request).
const AWAKE_FOR_MS = 5 * 60 * 1000;
const WAKE_ATTEMPTS = 4; // each attempt waits up to 70 s on the server
let awakeAt = 0;
let waking = null;

function wakeScanner() {
  if (Date.now() - awakeAt < AWAKE_FOR_MS) return Promise.resolve(true);
  if (!waking) {
    waking = (async () => {
      for (let attempt = 0; attempt < WAKE_ATTEMPTS; attempt++) {
        try {
          const { ready } = await apiRequest("/api/scan/ready");
          if (ready) { awakeAt = Date.now(); return true; }
        } catch {
          // A failed check is retried like a slow one.
        }
      }
      return false;
    })().finally(() => { waking = null; });
  }
  return waking;
}

const BLANK = /^(N\/?A|NIL|NONE|-+|TBA|TBC)?$/i;
const ACCEPT = ".pdf,.png,.jpg,.jpeg,.tif,.tiff,.bmp,.webp";

// The register columns a scan fills, in the scanner's order; manual entry offers the same ones.
const COLUMNS = [
  "EST NUMBER", "Date", "Exit No", "TYPE", "CHEQUE NUMBER", "CONSIGNEE NAME", "Container No",
  "point of loading", "Destination", "Agent Name", "Shipping Line", "NO. OF CONTAINERS",
  "VESSEL ETD", "VESSEL ETA", "BL NUMBER", "CHEQUE AMOUNT", "CHEQUE DATE"
];
const DATE_COLUMNS = new Set(["Date", "VESSEL ETD", "VESSEL ETA", "CHEQUE DATE"]);
// An order's "Upload export declaration" button opens this page with the order's EST number.
const withEst = (values, est) => (est ? { ...values, "EST NUMBER": est } : values);
const NUMBER_COLUMNS = new Set(["NO. OF CONTAINERS", "CHEQUE AMOUNT"]);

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

export function ScanView({ onSaved, onOpenRegister, sub, onSub, version, onOpenRow, presetEst = "", presetDispatch = null, onPresetUsed }) {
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

  const [wakingUp, setWakingUp] = useState(false);

  useEffect(() => { apiRequest("/api/agents").then((data) => setAgents(data.agents.filter((a) => a.active))).catch(() => {}); }, []);
  // Start the scanner while the person picks a file.
  useEffect(() => { if (sub !== "documents") wakeScanner(); }, [sub]);

  async function scan(file) {
    if (!file || scanning) return;
    setScanning(true);
    setNotice(null);
    setResult(null);
    try {
      if (Date.now() - awakeAt >= AWAKE_FOR_MS) {
        setWakingUp(true);
        const ready = await wakeScanner();
        setWakingUp(false);
        if (!ready) throw new Error("The scanner did not start. Wait a minute and try again.");
      }
      const body = new FormData();
      body.append("file", file);
      const payload = await apiRequest("/api/scan", { method: "POST", body });
      awakeAt = Date.now();
      const review = initialReview(payload);
      // Kept so the scan's own match comes back if an EST typed meanwhile is cleared again.
      setResult({ ...payload, scanMatch: { existing: payload.existing, linked: payload.linked, sameEst: payload.sameEst } });
      setValues(withEst(review.values, presetEst));
      setSelected(presetEst ? { ...review.selected, "EST NUMBER": true } : review.selected);
      setCopyVoyage(true);
    } catch (err) {
      setNotice({ type: "error", title: "The document was not scanned", text: err.message });
    } finally {
      setScanning(false);
      setWakingUp(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function enterManually() {
    setNotice(null);
    setResult({
      manual: true,
      isDeclaration: true,
      fields: Object.fromEntries(COLUMNS.map((column) => [column, { value: null, note: "" }])),
      existing: null,
      linked: null
    });
    setValues(withEst(Object.fromEntries(COLUMNS.map((column) => [column, ""])), presetEst));
    setSelected(presetEst ? { "EST NUMBER": true } : {});
    setCopyVoyage(true);
  }

  // A typed Exit No (or containers and date) may already be in the register: look it up as the
  // person types, so the review shows the current row just as it does after a scan. An EST number
  // typed on a scanned document finds its order the same way, so the declaration joins that row.
  const manual = Boolean(result?.manual);
  const typedEst = asText(values["EST NUMBER"]);
  const matchKey = manual || typedEst ? JSON.stringify([asText(values["Exit No"]), asText(values["Container No"]), asText(values["Date"]), typedEst]) : "";
  useEffect(() => {
    if (!matchKey) {
      setResult((prev) => (prev && !prev.manual && prev.scanMatch ? { ...prev, existing: prev.scanMatch.existing, linked: prev.scanMatch.linked, sameEst: prev.scanMatch.sameEst } : prev));
      return undefined;
    }
    const [exitNo, containers, date, est] = JSON.parse(matchKey);
    if (!exitNo && !containers && !est) {
      setResult((prev) => (prev ? { ...prev, existing: null, linked: null, sameEst: [] } : prev));
      return undefined;
    }
    let live = true;
    const timer = setTimeout(() => {
      apiRequest("/api/scan/match", { method: "POST", body: JSON.stringify({ exitNo, containers, date, est, dispatchRow: presetDispatch?.row ?? null }) })
        .then((match) => { if (live) setResult((prev) => (prev ? { ...prev, existing: match.existing, linked: match.linked, sameEst: match.sameEst } : prev)); })
        .catch(() => {});
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [matchKey]);

  function edit(column, value) {
    setValues((prev) => ({ ...prev, [column]: value }));
    setSelected((prev) => ({ ...prev, [column]: value.trim() !== "" }));
  }

  // Carrier tracking by container number: fills the voyage columns that are still blank here.
  const [lookup, setLookup] = useState(null); // { busy } | { found } | { error }
  useEffect(() => setLookup(null), [result?.documentId, result?.manual]);
  const firstContainer = (asText(values["Container No"]).toUpperCase().replace(/\s+/g, "").match(/[A-Z]{3}[UJZ]\d{7}/) || [])[0];

  async function lookUpVoyage() {
    if (!firstContainer) return;
    setLookup({ busy: true });
    try {
      const found = await apiRequest(`/api/track/container?number=${encodeURIComponent(firstContainer)}`);
      const fill = { "BL NUMBER": found.bl, "Shipping Line": found.shippingLine, "VESSEL ETD": found.etd, "VESSEL ETA": found.eta };
      const filled = Object.entries(fill).filter(([column, value]) => value && !asText(values[column]));
      setValues((prev) => ({ ...prev, ...Object.fromEntries(filled) }));
      setSelected((prev) => ({ ...prev, ...Object.fromEntries(filled.map(([column]) => [column, isBlank(result?.existing?.data?.[column])])) }));
      setLookup({ found, filled: filled.map(([column]) => column) });
    } catch (err) {
      setLookup({ error: err.message });
    }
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
          est: values["EST NUMBER"] ?? "",
          dispatchRow: presetDispatch?.row ?? null,
          expectRow: existing?.rownum ?? null,
          copyFrom: linked && copyVoyage ? linked.rownum : null,
          documentId: result.documentId ?? null,
          manual
        })
      });
      setNotice({
        type: "success",
        title: payload.action === "created" ? `Added to the register as row ${payload.row}` : `Register row ${payload.row} updated`,
        text: payload.fieldsUpdated.join(", ")
      });
      setResult(null);
      onPresetUsed?.();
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

      {presetEst && !result && (
        <p className="muted">
          <strong>Export declaration for EST {presetEst}{presetDispatch?.several ? `, dispatch ${presetDispatch.n}` : ""}.</strong> Scan or enter it: the EST number is filled in, and saving adds it to that order.{" "}
          <button className="link-btn" onClick={() => onPresetUsed?.()}>Not for this order</button>
        </p>
      )}

      <div
        className={`scan-drop ${over ? "is-over" : ""}`}
        onDragOver={(event) => { event.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => { event.preventDefault(); setOver(false); scan(event.dataTransfer.files[0]); }}
      >
        {scanning ? (
          <ScanLoader waking={wakingUp} />
        ) : (
          <>
            <FileArrowUp size={28} />
            <strong>Drop a PDF or image here</strong>
            <span>PDF, PNG, JPG, TIFF, BMP or WEBP, up to 20 MB</span>
            <div className="scan-drop-actions">
              <button className="btn" onClick={() => inputRef.current?.click()}>Choose file</button>
              <button className="btn" onClick={enterManually}><PencilSimple size={14} /> Enter manually</button>
            </div>
          </>
        )}
        <input ref={inputRef} type="file" accept={ACCEPT} hidden aria-label="Choose a document to scan" onChange={(event) => scan(event.target.files[0])} />
      </div>

      <Notice notice={notice} onDismiss={() => setNotice(null)}>
        {notice?.type === "success" && <button className="link-btn" onClick={onOpenRegister}>Open register</button>}
      </Notice>

      {result && !result.isDeclaration && (
        <Notice notice={{ type: "error", title: "This is not a customs declaration", text: `${result.filename} has none of the declaration's labels, so nothing was read and the file was not kept. Check that the right file was chosen.` }} onDismiss={() => setResult(null)} />
      )}
      {result?.isDeclaration && (
        <div className="scan-review">
          <p className="muted">
            {manual ? "Entered by hand. Type the Exit No first: if it is already in the register, that row is shown beside your values." : <>{result.filename}, {result.pages} {result.pages === 1 ? "page" : "pages"}.</>}{" "}
            {!existing && (!manual || exitNo) && "No register row has this Exit No or these containers, so saving adds a new row."}
            {existing?.how === "exit" && `Exit No already in the register at row ${existing.rownum}. Tick a value to replace what is there.`}
            {existing?.how === "est" && `Row ${existing.rownum} is the ${presetDispatch?.several ? `order's dispatch ${presetDispatch.n}` : "order"} with this EST number and no export declaration yet, so this document is saved there, with its Exit No. Tick a value to replace what is there.`}
            {existing?.how === "container" && `Row ${existing.rownum} has the same containers and no Exit No yet, so this document is saved there, with its Exit No. Tick a value to replace what is there.`}
          </p>
          {!existing && result.sameEst?.length > 0 && (
            <p className="muted">
              EST {typedEst} already has {result.sameEst.length === 1 ? "an export" : `${result.sameEst.length} exports`} ({result.sameEst.map((r) => `Exit ${r.exitNo}, row ${r.rownum}`).join("; ")}). This one is saved as another row under the same EST.
            </p>
          )}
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
                              <option value="">{manual ? "None" : "Not on this document"}</option>
                              {agents.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}
                            </select>
                          ) : (
                            <input
                              className="input"
                              aria-label={column}
                              type={manual && DATE_COLUMNS.has(column) ? "date" : "text"}
                              inputMode={manual && NUMBER_COLUMNS.has(column) ? "decimal" : undefined}
                              value={values[column] ?? ""}
                              placeholder={manual ? "" : "Not on this document"}
                              onChange={(event) => edit(column, event.target.value)}
                            />
                          )}
                          {field.note && <span className="scan-note">{field.note}</span>}
                          {column === "Container No" && firstContainer && (
                            <span className="scan-lookup">
                              <button type="button" className="btn btn-sm" disabled={lookup?.busy} onClick={lookUpVoyage}>
                                {lookup?.busy ? "Looking up…" : `Look up voyage of ${firstContainer}`}
                              </button>
                              {lookup?.found && (
                                <span className="muted">
                                  {[lookup.found.shippingLine, lookup.found.vessel && `vessel ${lookup.found.vessel}`, lookup.found.etd && `ETD ${formatDate(lookup.found.etd)}`, lookup.found.eta && `ETA ${formatDate(lookup.found.eta)}`, lookup.found.bl ? `BL ${lookup.found.bl}` : "the carrier gave no BL for this container"].filter(Boolean).join(" · ")}.
                                  {" "}{lookup.filled.length ? `Filled: ${lookup.filled.join(", ")}.` : "Nothing blank to fill."}
                                </span>
                              )}
                              {lookup?.error && <span className="scan-note">{lookup.error}</span>}
                            </span>
                          )}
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
            <div className="scan-save">
              {manual && <button className="btn" disabled={saving} onClick={() => setResult(null)}>Cancel</button>}
              <button className="btn btn-primary" disabled={saving || !exitNo || (!toSave.length && !(linked && copyVoyage))} onClick={save}>
                {saving ? "Saving…" : "Save to register"}
              </button>
            </div>
          </div>
          {!manual && (
            <details className="scan-raw">
              <summary>All text read from the document</summary>
              <pre>{result.text}</pre>
            </details>
          )}
        </div>
      )}
      </>)}
    </section>
  );
}
