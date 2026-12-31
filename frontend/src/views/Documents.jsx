import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { ArrowSquareOut, DownloadSimple, FileImage, FilePdf, Folder, FolderOpen, Tray } from "@phosphor-icons/react";
import { Notice, SearchField } from "../components.jsx";
import { apiRequest, formatDate, timeAgo } from "../lib.js";
import { ShipLoader } from "../Animations.jsx";

const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "Asia/Dubai" });
const monthKey = (iso) => iso.slice(0, 7); // scanned_at is UTC; a month boundary is close enough here

function fileSize(bytes) {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const fileUrl = (doc, download = false) => `/api/documents/file?id=${doc.id}${download ? "&download=1" : ""}`;

/* Folders by the month a document was scanned, plus one for documents not yet saved to the register. */
export function DocumentsView({ version, onOpenRow }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [folder, setFolder] = useState("all");
  const [query, setQuery] = useState("");
  const needle = useDeferredValue(query.trim().toLowerCase());

  const load = useCallback(async () => {
    try {
      setData(await apiRequest("/api/documents"));
      setError("");
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => { load(); }, [load, version]);

  const documents = data?.documents || [];
  const folders = useMemo(() => {
    const byMonth = new Map();
    for (const doc of documents) {
      const key = monthKey(doc.scannedAt);
      byMonth.set(key, (byMonth.get(key) || 0) + 1);
    }
    return [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([key, count]) => ({
      id: key,
      label: MONTH.format(new Date(`${key}-15T00:00:00Z`)),
      count
    }));
  }, [documents]);
  const unsaved = documents.filter((doc) => doc.rownum === null).length;

  const shown = documents.filter((doc) => {
    if (folder === "unsaved" && doc.rownum !== null) return false;
    if (folder !== "all" && folder !== "unsaved" && monthKey(doc.scannedAt) !== folder) return false;
    if (!needle) return true;
    return [doc.filename, doc.exitNo, doc.est && `EST ${doc.est}`, doc.cheque && `cheque ${doc.cheque}`, doc.scannedBy, doc.rownum ? `row ${doc.rownum}` : ""].join(" ").toLowerCase().includes(needle);
  });

  const folderList = [
    { id: "all", label: "All documents", count: documents.length, icon: Tray },
    ...folders.map((f) => ({ ...f, icon: folder === f.id ? FolderOpen : Folder })),
    ...(unsaved ? [{ id: "unsaved", label: "Not saved to the register", count: unsaved, icon: Folder }] : [])
  ];

  if (error && !data) return <Notice notice={{ type: "error", title: "Could not load the documents", text: error }} onDismiss={load} />;
  if (!data) return <ShipLoader size="sm" label="Opening the document folders…" />;

  return (
    <div className="docs">
      {!data.viewable && documents.length > 0 && (
        <p className="hint muted">Opening documents is not set up yet: the website still needs its Cloud Storage key (GCS_SIGNER_KEY). The list is kept in the meantime.</p>
      )}
      <div className="docs-layout">
        <nav className="docs-folders" aria-label="Folders">
          {folderList.map(({ id, label, count, icon: Icon }) => (
            <button key={id} className={`docs-folder ${folder === id ? "on" : ""}`} onClick={() => setFolder(id)} aria-current={folder === id ? "true" : undefined}>
              <Icon size={18} weight={folder === id ? "fill" : "regular"} />
              <span>{label}</span>
              <span className="count">{count}</span>
            </button>
          ))}
        </nav>

        <div className="docs-main">
          <div className="toolbar">
            <SearchField value={query} onChange={setQuery} placeholder="Search EST, Exit No, cheque no., file name…" label="Search documents" />
            <span className="muted">{shown.length} {shown.length === 1 ? "document" : "documents"}</span>
          </div>

          {documents.length === 0 ? (
            <div className="docs-empty">
              <FolderOpen size={40} />
              <strong>No scanned documents yet</strong>
              <span className="muted">Every document read on the Scan page is kept here, filed by month.</span>
            </div>
          ) : shown.length === 0 ? (
            <p className="empty">No documents match.</p>
          ) : (
            <ul className="docs-grid">
              {shown.map((doc) => {
                const pdf = doc.contentType === "application/pdf";
                const Icon = pdf ? FilePdf : FileImage;
                return (
                  <li key={doc.id} className="doc-card">
                    <a className="doc-open" href={data.viewable ? fileUrl(doc) : undefined} target="_blank" rel="noopener noreferrer" aria-disabled={!data.viewable} title={data.viewable ? `Open ${doc.filename}` : "Opening documents is not set up yet"}>
                      <Icon size={36} weight="duotone" className={pdf ? "doc-icon-pdf" : "doc-icon-img"} />
                      <span className="doc-name">{doc.filename}</span>
                    </a>
                    <div className="doc-meta">
                      {doc.exitNo && <span className="mono">{doc.exitNo}</span>}
                      {(doc.est || doc.cheque) && <span className="muted">{[doc.est && `EST ${doc.est}`, doc.cheque && `Cheque ${doc.cheque}`].filter(Boolean).join(" · ")}</span>}
                      <span className="muted" title={formatDate(doc.scannedAt.slice(0, 10))}>
                        {timeAgo(doc.scannedAt)} · {doc.scannedBy}
                      </span>
                      <span className="muted">{[doc.pages ? `${doc.pages} ${doc.pages === 1 ? "page" : "pages"}` : "", fileSize(doc.size)].filter(Boolean).join(" · ")}</span>
                    </div>
                    <div className="doc-actions">
                      {doc.rownum !== null
                        ? <button className="link-btn" onClick={() => onOpenRow(doc.rownum)}>Row {doc.rownum}</button>
                        : <span className="badge">Not saved</span>}
                      {data.viewable && (
                        <span className="doc-buttons">
                          <a className="icon-btn" href={fileUrl(doc)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${doc.filename}`} title="Open"><ArrowSquareOut size={15} /></a>
                          <a className="icon-btn" href={fileUrl(doc, true)} aria-label={`Download ${doc.filename}`} title="Download"><DownloadSimple size={15} /></a>
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
