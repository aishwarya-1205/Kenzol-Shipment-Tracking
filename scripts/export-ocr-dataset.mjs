// Builds the scanner's evaluation and training set: every scanned document that was saved to a
// register row, with that row's values as the right answers (a person reviewed them before saving).
//
//   node scripts/export-ocr-dataset.mjs [input/ocr-dataset]
//
// Needs wrangler signed in (for D1) and gcloud signed in (for the documents bucket). Writes
// <folder>/labels.json and downloads the files missing from <folder>/docs. input/ is not committed:
// these are customer documents.
//
// Each document is in "test" or "train" by the first character of its id (a SHA-256), so a quarter
// is held out and a document never moves between the two as the set grows. Only train documents
// may be used for training; test documents measure the result (scanner/evaluate.py --split test).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const folder = process.argv[2] || "input/ocr-dataset";
const bucket = "kenzol-documents-745294756799";
const COLUMNS = ["Exit No", "Date", "TYPE", "CONSIGNEE NAME", "Container No", "NO. OF CONTAINERS", "point of loading", "Destination", "CHEQUE NUMBER", "CHEQUE AMOUNT", "CHEQUE DATE"];

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, shell: process.platform === "win32" });
const query = (sql) => JSON.parse(run("npx", ["wrangler", "d1", "execute", "kenzol", "--remote", "--json", "--command", JSON.stringify(sql)]))[0].results;

const documents = query("SELECT id, object, filename, rownum FROM documents WHERE rownum IS NOT NULL");
const rows = new Map(query("SELECT rownum, data FROM rows").map((r) => [r.rownum, JSON.parse(r.data)]));

fs.mkdirSync(path.join(folder, "docs"), { recursive: true });
const labels = {};
for (const doc of documents) {
  const data = rows.get(doc.rownum);
  if (!data) continue; // the row was deleted since
  const byName = new Map(Object.entries(data).map(([k, v]) => [k.trim().toLowerCase(), v]));
  labels[doc.id] = {
    split: parseInt(doc.id[0], 16) < 4 ? "test" : "train",
    row: doc.rownum,
    filename: doc.filename,
    values: Object.fromEntries(COLUMNS.map((c) => [c, byName.get(c.toLowerCase()) ?? null])),
  };
  const target = path.join(folder, "docs", doc.id + path.extname(doc.object));
  if (!fs.existsSync(target)) run("gcloud", ["storage", "cp", `gs://${bucket}/${doc.object}`, target]);
}
fs.writeFileSync(path.join(folder, "labels.json"), JSON.stringify(labels, null, 1));
const test = Object.values(labels).filter((l) => l.split === "test").length;
console.log(`${Object.keys(labels).length} labelled documents (${test} test, ${Object.keys(labels).length - test} train) in ${folder}`);
