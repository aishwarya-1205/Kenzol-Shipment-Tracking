// Cloudflare Worker port of backend/main.py (FastAPI).
// Excel workbook -> D1 tables `meta` and `rows` (see schema.sql).
import { zipSync, strToU8 } from "fflate";
import { DATE_COLUMNS, addDays, daysBetween, toIsoDate } from "../shared/dates.mjs";

export interface Env {
  DB: any; // D1 database
  ASSETS: any; // static frontend assets
  SAFECUBE_API?: string;
  MCL_SCAC?: string;
  APP_TIMEZONE?: string;
  SCANNER_URL?: string;
  SCANNER_API_KEY?: string;
  // Scanned documents live in this Cloud Storage bucket; GCS_SIGNER_KEY is the JSON key of a
  // read-only service account, used to sign short-lived links for viewing them.
  DOCUMENTS_BUCKET?: string;
  GCS_SIGNER_KEY?: string;
  BOOTSTRAP_ADMIN_PASSWORD?: string;
  PASSWORD_ITERATIONS?: string;
  // Rows dated before this day (YYYY-MM-DD) stay in the database but are not shown on the website.
  HIDE_BEFORE?: string;
}

const PROVIDER_URL = "https://api.sinay.ai/container-tracking/api/v2/shipment";
const SEALINES_URL = "https://api.sinay.ai/container-tracking/api/v2/sealines";

class HttpError extends Error {
  status: number;
  detail: string;
  extra: Record<string, unknown>;
  constructor(status: number, detail: string, extra: Record<string, unknown> = {}) {
    super(detail);
    this.status = status;
    this.detail = detail;
    this.extra = extra;
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

/* ------------------------------------------------------------------ */
/* Carriers                                                            */
/* ------------------------------------------------------------------ */

function carrierScac(env: Env): Record<string, string> {
  const map: Record<string, string> = {
    MSC: "MSCU",
    "Hapag-Lloyd": "HLCU",
    "CMA CGM": "CMDU",
    Maersk: "MAEU",
  };
  const mcl = (env.MCL_SCAC || "").trim();
  if (mcl) map["MCL"] = mcl.toUpperCase();
  return map;
}

const CARRIER_ALIASES: Record<string, string> = {
  msc: "MSC",
  "hapag-lloyd": "Hapag-Lloyd",
  "hapag lloyd": "Hapag-Lloyd",
  hapaglloyd: "Hapag-Lloyd",
  "cma cgm": "CMA CGM",
  cmacgm: "CMA CGM",
  maersk: "Maersk",
  mcl: "MCL",
};

/* ------------------------------------------------------------------ */
/* Provider response normalisation                                     */
/* ------------------------------------------------------------------ */

const isObj = (v: any) => v !== null && typeof v === "object" && !Array.isArray(v);

function cleanText(value: any, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") return value.trim() || fallback;
  return String(value);
}

function locationName(value: any): string {
  if (typeof value === "string") return value.trim();
  if (!isObj(value)) return "";
  return [cleanText(value.name), cleanText(value.state), cleanText(value.country)]
    .filter(Boolean)
    .join(", ");
}

function routeLocation(route: any, key: string): string {
  if (!isObj(route)) return "";
  const item = route[key];
  if (isObj(item)) return locationName(item.location) || locationName(item);
  return cleanText(item);
}

function parseEvent(event: any, containerNumber = ""): any {
  const loc = locationName(event.location) || locationName(event.facility);
  const vessel = event.vessel;
  const transport = isObj(vessel)
    ? cleanText(vessel.name)
    : cleanText(event.transportType || event.routeType);
  const eventDate = cleanText(event.date || event.eventDateTime || event.eventDate);
  return {
    id: [
      eventDate,
      cleanText(event.eventCode || event.status),
      cleanText(event.description),
      containerNumber,
    ].join("|"),
    title: cleanText(event.description || event.eventCode || event.status, "Shipment event"),
    location: loc,
    date: eventDate,
    time: "",
    transport,
    classifier: cleanText(event.eventCode || event.status),
    isActual: event.isActual ?? null,
    containerNumber,
    eventType: cleanText(event.eventType),
  };
}

function normalizeProviderResponse(data: any, requestedBl: string): any {
  const metadata = data.metadata || {};
  const route = data.route || {};

  const journey: string[] = (Array.isArray(data.locations) ? data.locations : [])
    .map(locationName)
    .filter(Boolean);
  const origin =
    journey[0] ||
    routeLocation(route, "prepol") ||
    routeLocation(route, "prePol") ||
    routeLocation(route, "pol");
  const destination =
    journey[journey.length - 1] ||
    routeLocation(route, "postpod") ||
    routeLocation(route, "postPod") ||
    routeLocation(route, "pod");

  const containers: any[] = [];
  const allEvents: any[] = [];
  for (const container of Array.isArray(data.containers) ? data.containers : []) {
    if (!isObj(container)) continue;
    const number = cleanText(container.number || container.containerNumber);
    containers.push({
      containerNumber: number,
      isoCode: cleanText(container.isoCode),
      sizeType: cleanText(container.sizeType),
      status: cleanText(container.status),
    });
    for (const ev of Array.isArray(container.events) ? container.events : []) {
      if (isObj(ev)) allEvents.push(parseEvent(ev, number));
    }
  }
  for (const ev of Array.isArray(data.events) ? data.events : []) {
    if (isObj(ev)) allEvents.push(parseEvent(ev));
  }

  const seen = new Set<string>();
  const events: any[] = [];
  for (const ev of allEvents) {
    const fp = [ev.id, ev.title, ev.location, ev.date, ev.containerNumber].join("\u0000");
    if (!seen.has(fp)) {
      seen.add(fp);
      events.push(ev);
    }
  }
  // Dates carry different UTC offsets, so compare instants rather than strings.
  const when = (ev: any) => {
    const t = Date.parse(cleanText(ev.date));
    return Number.isNaN(t) ? Infinity : t;
  };
  events.sort((a, b) => when(a) - when(b));

  const statusCode = cleanText(metadata.shippingStatus, "UNKNOWN");
  const statusLabels: Record<string, string> = {
    PLANNED: "Planned",
    IN_TRANSIT: "In transit",
    DELIVERED: "Delivered",
    UNKNOWN: "Status unavailable",
  };
  const status =
    statusLabels[statusCode.toUpperCase()] ??
    statusCode.replace(/_/g, " ").replace(/\b\w+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

  // route.pod.date is an estimate until the carrier reports it as actual.
  let eta = "";
  let etaActual = false;
  const pod = isObj(route) ? route.pod : null;
  if (isObj(pod)) {
    eta = cleanText(pod.eta || pod.estimatedArrival || pod.estimatedDate || pod.date);
    etaActual = pod.actual === true;
  }

  return {
    shipmentNumber: cleanText(metadata.shipmentNumber, requestedBl),
    carrier: cleanText(metadata.sealineName || metadata.sealine, "Carrier not identified"),
    status,
    statusCode,
    origin: origin || "Not provided by carrier",
    destination: destination || "Not provided by carrier",
    eta,
    etaActual,
    lastUpdated: cleanText(metadata.updatedAt),
    containers,
    events,
    warnings: metadata.warnings || [],
    shipmentType: cleanText(metadata.shipmentType, "BL"),
    sealine: cleanText(metadata.sealine),
    locations: data.locations || [],
    vessels: data.vessels || [],
    coordinates: data.coordinates ?? null,
    routeData: data.routeData ?? null,
    providerRoute: route,
  };
}

/* ------------------------------------------------------------------ */
/* Tracking                                                            */
/* ------------------------------------------------------------------ */

function getApiKey(env: Env): string {
  const key = (env.SAFECUBE_API || "").trim();
  if (!key) {
    throw new HttpError(
      500,
      "SAFECUBE_API is missing. Set it with: npx wrangler secret put SAFECUBE_API"
    );
  }
  return key;
}

// A container number (ISO 6346: owner code, U/J/Z, six digits and a check digit) rather than a BL.
const CONTAINER_NUMBER = /^[A-Z]{3}[UJZ]\d{7}$/;
const isContainerNumber = (value: string) => CONTAINER_NUMBER.test(value.replace(/\s+/g, "").toUpperCase());

// Tracks a BL, or with type "CT" a single container (the provider finds its carrier and voyage).
async function trackShipment(env: Env, blNumber: string, carrier: string | null, type: "BL" | "CT" = "BL"): Promise<any> {
  const apiKey = getApiKey(env);
  const shipmentNumber = type === "CT" ? blNumber.replace(/\s+/g, "").toUpperCase() : blNumber.replace(/\s+/g, "");
  if (!shipmentNumber) throw new HttpError(422, type === "CT" ? "Enter a container number." : "Enter a Bill of Lading number.");

  const params = new URLSearchParams({
    shipmentNumber,
    shipmentType: type,
    route: "true",
    ais: "false",
  });

  let selectedCarrier: string | null = null;
  if (carrier && carrier.trim()) {
    selectedCarrier = CARRIER_ALIASES[carrier.trim().toLowerCase()] ?? null;
    if (!selectedCarrier) {
      throw new HttpError(
        400,
        `Unsupported carrier selection: ${carrier}. Choose a carrier from the dropdown or use Auto-detect.`
      );
    }
    const scac = carrierScac(env)[selectedCarrier];
    if (!scac) {
      throw new HttpError(
        400,
        `A verified SafeCube sealine code is not configured for ${selectedCarrier}. Use Auto-detect or set the MCL_SCAC secret.`
      );
    }
    params.set("sealine", scac);
  }

  let response: Response;
  try {
    response = await fetch(`${PROVIDER_URL}?${params}`, {
      headers: { API_KEY: apiKey, Accept: "application/json" },
      signal: AbortSignal.timeout(45000),
    });
  } catch (err: any) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw new HttpError(504, "The tracking provider took too long to respond. Please try again shortly.");
    }
    throw new HttpError(502, "Could not connect to the tracking provider. Please try again.");
  }

  if (response.status === 401 || response.status === 403) {
    throw new HttpError(502, "The tracking provider rejected the API key. Check the SAFECUBE_API secret and your API plan.");
  }
  if (response.status === 429) {
    throw new HttpError(429, "The tracking provider rate limit was reached. Wait a little before trying again.");
  }
  if (response.status === 404) {
    throw new HttpError(404, "The tracking endpoint or shipment was not found. Verify the BL number and provider API access.");
  }
  if (response.status >= 500) {
    throw new HttpError(502, `The tracking provider returned an error (HTTP ${response.status}). Please try again later.`);
  }
  if (!response.ok) {
    throw new HttpError(
      400,
      `The tracking provider rejected the request (HTTP ${response.status}). Verify the BL number, shipment type and carrier.`
    );
  }

  let providerData: any;
  try {
    providerData = await response.json();
  } catch {
    throw new HttpError(502, "The tracking provider returned an unreadable response.");
  }
  if (!isObj(providerData)) {
    throw new HttpError(502, "The tracking provider returned an unexpected response format.");
  }

  const metadata = providerData.metadata || {};
  const providerMessage = cleanText(providerData.message || providerData.error);
  if (providerData.status === "error" || (providerData.errorCode !== undefined && providerData.errorCode !== null)) {
    throw new HttpError(
      404,
      providerMessage || "The provider could not retrieve this shipment. Check the BL number and carrier."
    );
  }
  const hasMeta = isObj(metadata) && Object.keys(metadata).length > 0;
  const hasData =
    (Array.isArray(providerData.containers) && providerData.containers.length > 0) ||
    (Array.isArray(providerData.events) && providerData.events.length > 0);
  if (!hasMeta && !hasData) {
    throw new HttpError(
      404,
      providerMessage || "No shipment details were returned. Check the BL number or try Auto-detect for the carrier."
    );
  }

  const normalized = normalizeProviderResponse(providerData, shipmentNumber);
  if (selectedCarrier) normalized.selectedCarrier = selectedCarrier;
  // A container lookup reports the container as the shipment; some carriers add its BL as well.
  if (type === "CT") normalized.reportedBl = cleanText(firstPresent(metadata.billOfLading, metadata.blNumber, metadata.bl)) || null;
  return normalized;
}

async function getSealines(env: Env): Promise<any> {
  const apiKey = getApiKey(env);
  let response: Response;
  try {
    response = await fetch(SEALINES_URL, {
      headers: { API_KEY: apiKey, Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError(502, "Could not connect to the tracking provider.");
  }
  if (response.status === 401 || response.status === 403) {
    throw new HttpError(502, "The provider rejected the API key.");
  }
  if (!response.ok) throw new HttpError(502, `The provider returned HTTP ${response.status}.`);
  try {
    return { sealines: await response.json() };
  } catch {
    throw new HttpError(502, "The provider returned an unreadable sealine list.");
  }
}

/* ------------------------------------------------------------------ */
/* Register helpers (D1 instead of the Excel file)                     */
/* ------------------------------------------------------------------ */

const BL_PLACEHOLDERS = new Set(["", "N/A", "NA", "-", "--", "NIL", "NONE", "TBA", "TBC"]);
const REGISTER_COLUMNS = [
  "BL NUMBER",
  "Shipping Line",
  "Container No",
  "NO. OF CONTAINERS",
  "point of loading",
  "Destination",
  "VESSEL ETD",
  "VESSEL ETA",
  "CONSIGNEE NAME",
  "Date",
];
const ALERT_DAYS = 15;
// A deposit cheque is valid for 45 days from issue; the refund is chased from day 30.
const REFUND_REMINDER_DAYS = 30;
const CHEQUE_VALID_DAYS = 45;
const RECEIVED = "Received";

// Fields the dashboard may change. "bl" fields describe the whole Bill of Lading, so
// they are written to every row that shares a BL with the edited row; "row" fields
// belong to one customs exit / cheque.
const EDITABLE: Record<string, { header: string; scope: "row" | "bl"; values?: string[]; kind?: "amount" | "date" }> = {
  chequeAmount: { header: "CHEQUE AMOUNT", scope: "row", kind: "amount" },
  // Only when the cheque was issued on another day than the register's Date.
  chequeDate: { header: "CHEQUE DATE", scope: "row", kind: "date" },
  refundStatus: { header: "REFUND STATUS", scope: "row", values: [RECEIVED] },
  telexStatus: { header: "TELEX STATUS", scope: "bl", values: ["Pending", "Released"] },
  paymentStatus: { header: "PAYMENT STATUS", scope: "bl", values: [RECEIVED] },
};

const PLACEHOLDER = /^(N\/?A|NIL|NONE|-+|TBA|TBC)$/i;

// The TYPE column drives the Export / Import / Local categories. It was only filled in
// from September, so older rows are classified from the destination and flagged as inferred.
const UAE_PLACE = /\b(SHARJAH|SHJ|HAMRIYAH|SAIF ZONE|RAS AL KHAIMAH|RAK|DUBAI|DXB|AJMAN|JEBEL ALI|JAFZA|FUJAIRAH|UMM AL QUWAIN|ABU DHABI|INTERNAL TRANSFER|UAE)\b/i;

function categoryOf(type: string, destination: string): { category: string; inferred: boolean } {
  const t = type.toUpperCase();
  if (/IMPORT/.test(t)) return { category: "import", inferred: false };
  if (/EXPORT|TRANSIT/.test(t)) return { category: "export", inferred: false };
  if (/LOCAL|INTERNAL/.test(t)) return { category: "local", inferred: false };
  if (!destination) return { category: "unclassified", inferred: false };
  return { category: UAE_PLACE.test(destination) ? "local" : "export", inferred: true };
}

function normalizeBl(value: any): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, "").toUpperCase();
}

function blTokens(value: any): Set<string> {
  const tokens = new Set<string>([normalizeBl(value)]);
  for (const part of String(value ?? "").split(/[/,;]+/)) tokens.add(normalizeBl(part));
  return new Set([...tokens].filter((t) => !BL_PLACEHOLDERS.has(t)));
}

function blKeyOf(value: any): string {
  const t = [...blTokens(value)];
  return t.length ? `|${t.join("|")}|` : "";
}

const keyTokens = (blKey: string) => new Set(blKey.split("|").filter(Boolean));

function firstPresent(...values: any[]): any {
  for (const v of values) if (v !== null && v !== undefined && String(v).trim() !== "") return v;
  return null;
}

function routeField(route: any, ...keys: string[]): any {
  if (!isObj(route)) return null;
  for (const key of keys) {
    const value = route[key];
    if (isObj(value)) {
      const c = firstPresent(value.etd, value.eta, value.estimatedDate, value.date);
      if (c !== null) return c;
    } else if (value !== null && value !== undefined && String(value).trim()) {
      return value;
    }
  }
  return null;
}

type RowRec = { rownum: number; blKey: string; data: string };

async function loadMeta(env: Env): Promise<Record<string, string>> {
  const { results } = await env.DB.prepare("SELECT key, value FROM meta").all();
  const out: Record<string, string> = {};
  for (const r of results || []) out[r.key] = r.value;
  return out;
}

async function loadHeaders(env: Env): Promise<{ headers: string[]; meta: Record<string, string> }> {
  const meta = await loadMeta(env);
  let headers: string[] = [];
  try {
    headers = JSON.parse(meta.headers || "[]");
  } catch {
    headers = [];
  }
  if (!headers.length) {
    throw new HttpError(404, "The shipment register is empty. Import the workbook into D1 first (see README steps).");
  }
  return { headers, meta };
}

const headerMapOf = (headers: string[]) => new Map(headers.map((h) => [h.trim().toLowerCase(), h]));

async function loadRows(env: Env): Promise<RowRec[]> {
  const { results } = await env.DB.prepare(
    "SELECT rownum, bl_key AS blKey, data FROM rows ORDER BY rownum"
  ).all();
  return results || [];
}

// The rows the website shows: those dated before HIDE_BEFORE are kept in the database (and in
// backups, duplicate checks and BL syncs) but left out of every page and the download. A row's date
// is its Date, or its vessel ETD until it has one; rows with neither are always shown.
async function loadVisibleRows(env: Env): Promise<RowRec[]> {
  const rows = await loadRows(env);
  const cutoff = toIsoDate(cleanText(env.HIDE_BEFORE));
  if (!cutoff) return rows;
  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const dateHeader = hm.get("date");
  const etdHeader = hm.get("vessel etd");
  return rows.filter((r) => {
    const data = JSON.parse(r.data);
    const when = (dateHeader && toIsoDate(cleanText(data[dateHeader]))) || (etdHeader && toIsoDate(cleanText(data[etdHeader])));
    return !when || when >= cutoff;
  });
}

function metaSet(env: Env, key: string, value: string) {
  return env.DB.prepare(
    "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).bind(key, value);
}

function saveRowStmt(env: Env, rownum: number, data: any, blHeader: string | undefined) {
  const key = blHeader ? blKeyOf(data[blHeader]) : "";
  return env.DB.prepare("UPDATE rows SET data = ?, bl_key = ? WHERE rownum = ?").bind(
    JSON.stringify(data),
    key,
    rownum
  );
}

async function readJson(request: Request): Promise<any> {
  try {
    return await request.json();
  } catch {
    throw new HttpError(422, "Request body must be valid JSON.");
  }
}

function queryParam(url: URL, name: string, min: number, max: number): string {
  const v = url.searchParams.get(name);
  if (v === null || v.length < min) throw new HttpError(422, `Query parameter '${name}' is required (min ${min} characters).`);
  if (v.length > max) throw new HttpError(422, `Query parameter '${name}' is too long (max ${max} characters).`);
  return v;
}

/* ------------------------------------------------------------------ */
/* Date helpers                                                        */
/* ------------------------------------------------------------------ */

// "YYYY-MM-DD" in the office timezone.
function todayInTz(tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

const isDateColumn = (name: string) => DATE_COLUMNS.some((c) => c.toLowerCase() === name.toLowerCase());

// Date cells as "YYYY-MM-DD" when they can be read; anything else is returned as written.
const displayDate = (value: any) => (value === null || value === undefined ? null : toIsoDate(value) ?? value);

/* ------------------------------------------------------------------ */
/* Endpoints                                                           */
/* ------------------------------------------------------------------ */

// The voyage of one container, for filling in a scanned or typed entry before it is saved.
// The provider does not always report the BL for a container; then bl is null.
async function lookupContainer(env: Env, number: string) {
  const container = number.replace(/\s+/g, "").toUpperCase();
  if (!isContainerNumber(container)) throw new HttpError(422, "Enter a container number such as SUDU7520214.");
  const shipment = await trackShipment(env, container, null, "CT");
  const route = shipment.providerRoute || {};
  const known = (value: any) => (value && !["Not provided by carrier", "Carrier not identified"].includes(String(value)) ? value : null);
  const vessels = (shipment.vessels || []).map((v: any) => cleanText(v?.name)).filter(Boolean);
  return {
    container,
    bl: shipment.reportedBl,
    shippingLine: known(shipment.carrier),
    vessel: [...new Set(vessels)].join(" / ") || null,
    etd: toIsoDate(cleanText(routeField(route, "pol", "prepol", "prePol"))),
    eta: toIsoDate(cleanText(firstPresent(shipment.eta, routeField(route, "pod", "postpod", "postPod")))),
    origin: known(shipment.origin),
    destination: known(shipment.destination),
    status: shipment.status,
  };
}

// Columns a customs declaration fills in for its own exit (see updateExcel).
const DECLARED_COLUMNS = ["Container No", "NO. OF CONTAINERS", "point of loading", "Destination"];

async function updateExcel(env: Env, user: User, blNumber: string, carrier: string | null) {
  // A container number syncs the rows holding that container, instead of the rows of a BL.
  const byContainer = isContainerNumber(blNumber);
  if (byContainer) blNumber = blNumber.replace(/\s+/g, "").toUpperCase();
  const shipment = await trackShipment(env, blNumber, carrier, byContainer ? "CT" : "BL");
  const providerRoute = shipment.providerRoute || {};
  const containerNumbers: string[] = (shipment.containers || [])
    .map((c: any) => cleanText(c?.containerNumber))
    .filter(Boolean);
  const eta = firstPresent(shipment.eta, routeField(providerRoute, "pod", "postpod", "postPod"));
  const etd = routeField(providerRoute, "pol", "prepol", "prePol");

  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const blHeader = hm.get("bl number");
  if (!blHeader) throw new HttpError(400, "Could not find a 'BL NUMBER' column in the register.");

  // Token match, so a row holding "A/B" is updated when either BL is synced.
  const target = blTokens(blNumber);
  const rows = await loadRows(env);
  const containerHeader = hm.get("container no") ?? "Container No";
  const matching = rows
    .map((r) => ({ rownum: r.rownum, blKey: r.blKey, data: JSON.parse(r.data) }))
    .filter((r) => (byContainer ? containerSet(r.data[containerHeader]).has(blNumber) : [...keyTokens(r.blKey)].some((t) => target.has(t))))
    .map((r) => ({ rownum: r.rownum, data: r.data }));

  const candidate: Record<string, any> = {
    "Shipping Line": shipment.carrier,
    "Container No": containerNumbers.length ? containerNumbers.join(", ") : null,
    "NO. OF CONTAINERS": containerNumbers.length || null,
    "point of loading": shipment.origin,
    Destination: shipment.destination,
    "VESSEL ETD": etd,
    "VESSEL ETA": eta,
    "BL NUMBER": byContainer ? shipment.reportedBl : shipment.shipmentNumber || blNumber,
  };
  if (byContainer) {
    // A container lookup knows only that one container, so it never replaces a row's list.
    candidate["Container No"] = matching.length ? null : blNumber;
    candidate["NO. OF CONTAINERS"] = matching.length ? null : 1;
  }
  const unavailable = new Set(["", "—", "Not provided by carrier", "Carrier not identified", "Status unavailable"]);
  const updates: Record<string, any> = {}; // actual header -> value
  const fieldsUpdated: string[] = [];
  for (const [name, value] of Object.entries(candidate)) {
    const actual = hm.get(name.toLowerCase());
    if (!actual || value === null || value === undefined) continue;
    if (unavailable.has(String(value).trim())) continue;
    updates[actual] = value;
    fieldsUpdated.push(name);
  }
  if (!fieldsUpdated.length) {
    throw new HttpError(502, "The provider returned no usable fields to write to the register.");
  }

  const what = `${byContainer ? "container" : "BL"} ${blNumber}`;
  const stmts: any[] = [];
  const rowsUpdated: number[] = [];
  const createdNewRow = matching.length === 0;
  if (createdNewRow) {
    const next = await nextRownum(env);
    stmts.push(
      env.DB.prepare("INSERT INTO rows(rownum, bl_key, data) VALUES (?, ?, ?)").bind(
        next,
        blKeyOf(updates[blHeader] ?? ""),
        JSON.stringify(updates)
      ),
      auditStmt(env, user, "row.create", next, `Added row ${next} by syncing ${what} from the carrier`, diffFields({}, updates))
    );
    rowsUpdated.push(next);
  } else {
    // Existing rows keep the BL as typed (it may list several BLs); a container sync only fills a blank one.
    if (!byContainer) delete updates[blHeader];
    const exitHeader = hm.get("exit no") ?? "Exit No";
    const declared = DECLARED_COLUMNS.map((c) => hm.get(c.toLowerCase())).filter(Boolean) as string[];
    for (const r of matching) {
      const own = { ...updates };
      if (byContainer && String(r.data[blHeader] ?? "").trim()) delete own[blHeader];
      // A row with an Exit No holds what its declaration says. One BL is often split over several
      // exits, so the BL's full container list and the carrier's port names would overwrite the
      // exit's own; the carrier only fills these where the row has nothing yet.
      if (!isBlankCell(r.data[exitHeader])) for (const h of declared) if (!isBlankCell(r.data[h])) delete own[h];
      const changes = diffFields(r.data, { ...r.data, ...own });
      Object.assign(r.data, own);
      stmts.push(saveRowStmt(env, r.rownum, r.data, blHeader));
      if (Object.keys(changes).length) stmts.push(auditStmt(env, user, "row.update", r.rownum, `Synced row ${r.rownum} from the carrier for ${what}`, changes));
      rowsUpdated.push(r.rownum);
    }
  }
  stmts.push(metaSet(env, "modified_at", new Date().toISOString()));
  await env.DB.batch(stmts);

  return {
    success: true,
    message: createdNewRow
      ? `Added ${what} as a new row in the register.`
      : `Updated existing register row(s) for ${what}.`,
    action: createdNewRow ? "created" : "overwritten",
    fileName: (await loadMeta(env)).file_name || "register",
    rowsUpdated,
    fieldsUpdated,
    shipmentNumber: shipment.shipmentNumber,
  };
}

async function excelSummary(env: Env, all = false) {
  const { headers, meta } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  // Columns the app writes appear in the full view even before any row has a value in them.
  const appColumns = Object.values(EDITABLE).map((spec) => spec.header).filter((h) => !hm.has(h.toLowerCase()));
  const columns = all ? [...headers, ...appColumns] : REGISTER_COLUMNS.filter((c) => hm.has(c.toLowerCase()));
  const rows: any[] = [];
  for (const r of await loadVisibleRows(env)) {
    const data = JSON.parse(r.data);
    const values: Record<string, any> = {};
    for (const name of columns) {
      const value = data[hm.get(name.toLowerCase())!] ?? null;
      values[name] = isDateColumn(name) ? displayDate(value) : value;
    }
    const bl = normalizeBl(values["BL NUMBER"]);
    rows.push({ row: r.rownum, hasBL: !BL_PLACEHOLDERS.has(bl), values });
  }
  return {
    fileName: meta.file_name || "register.xlsx",
    sheetName: meta.sheet_name || "Sheet1",
    sizeBytes: Number(meta.size_bytes || 0),
    modifiedAt: meta.modified_at || null,
    columns,
    totalRecords: rows.length,
    trackedRecords: rows.filter((r) => r.hasBL).length,
    rows,
  };
}

/* ------------------------------------------------------------------ */
/* Dashboard: one record per register row                              */
/* ------------------------------------------------------------------ */

type Shipment = Record<string, any>;

async function loadShipments(env: Env): Promise<{ shipments: Shipment[]; meta: Record<string, string>; today: string }> {
  const { headers, meta } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const today = todayInTz(env.APP_TIMEZONE || "UTC");
  const text = (data: any, name: string) => {
    const header = hm.get(name.toLowerCase());
    const v = header ? cleanText(data[header]) : "";
    return PLACEHOLDER.test(v) ? "" : v;
  };
  const dateOf = (data: any, name: string) => {
    const raw = text(data, name);
    const iso = raw ? toIsoDate(raw) : null;
    return { value: iso ?? (raw || null), days: iso ? daysBetween(today, iso) : null };
  };
  const amount = (data: any) => {
    const v = data[hm.get("cheque amount") ?? EDITABLE.chequeAmount.header];
    return typeof v === "number" ? v : null;
  };

  const shipments = (await loadVisibleRows(env)).map((r) => {
    const data = JSON.parse(r.data);
    const field = (name: string) => cleanText(data[EDITABLE[name].header]);
    const type = text(data, "TYPE");
    const destination = text(data, "Destination");
    const eta = dateOf(data, "VESSEL ETA");
    const chequeDate = dateOf(data, EDITABLE.chequeDate.header);
    const rowDate = dateOf(data, "Date");
    const chequeNumber = text(data, "CHEQUE NUMBER");
    const chequeAmount = amount(data);
    const issued = toIsoDate(chequeDate.value) ?? toIsoDate(rowDate.value);
    const hasCheque = Boolean(chequeNumber) || chequeAmount !== null;
    const remindOn = hasCheque && issued ? addDays(issued, REFUND_REMINDER_DAYS) : null;
    const expiresOn = hasCheque && issued ? addDays(issued, CHEQUE_VALID_DAYS) : null;
    return {
      row: r.rownum,
      blKey: r.blKey,
      bl: r.blKey ? text(data, "BL NUMBER") : "",
      est: text(data, "EST NUMBER"),
      date: rowDate.value,
      exitNo: text(data, "Exit No"),
      type,
      ...categoryOf(type, destination),
      chequeNumber,
      chequeAmount,
      // chequeDate is only the override; chequeIssued is what the reminder counts from.
      chequeDate: toIsoDate(chequeDate.value),
      chequeIssued: hasCheque ? issued : null,
      // True while no cheque date has been scanned or entered and the register Date stands in.
      chequeIssuedEstimated: hasCheque && Boolean(issued) && !toIsoDate(chequeDate.value),
      refundRemindOn: remindOn,
      refundDays: remindOn ? daysBetween(today, remindOn) : null,
      chequeExpiresOn: expiresOn,
      chequeExpiryDays: expiresOn ? daysBetween(today, expiresOn) : null,
      refundStatus: field("refundStatus"),
      agent: text(data, "Agent Name").replace(/\s+/g, " "),
      consignee: text(data, "CONSIGNEE NAME"),
      containers: text(data, "Container No"),
      containerCount: text(data, "NO. OF CONTAINERS"),
      origin: text(data, "point of loading"),
      destination,
      shippingLine: text(data, "Shipping Line"),
      etd: dateOf(data, "VESSEL ETD").value,
      eta: eta.value,
      etaDays: eta.days,
      telexStatus: field("telexStatus"),
      paymentStatus: field("paymentStatus"),
    };
  });
  return { shipments, meta, today };
}

async function listShipments(env: Env) {
  const { shipments, meta, today } = await loadShipments(env);
  return { today, modifiedAt: meta.modified_at || null, alertDays: ALERT_DAYS, refundReminderDays: REFUND_REMINDER_DAYS, chequeValidDays: CHEQUE_VALID_DAYS, shipments };
}

async function updateShipment(env: Env, user: User, body: any) {
  const rownum = body?.row;
  const fields = body?.fields;
  if (!Number.isInteger(rownum) || !isObj(fields) || !Object.keys(fields).length) {
    throw new HttpError(422, "Send a 'row' number and the 'fields' to change.");
  }

  const changes: Record<string, any> = {}; // header -> value (null clears)
  const scopes = new Set<string>();
  for (const [name, value] of Object.entries(fields)) {
    const spec = EDITABLE[name];
    if (!spec) throw new HttpError(422, `'${name}' cannot be edited.`);
    let v: any = value === "" || value === undefined ? null : value;
    if (v !== null) {
      if (spec.kind === "amount") {
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new HttpError(422, "Cheque amount must be a positive number.");
      } else if (spec.kind === "date") {
        v = toIsoDate(v);
        if (!v) throw new HttpError(422, "Cheque issue date must be a valid date.");
      } else if (!spec.values!.includes(v)) {
        throw new HttpError(422, `'${name}' must be one of: ${spec.values!.join(", ")}.`);
      }
    }
    changes[spec.header] = v;
    scopes.add(spec.scope);
  }

  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const blHeader = hm.get("bl number");
  const rows = await loadRows(env);
  const edited = rows.find((r) => r.rownum === rownum);
  if (!edited) throw new HttpError(404, `Row ${rownum} is no longer in the register.`);

  const stmts: any[] = [];
  const newHeaders = Object.keys(changes).filter((h) => !hm.has(h.toLowerCase()));
  if (newHeaders.length) stmts.push(metaSet(env, "headers", JSON.stringify([...headers, ...newHeaders])));

  const tokens = keyTokens(edited.blKey);
  const sameBl = (r: RowRec) => r.rownum === rownum || (tokens.size > 0 && [...keyTokens(r.blKey)].some((t) => tokens.has(t)));
  const rowsUpdated: number[] = [];
  for (const r of rows) {
    const inRow = r.rownum === rownum;
    const inBl = scopes.has("bl") && sameBl(r);
    if (!inRow && !inBl) continue;
    const data = JSON.parse(r.data);
    const before = { ...data };
    for (const [name, value] of Object.entries(fields)) {
      const spec = EDITABLE[name];
      if (spec.scope === "row" && !inRow) continue;
      const header = hm.get(spec.header.toLowerCase()) ?? spec.header;
      const v = changes[spec.header];
      if (v === null) delete data[header];
      else data[header] = v;
    }
    stmts.push(saveRowStmt(env, r.rownum, data, blHeader));
    const changed = diffFields(before, data);
    if (Object.keys(changed).length) {
      stmts.push(auditStmt(env, user, "row.update", r.rownum, `Updated ${Object.keys(changed).join(", ")} on row ${r.rownum}`, changed));
    }
    rowsUpdated.push(r.rownum);
  }
  stmts.push(metaSet(env, "modified_at", new Date().toISOString()));
  await env.DB.batch(stmts);
  return { success: true, rowsUpdated };
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

// Arrival: request payment once a BL's vessel ETA is within ALERT_DAYS (until marked received).
// Refund: chase the cheque refund from REFUND_REMINDER_DAYS after issue (until marked received).
// The issue date is the scanned or entered CHEQUE DATE, or the register Date until there is one.
async function openNotifications(env: Env) {
  const { shipments, today } = await loadShipments(env);

  const arrivals = new Map<string, any>();
  const paid = new Set<string>();
  for (const s of shipments) {
    if (s.etaDays === null) continue;
    const key = s.blKey || `row:${s.row}`;
    if (s.paymentStatus === RECEIVED) paid.add(key);
    if (s.etaDays > ALERT_DAYS) continue;
    const prev = arrivals.get(key);
    if (!prev || s.etaDays < prev.days) {
      arrivals.set(key, {
        id: `arrival:${key}`,
        kind: "arrival",
        row: s.row,
        bl: s.bl,
        exitNo: s.exitNo,
        consignee: s.consignee,
        agent: s.agent,
        destination: s.destination,
        date: s.eta,
        days: s.etaDays,
      });
    }
  }

  const refunds = shipments
    .filter((s) => s.refundDays !== null && s.refundDays <= 0 && s.refundStatus !== RECEIVED)
    .map((s) => ({
      id: `refund:${s.row}`,
      kind: "refund",
      row: s.row,
      bl: s.bl,
      exitNo: s.exitNo,
      chequeNumber: s.chequeNumber,
      chequeAmount: s.chequeAmount,
      consignee: s.consignee,
      agent: s.agent,
      issued: s.chequeIssued,
      issuedEstimated: s.chequeIssuedEstimated,
      date: s.refundRemindOn,
      days: s.refundDays,
      expires: s.chequeExpiresOn,
      expiryDays: s.chequeExpiryDays,
    }));

  // Arrivals soonest first; refunds by how soon the cheque expires.
  const shipping = [...arrivals.entries()].filter(([key]) => !paid.has(key)).map(([, a]) => a).sort((a, b) => a.days - b.days);
  refunds.sort((a, b) => a.expiryDays - b.expiryDays);
  const items = [...shipping, ...refunds, ...orderNotifications(await loadOrders(env), today)];
  return { today, shipments, items };
}

// Order notifications go to one team each and clear once that team has done its part:
//  - the team whose step is next is told the order is waiting for it (Purchase when Sales raises
//    the EST, Production once the PM is received, Dispatch once production is done, and so on);
//  - Production is also told the PM expected date as soon as Purchase raises the PO, so it can
//    plan; a new expected date is a new notification;
//  - Customs is told once loading is done, to upload the export declaration under the EST; this
//    clears when a row with that EST has an Exit No.
function orderNotifications(orders: any[], today: string) {
  const items: any[] = [];
  const dateOf = (value: any) => (value === null || value === undefined ? null : toIsoDate(cleanText(value)));
  for (const o of orders) {
    if (o.held || o.cancelled) continue;
    const base = { kind: "order", row: o.row, est: cleanText(o.values["EST NUMBER"]), consignee: o.consignee, agent: o.agent };
    const several = o.pos.length > 1;
    for (const p of o.pos) {
      if (!p.expected || p.received) continue;
      // The first PO keeps the ids it had before an order could have several.
      const id = p.id ? `order:${o.row}:po${p.id}:pm-expected:${p.expected}` : `order:${o.row}:pm-expected:${p.expected}`;
      items.push({ ...base, id, team: "production", event: "pm-expected", po: several ? p.n : null, date: p.expected, days: daysBetween(today, p.expected) });
    }
    const waitingPo = o.pos.filter((p: any) => p.expected && !p.received).sort((a: any, b: any) => a.expected.localeCompare(b.expected))[0];
    const expected = waitingPo?.expected ?? dateOf(o.values["PM EXPECTED DATE"]);
    const received = o.pos.map((p: any) => p.received).filter(Boolean).sort().pop() ?? null;
    const severalDispatches = o.dispatches.length > 1;
    for (const w of o.waiting) {
      const d = o.dispatches.find((x: any) => x.row === w.row);
      // Ids of the first dispatch are the order's row, as before dispatches could repeat.
      const where = { ...base, dispatch: w.n && severalDispatches ? w.n : null, dispatchRow: w.row, po: w.step === "pm-received" && several ? waitingPo?.n ?? null : null };
      if (w.step === "export-docs") {
        const loaded = dateOf(d.values["LOADING ACTUAL DATE"]);
        items.push({ ...where, id: `order:${w.row}:export-docs`, team: "customs", event: "export-docs", date: loaded, days: loaded ? daysBetween(today, loaded) : null });
        continue;
      }
      const step = ORDER_STEPS.find((s) => s.id === w.step);
      if (!step || step.id === "est") continue;
      // The date that matters to the team now: when the PM should arrive or did, production finished, or loading is due.
      const date =
        step.id === "pm-received" ? expected
        : step.id === "production-planned" ? received
        : step.id === "loading-planned" ? dateOf(o.values["PRODUCTION ACTUAL DATE"])
        : step.id === "loading-done" ? dateOf(d?.values["LOADING EXPECTED DATE"])
        : null;
      // A further PO still to arrive has its own id, so a notification dismissed for the first comes back.
      const id = step.id === "pm-received" && waitingPo?.id ? `order:${w.row}:pm-received:po${waitingPo.id}` : `order:${w.row}:${step.id}`;
      items.push({ ...where, id, team: step.team, event: "waiting", step: step.id, stepLabel: step.label, date, days: date ? daysBetween(today, date) : null });
    }
  }
  return items;
}

// Order notifications are only for the members of their team; shipping and refund reminders are
// Customs' (and an admin's).
const forUser = (user: User) => (item: any) => (item.kind === "order" ? user.teams.includes(item.team) : inTeam(user, "customs"));

// Rows are moved to deleted_rows rather than erased, so an admin can restore them.
async function deleteRegisterRows(env: Env, user: User, body: any) {
  const rows = await loadRows(env);
  let targets: RowRec[] = [];

  if (Array.isArray(body?.rows)) {
    const wanted = body.rows;
    if (!wanted.length || wanted.length > 500 || !wanted.every((n: any) => Number.isInteger(n))) {
      throw new HttpError(422, "'rows' must be a list of 1 to 500 row numbers.");
    }
    const set = new Set<number>(wanted);
    targets = rows.filter((r) => set.has(r.rownum));
  } else if (typeof body?.bl === "string" && body.bl.trim() && body.bl.length <= 200) {
    const wanted = blTokens(body.bl);
    targets = rows.filter((r) => [...keyTokens(r.blKey)].some((t) => wanted.has(t)));
  } else {
    throw new HttpError(422, "Send either 'rows' or 'bl'.");
  }

  if (!targets.length) throw new HttpError(404, "Nothing to delete: the row or BL is no longer in the register.");

  const now = new Date().toISOString();
  const stmts: any[] = [];
  for (const r of targets) {
    stmts.push(
      env.DB.prepare("INSERT OR REPLACE INTO deleted_rows(rownum, bl_key, data, deleted_at, deleted_by) VALUES (?, ?, ?, ?, ?)").bind(r.rownum, r.blKey, r.data, now, user.username),
      env.DB.prepare("DELETE FROM rows WHERE rownum = ?").bind(r.rownum),
      auditStmt(env, user, "row.delete", r.rownum, `Deleted row ${r.rownum} (${rowLabel(JSON.parse(r.data))})`)
    );
  }
  stmts.push(metaSet(env, "modified_at", now));
  await env.DB.batch(stmts);
  return { success: true, deleted: targets.length, rowsDeleted: targets.map((r) => r.rownum) };
}

async function listDeletedRows(env: Env) {
  const { results } = await env.DB.prepare("SELECT rownum, data, deleted_at, deleted_by FROM deleted_rows ORDER BY deleted_at DESC LIMIT 500").all();
  return {
    rows: (results || []).map((r: any) => ({ row: r.rownum, label: rowLabel(JSON.parse(r.data)), deletedAt: r.deleted_at, deletedBy: r.deleted_by })),
  };
}

async function restoreRow(env: Env, user: User, body: any) {
  const rownum = body?.row;
  if (!Number.isInteger(rownum)) throw new HttpError(422, "Send the 'row' to restore.");
  const deleted: any = await env.DB.prepare("SELECT rownum, bl_key, data FROM deleted_rows WHERE rownum = ?").bind(rownum).first();
  if (!deleted) throw new HttpError(404, `Row ${rownum} is not in the deleted rows.`);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO rows(rownum, bl_key, data) VALUES (?, ?, ?)").bind(rownum, deleted.bl_key, deleted.data),
    env.DB.prepare("DELETE FROM deleted_rows WHERE rownum = ?").bind(rownum),
    auditStmt(env, user, "row.restore", rownum, `Restored row ${rownum} (${rowLabel(JSON.parse(deleted.data))})`),
    metaSet(env, "modified_at", new Date().toISOString()),
  ]);
  return { success: true, row: rownum };
}

/* ------------------------------------------------------------------ */
/* Download (.xlsx built on the fly; ?format=csv also available)       */
/* ------------------------------------------------------------------ */

function colName(i: number): string {
  let s = "";
  let n = i + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const xmlEsc = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c] as string));

// Excel serial for a "YYYY-MM-DD" date (days since 1899-12-30).
const excelSerial = (iso: string) => (Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000;

// The download's columns, in the order the register screen groups them (declaration, voyage,
// cheque and payment). Any other column the register has follows these.
const EXPORT_ORDER = [
  "Date", "Exit No", "TYPE", "EST NUMBER", "CONSIGNEE NAME", "Agent Name",
  "BL NUMBER", "Shipping Line", "point of loading", "Destination", "VESSEL ETD", "VESSEL ETA", "NO. OF CONTAINERS", "Container No",
  "CHEQUE NUMBER", "CHEQUE AMOUNT", "CHEQUE DATE", "REFUND STATUS", "PAYMENT STATUS", "TELEX STATUS",
  "PM ORDERED DATE", "PM EXPECTED DATE", "PM RECEIVED DATE", "PRODUCTION EXPECTED DATE", "PRODUCTION ACTUAL DATE",
  "PM DELAY REASON", "PRODUCTION DELAY REASON",
  "LOADING EXPECTED DATE", "LOADING ACTUAL DATE", "PL NUMBER", "INVOICE NUMBER", "INVOICE PAYMENT",
];
// Column widths in characters. Long text wraps inside its own column: without that, Excel lets it
// run over the empty cells beside it and a value reads as if it belonged to the next columns.
const EXPORT_WIDTH: Record<string, number> = {
  "date": 12, "exit no": 20, "type": 18, "est number": 11, "consignee name": 32, "agent name": 26,
  "bl number": 22, "shipping line": 16, "point of loading": 24, "destination": 26, "vessel etd": 12, "vessel eta": 12,
  "no. of containers": 11, "container no": 30, "cheque number": 12, "cheque amount": 14, "cheque date": 12,
  "refund status": 12, "payment status": 12, "telex status": 12,
  "invoice number": 16, "pm ordered date": 12, "pm expected date": 12, "pm received date": 12,
  "production expected date": 12, "production actual date": 12, "loading expected date": 12, "loading actual date": 12,
  "pl number": 16, "invoice payment": 12, "pm delay reason": 30, "production delay reason": 30,
};
const AMOUNT_COLUMNS = new Set(["cheque amount"]);

// Date columns are written as real date cells shown as dd/mm/yyyy, so opening the file
// in Excel never re-reads a day/month text as month/day.
function buildXlsx(headers: string[], rows: any[][]): Uint8Array {
  const dateCols = new Set(headers.flatMap((h, i) => (isDateColumn(h) ? [i] : [])));
  const amountCols = new Set(headers.flatMap((h, i) => (AMOUNT_COLUMNS.has(h.toLowerCase()) ? [i] : [])));
  // Styles (see styles.xml below): 1 heading, 2 date, 3 wrapped text, 4 amount.
  const cell = (r: number, c: number, v: any, style = 3): string => {
    if (v === null || v === undefined || v === "") return "";
    const ref = `${colName(c)}${r}`;
    const iso = r > 1 && dateCols.has(c) ? toIsoDate(v) : null;
    if (iso) return `<c r="${ref}" s="2"><v>${excelSerial(iso)}</v></c>`;
    if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}" s="${amountCols.has(c) ? 4 : style}"><v>${v}</v></c>`;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(String(v))}</t></is></c>`;
  };
  const sheetRows = [`<row r="1">${headers.map((h, i) => cell(1, i, h, 1)).join("")}</row>`];
  rows.forEach((vals, i) => {
    const r = i + 2;
    sheetRows.push(`<row r="${r}">${vals.map((v, c) => cell(r, c, v)).join("")}</row>`);
  });
  const lastCol = colName(Math.max(headers.length - 1, 0));
  const range = `A1:${lastCol}${rows.length + 1}`;
  const cols = headers.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${EXPORT_WIDTH[h.toLowerCase()] ?? 18}" customWidth="1"/>`).join("");
  const frozen = `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;

  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `${X}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`
    ),
    "_rels/.rels": strToU8(
      `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    ),
    "xl/workbook.xml": strToU8(
      `${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Sheet1!$A$1:$${lastCol}$${rows.length + 1}</definedName></definedNames></workbook>`
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `${X}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
    ),
    "xl/styles.xml": strToU8(
      `${X}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE7ECF3"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs></styleSheet>`
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `${X}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${frozen}<cols>${cols}</cols><sheetData>${sheetRows.join("")}</sheetData><autoFilter ref="${range}"/></worksheet>`
    ),
  };
  return zipSync(files, { level: 1 });
}

const csvEsc = (v: any) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Every column the register holds: its own headers, the columns the app writes (CHEQUE DATE and the
// statuses are not in older workbooks' headers) and anything else a row carries. Rows come newest
// first, as the register screen shows them; rows added by a BL sync have no Date and sort by ETD.
function exportTable(headers: string[], records: RowRec[]): { columns: string[]; rows: any[][] } {
  const parsed = records.map((r) => {
    const data = JSON.parse(r.data);
    // Matched without regard to case or stray spaces, so "Container No " still lands under "Container No".
    const byName = new Map<string, any>();
    for (const [key, value] of Object.entries(data)) if (!byName.has(key.trim().toLowerCase())) byName.set(key.trim().toLowerCase(), value);
    return { rownum: r.rownum, byName };
  });
  const names = new Map<string, string>(); // lower-case -> heading as the register writes it
  for (const name of [...headers, ...Object.values(EDITABLE).map((spec) => spec.header)]) {
    if (!names.has(name.trim().toLowerCase())) names.set(name.trim().toLowerCase(), name.trim());
  }
  for (const p of parsed) for (const key of p.byName.keys()) if (!names.has(key)) names.set(key, key);
  const ordered = EXPORT_ORDER.map((c) => c.toLowerCase()).filter((c) => names.has(c));
  const keys = [...ordered, ...[...names.keys()].filter((k) => !ordered.includes(k))]
    .filter((k) => parsed.some((p) => !isBlankCell(p.byName.get(k))) || headers.some((h) => h.trim().toLowerCase() === k));

  const sortDate = (p: (typeof parsed)[number]) => toIsoDate(cleanText(p.byName.get("date"))) ?? toIsoDate(cleanText(p.byName.get("vessel etd"))) ?? "";
  parsed.sort((a, b) => sortDate(b).localeCompare(sortDate(a)) || b.rownum - a.rownum);
  return { columns: keys.map((k) => names.get(k)!), rows: parsed.map((p) => keys.map((k) => p.byName.get(k) ?? null)) };
}

async function downloadExcel(env: Env, format: string): Promise<Response> {
  const { headers: registerHeaders, meta } = await loadHeaders(env);
  const { columns: headers, rows } = exportTable(registerHeaders, await loadVisibleRows(env));
  const stamp = new Intl.DateTimeFormat("sv-SE", {
    timeZone: env.APP_TIMEZONE || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(new Date())
    .replace(" ", "_")
    .replace(":", "");
  const stem = (meta.file_name || "register.xlsx").replace(/\.xlsx$/i, "");

  if (format === "csv") {
    const dmy = (v: any, i: number) => {
      const iso = isDateColumn(headers[i]) ? toIsoDate(v) : null;
      return iso ? iso.split("-").reverse().join("/") : v;
    };
    const csv = "\ufeff" + [headers, ...rows.map((r) => r.map(dmy))].map((r) => r.map(csvEsc).join(",")).join("\r\n");
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${stem}_${stamp}.csv"`,
        "cache-control": "no-store",
      },
    });
  }
  return new Response(buildXlsx(headers, rows) as any, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${stem}_${stamp}.xlsx"`,
      "cache-control": "no-store",
    },
  });
}

/* ------------------------------------------------------------------ */
/* Scanned documents                                                   */
/* ------------------------------------------------------------------ */

const SCAN_MAX_BYTES = 20 * 1024 * 1024;
// "1-1-55-7-26-05098 " and "1-1-55-7-26-5098" are the same Exit No.
const exitKey = (value: any) =>
  String(value ?? "").toUpperCase().replace(/\s+/g, "").split("-").map((part) => part.replace(/^0+(?=\d)/, "")).join("-");

// ISO 6346 container numbers in a cell, however they are separated ("A, B", "A/B", "A//B").
const containerSet = (value: any) => new Set<string>(String(value ?? "").toUpperCase().replace(/\s+/g, "").match(/[A-Z]{4}\d{7}/g) || []);

const isBlankCell = (value: any) => {
  const text = cleanText(value);
  return !text || PLACEHOLDER.test(text);
};

// Columns that describe the voyage. One booking's containers often travel on several exits, so a
// scanned exit takes these from a register row with the same containers when it has none itself.
const SHIPPING_COLUMNS = ["BL NUMBER", "Shipping Line", "VESSEL ETD", "VESSEL ETA"];
// Containers are reused for later bookings, so only rows dated this close to the scan are linked.
const CONTAINER_LINK_DAYS = 60;

type ScanMatch = {
  target: { rownum: number; data: any; how: "exit" | "est" | "container" } | null;
  linked: { rownum: number; exitNo: string; shared: string[]; values: Record<string, any> } | null;
  // Rows that already carry this EST number with an Exit No: earlier exports of the same order.
  sameEst: { rownum: number; exitNo: string }[];
};

// Which register row a scanned document belongs to:
//   1. the row with the same Exit No;
//   2. otherwise the row with the same EST number and no Exit No yet (an order raised before its
//      declaration); once that row has an export, each further export of the EST is a new row;
//   3. otherwise a row with no Exit No yet that holds the same containers (e.g. added by a BL sync);
//   4. otherwise a new row.
// Separately, a nearby row with the same containers and a BL lends its BL, line, ETD and ETA to
// any of those the target is missing, so the exit is tracked and reminded with its voyage.
function matchScan(rows: RowRec[], headers: string[], exitNo: string, containers: any, date: any, est: any = "", preferRow: any = null): ScanMatch {
  const hm = headerMapOf(headers);
  const get = (data: any, column: string) => data[hm.get(column.toLowerCase()) ?? column];
  const parsed = rows.map((r) => ({ rownum: r.rownum, data: JSON.parse(r.data) }));
  const wantedExit = exitKey(exitNo);
  const wanted = containerSet(containers);
  const scanDate = toIsoDate(cleanText(date));

  let target: ScanMatch["target"] = null;
  const byExit = wantedExit ? parsed.find((r) => exitKey(get(r.data, "Exit No")) === wantedExit) : undefined;
  if (byExit) target = { ...byExit, how: "exit" };
  const wantedEst = estKey(est);
  const withEst = wantedEst ? parsed.filter((r) => estKey(get(r.data, "EST NUMBER")) === wantedEst) : [];
  // Of an order's dispatches still without a declaration, the one the upload was opened from.
  const openEst = withEst.filter((r) => isBlankCell(get(r.data, "Exit No")));
  const byEst = !target ? openEst.find((r) => r.rownum === preferRow) ?? openEst[0] : undefined;
  if (byEst) target = { ...byEst, how: "est" };
  const sameEst = withEst
    .filter((r) => r.rownum !== target?.rownum && !isBlankCell(get(r.data, "Exit No")))
    .map((r) => ({ rownum: r.rownum, exitNo: cleanText(get(r.data, "Exit No")) }));

  const near = (data: any) => {
    // Rows added by a BL sync have no Date; their sailing date stands in.
    const d = toIsoDate(cleanText(get(data, "Date"))) ?? toIsoDate(cleanText(get(data, "VESSEL ETD")));
    return !scanDate || !d || Math.abs(daysBetween(scanDate, d)) <= CONTAINER_LINK_DAYS;
  };
  const candidates = wanted.size
    ? parsed
        .filter((r) => r.rownum !== target?.rownum && near(r.data))
        .map((r) => ({ r, shared: [...containerSet(get(r.data, "Container No"))].filter((c) => wanted.has(c)) }))
        .filter((c) => c.shared.length)
        .sort((a, b) => b.shared.length - a.shared.length || b.r.rownum - a.r.rownum)
    : [];

  if (!target) {
    const unclaimed = candidates.find((c) => isBlankCell(get(c.r.data, "Exit No")));
    if (unclaimed) target = { ...unclaimed.r, how: "container" };
  }

  let linked: ScanMatch["linked"] = null;
  const source = candidates.find((c) => c.r.rownum !== target?.rownum && !isBlankCell(get(c.r.data, "BL NUMBER")));
  if (source) {
    const values: Record<string, any> = {};
    for (const column of SHIPPING_COLUMNS) {
      const value = get(source.r.data, column);
      if (!isBlankCell(value) && (!target || isBlankCell(get(target.data, column)))) values[column] = value;
    }
    if (Object.keys(values).length) {
      linked = { rownum: source.r.rownum, exitNo: cleanText(get(source.r.data, "Exit No")), shared: source.shared, values };
    }
  }
  return { target, linked, sameEst };
}

// The scanner sleeps when unused (Cloud Run scales it to zero) and takes about a minute to start.
// A scan sent to a sleeping scanner then ran past the time Cloudflare keeps a request open, so the
// first scan of the day failed and only a second attempt worked. The scan page calls this first:
// asking for /health starts the scanner, and Cloud Run holds the request until it is up. Each call
// gives up well inside the limit and the page simply asks again.
const SCANNER_WAKE_MS = 70000;
const SCANNER_SCAN_MS = 95000;

async function scannerReady(env: Env) {
  const scannerUrl = (env.SCANNER_URL || "").trim().replace(/\/+$/, "");
  if (!scannerUrl) throw new HttpError(503, "Document scanning is not set up yet (SCANNER_URL and SCANNER_API_KEY).");
  const started = Date.now();
  try {
    const response = await fetch(`${scannerUrl}/health`, { signal: AbortSignal.timeout(SCANNER_WAKE_MS) });
    return { ready: response.ok, waitedMs: Date.now() - started };
  } catch {
    return { ready: false, waitedMs: Date.now() - started };
  }
}

// Runs OCR on the scanner service and reports any register row the document already has.
// Nothing is written here: the person reviews the values first.
async function scanDocument(request: Request, env: Env, user: User) {
  const scannerUrl = (env.SCANNER_URL || "").trim().replace(/\/+$/, "");
  const scannerKey = (env.SCANNER_API_KEY || "").trim();
  if (!scannerUrl || !scannerKey) throw new HttpError(503, "Document scanning is not set up yet (SCANNER_URL and SCANNER_API_KEY).");

  // The upload is streamed through untouched: parsing it here would cost Worker CPU time, which the
  // free plan caps at 10 ms. The scanner checks the file name, type and size itself.
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data") || !request.body) throw new HttpError(422, "Choose a file to scan.");
  const length = Number(request.headers.get("content-length") || 0);
  if (length > SCAN_MAX_BYTES + 64 * 1024) throw new HttpError(413, "The file is larger than 20 MB.");

  let response: Response;
  try {
    response = await fetch(`${scannerUrl}/scan`, {
      method: "POST",
      headers: { "x-scanner-key": scannerKey, "content-type": contentType },
      body: request.body,
      signal: AbortSignal.timeout(SCANNER_SCAN_MS),
    });
  } catch (err: any) {
    if (err?.name === "TimeoutError") throw new HttpError(504, "The scanner took too long with this file. Try again; a file with fewer pages scans faster.");
    throw new HttpError(503, "The scanning service is not reachable. Try again shortly.");
  }
  const payload: any = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    // A rejected key is our configuration problem, not something the person can fix.
    const usable = response.status >= 400 && response.status < 500 && response.status !== 401;
    throw new HttpError(usable ? response.status : 502, (usable && payload?.detail) || "The scanning service could not process this file.");
  }

  const { headers } = await loadHeaders(env);
  const fields = payload.register || {};
  const { target, linked, sameEst } = matchScan(await loadRows(env), headers, cleanText(fields["Exit No"]?.value), fields["Container No"]?.value, fields["Date"]?.value, fields["EST NUMBER"]?.value);
  const documentId = await recordDocument(env, user, payload, cleanText(fields["Exit No"]?.value));
  return { filename: payload.filename, pages: payload.pages, text: payload.text, tables: payload.tables, fields, existing: target, linked, sameEst, documentId, isDeclaration: payload.isDeclaration !== false };
}

// For values typed in by hand instead of scanned: which register row they would go to, so the
// review screen can show what is there now, exactly as it does for a scan.
async function matchManual(env: Env, body: any) {
  const exitNo = typeof body?.exitNo === "string" ? body.exitNo.trim().slice(0, 80) : "";
  const { headers } = await loadHeaders(env);
  const { target, linked, sameEst } = matchScan(await loadRows(env), headers, exitNo, body?.containers, body?.date, body?.est, body?.dispatchRow);
  return { existing: target, linked, sameEst };
}

// Adds the reviewed values to the row the document belongs to (see matchScan), or starts a new
// row. Only the columns sent are written, so anything the person left unticked keeps its current
// value; the voyage columns of a linked row only fill blanks, and only when the person kept them.
async function saveScan(env: Env, user: User, body: any) {
  const values = body?.values;
  const exitNo = typeof body?.exitNo === "string" ? body.exitNo.trim() : "";
  if (!exitNo || exitNo.length > 80) throw new HttpError(422, "An Exit No is required to save to the register.");
  if (!isObj(values)) throw new HttpError(422, "'values' must be an object.");
  const updates = await coerceRegisterValues(env, values, false);

  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const blHeader = hm.get("bl number");
  const named = (column: string) => hm.get(column.toLowerCase()) ?? column;
  const rows = await loadRows(env);
  const { target: existing, linked } = matchScan(rows, headers, exitNo, body?.containers, body?.date, body?.est, body?.dispatchRow);
  // An EST number that belongs to an order may be put on an export by Customs too: that files the
  // declaration under the order (a further export of the same EST gets a row of its own). Only
  // Sales may type an EST number that is not an order's.
  const orderEst = "EST NUMBER" in updates && (await orderRowForEst(env, rows, hm, updates["EST NUMBER"])) !== null;
  const asLinked = (before: any) =>
    orderEst && isBlankCell(cellOf(before, hm, "EST NUMBER")) ? { ...before, [named("EST NUMBER")]: updates["EST NUMBER"] } : before;

  // The review screen showed which row this goes to; if the register has moved on, ask again.
  const expected = Number.isInteger(body?.expectRow) ? body.expectRow : null;
  if ((existing?.rownum ?? null) !== expected) {
    throw new HttpError(409, "The register changed since this document was scanned. Scan it again to review the current row.");
  }
  const copying = Boolean(linked) && body?.copyFrom === linked!.rownum;
  if (copying) for (const [column, value] of Object.entries(linked!.values)) if (!(column in updates)) updates[column] = value;
  const source = copying ? ` (voyage from row ${linked!.rownum})` : "";
  const origin = body?.manual === true ? "from values entered by hand" : "from a scanned document";

  const stmts: any[] = [];
  let rownum: number;
  if (existing) {
    rownum = existing.rownum;
    const before = { ...existing.data };
    if (existing.how !== "exit") existing.data[named("Exit No")] = exitNo;
    for (const [column, value] of Object.entries(updates)) existing.data[named(column)] = value;
    checkOrderChange(user, hm, asLinked(before), existing.data, await orderContext(env, rows, rownum));
    stmts.push(saveRowStmt(env, rownum, existing.data, blHeader));
    stmts.push(auditStmt(env, user, "row.update", rownum, `Updated row ${rownum} ${origin}${source}`, diffFields(before, existing.data)));
  } else {
    rownum = await nextRownum(env);
    const data: Record<string, any> = { [named("Exit No")]: exitNo };
    for (const [column, value] of Object.entries(updates)) data[named(column)] = value;
    checkOrderChange(user, hm, asLinked({}), data, NOT_ORDER);
    stmts.push(
      env.DB.prepare("INSERT INTO rows(rownum, bl_key, data) VALUES (?, ?, ?)").bind(rownum, blHeader ? blKeyOf(data[blHeader]) : "", JSON.stringify(data)),
      auditStmt(env, user, "row.create", rownum, `Added row ${rownum} ${origin}${source}`, diffFields({}, data))
    );
  }
  if (typeof body?.documentId === "string" && /^[0-9a-f]{64}$/.test(body.documentId)) {
    stmts.push(env.DB.prepare("UPDATE documents SET rownum = ?, exit_no = ? WHERE id = ?").bind(rownum, exitNo, body.documentId));
  }
  stmts.push(metaSet(env, "modified_at", new Date().toISOString()));
  await env.DB.batch(stmts);
  return { success: true, action: existing ? "updated" : "created", row: rownum, fieldsUpdated: Object.keys(updates) };
}

/* ------------------------------------------------------------------ */
/* Register entries: add and edit                                      */
/* ------------------------------------------------------------------ */

const ENTRY_TEXT_COLUMNS = ["Exit No", "TYPE", "CONSIGNEE NAME", "Container No", "point of loading", "Destination", "Agent Name", "Shipping Line", "BL NUMBER"];
const ENTRY_ID_COLUMNS = ["EST NUMBER", "CHEQUE NUMBER"];
const ENTRY_DATE_COLUMNS = ["Date", "VESSEL ETD", "VESSEL ETA", "CHEQUE DATE"];
const ENTRY_NUMBER_COLUMNS = ["NO. OF CONTAINERS", "CHEQUE AMOUNT"];

// Validates columns and converts them to the types the register stores. With allowClear,
// a blank value becomes null, which removes the cell.
async function coerceRegisterValues(env: Env, values: Record<string, any>, allowClear: boolean): Promise<Record<string, any>> {
  const out: Record<string, any> = {};
  for (const [column, raw] of Object.entries(values)) {
    const value = String(raw ?? "").trim();
    const known = [ENTRY_TEXT_COLUMNS, ENTRY_ID_COLUMNS, ENTRY_DATE_COLUMNS, ENTRY_NUMBER_COLUMNS].some((list) => list.includes(column));
    if (!known) throw new HttpError(422, `Unknown column '${column}'.`);
    if (!value) {
      if (!allowClear) throw new HttpError(422, `'${column}' cannot be blank.`);
      out[column] = null;
    } else if (value.length > 2000) {
      throw new HttpError(422, `'${column}' is too long.`);
    } else if (ENTRY_DATE_COLUMNS.includes(column)) {
      out[column] = toIsoDate(value);
      if (!out[column]) throw new HttpError(422, `'${column}' must be a valid date.`);
    } else if (ENTRY_NUMBER_COLUMNS.includes(column)) {
      out[column] = Number(value.replace(/,/g, ""));
      if (!Number.isFinite(out[column]) || out[column] < 0) throw new HttpError(422, `'${column}' must be a number.`);
    } else if (ENTRY_ID_COLUMNS.includes(column)) {
      // Plain numbers are stored as numbers (004598 -> 4598); references like "4598/4599" stay as text.
      out[column] = /^\d{1,15}$/.test(value) ? Number(value) : value;
    } else {
      out[column] = value;
    }
  }
  if (typeof out["Agent Name"] === "string") out["Agent Name"] = await masterAgentName(env, out["Agent Name"]);
  return out;
}

const duplicateKey = (value: any) => {
  const text = cleanText(value).toUpperCase();
  return PLACEHOLDER.test(text) ? "" : text;
};

// Register rows sharing this entry's Exit No or cheque number. One BL legitimately spans many
// rows, so the BL is not compared. Existing data has some repeats too, so this asks rather than blocks.
function findDuplicates(rows: RowRec[], hm: Map<string, string>, values: Record<string, any>, ignoreRow?: number) {
  const checks = ["Exit No", "CHEQUE NUMBER"]
    .map((column) => ({ column, header: hm.get(column.toLowerCase()) ?? column, key: duplicateKey(values[column]) }))
    .filter((check) => check.key);
  const out: any[] = [];
  if (!checks.length) return out;
  for (const r of rows) {
    if (r.rownum === ignoreRow) continue;
    const data = JSON.parse(r.data);
    const matched = checks.filter((check) => duplicateKey(data[check.header]) === check.key).map((check) => check.column);
    if (matched.length) out.push({ row: r.rownum, label: rowLabel(data), matched });
  }
  return out;
}

function rejectDuplicates(duplicates: any[], allowed: boolean) {
  if (duplicates.length && !allowed) {
    throw new HttpError(409, "This looks like a duplicate of an existing register entry.", { duplicates });
  }
}

async function createEntry(env: Env, user: User, body: any) {
  if (!isObj(body?.values)) throw new HttpError(422, "'values' must be an object.");
  const values = await coerceRegisterValues(env, body.values, true);
  const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));
  if (!filled["Exit No"] && !filled["BL NUMBER"]) throw new HttpError(422, "Enter an Exit No or a BL number to identify this entry.");

  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const blHeader = hm.get("bl number");
  rejectDuplicates(findDuplicates(await loadRows(env), hm, filled), body.allowDuplicate === true);

  const data: Record<string, any> = {};
  for (const [column, value] of Object.entries(filled)) data[hm.get(column.toLowerCase()) ?? column] = value;
  checkOrderChange(user, hm, {}, data, NOT_ORDER);
  const rownum = await nextRownum(env);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO rows(rownum, bl_key, data) VALUES (?, ?, ?)").bind(rownum, blHeader ? blKeyOf(data[blHeader]) : "", JSON.stringify(data)),
    auditStmt(env, user, "row.create", rownum, `Added row ${rownum} (${rowLabel(data)})`, diffFields({}, data)),
    metaSet(env, "modified_at", new Date().toISOString()),
  ]);
  return { success: true, row: rownum };
}

async function getEntry(env: Env, rownum: number) {
  const row: any = await env.DB.prepare("SELECT data FROM rows WHERE rownum = ?").bind(rownum).first();
  if (!row) throw new HttpError(404, `Row ${rownum} is no longer in the register.`);
  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const data = JSON.parse(row.data);
  const values: Record<string, any> = {};
  for (const list of [ENTRY_TEXT_COLUMNS, ENTRY_ID_COLUMNS, ENTRY_DATE_COLUMNS, ENTRY_NUMBER_COLUMNS]) {
    for (const column of list) values[column] = data[hm.get(column.toLowerCase()) ?? column] ?? null;
  }
  return { row: rownum, values };
}

const comparable = (column: string, value: any) => {
  const text = cleanText(value);
  return ENTRY_DATE_COLUMNS.includes(column) ? toIsoDate(text) ?? text : text;
};

// Writes only the changed columns. `original` holds what the person's form started from, so
// a value someone else has changed in the meantime is reported rather than overwritten.
async function updateEntry(env: Env, user: User, body: any) {
  const rownum = body?.row;
  if (!Number.isInteger(rownum) || !isObj(body?.values) || !Object.keys(body.values).length) {
    throw new HttpError(422, "Send a 'row' number and the 'values' to change.");
  }
  const values = await coerceRegisterValues(env, body.values, true);

  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const blHeader = hm.get("bl number");
  const rows = await loadRows(env);
  const target = rows.find((r) => r.rownum === rownum);
  if (!target) throw new HttpError(404, `Row ${rownum} is no longer in the register.`);
  const before = JSON.parse(target.data);
  const header = (column: string) => hm.get(column.toLowerCase()) ?? column;

  if (isObj(body.original)) {
    const conflicts = Object.keys(values).filter(
      (column) => column in body.original && comparable(column, body.original[column]) !== comparable(column, before[header(column)])
    );
    if (conflicts.length) {
      throw new HttpError(409, `Someone else changed ${conflicts.join(", ")} while you were editing. Reopen the entry to see the latest values.`, { conflicts });
    }
  }

  const checked = Object.fromEntries(["Exit No", "CHEQUE NUMBER"].filter((c) => c in values).map((c) => [c, values[c]]));
  rejectDuplicates(findDuplicates(rows, hm, checked, rownum), body.allowDuplicate === true);

  const data = { ...before };
  for (const [column, value] of Object.entries(values)) {
    if (value === null) delete data[header(column)];
    else data[header(column)] = value;
  }
  checkOrderChange(user, hm, before, data, await orderContext(env, rows, rownum));
  const changes = diffFields(before, data);
  if (!Object.keys(changes).length) return { success: true, row: rownum, fieldsUpdated: [] };
  await env.DB.batch([
    saveRowStmt(env, rownum, data, blHeader),
    auditStmt(env, user, "row.update", rownum, `Edited ${Object.keys(changes).join(", ")} on row ${rownum}`, changes),
    metaSet(env, "modified_at", new Date().toISOString()),
  ]);
  return { success: true, row: rownum, fieldsUpdated: Object.keys(changes) };
}

async function nextRownum(env: Env): Promise<number> {
  // Deleted rows keep their numbers so they can be restored to the same place.
  const top: any = await env.DB.prepare("SELECT MAX(n) AS n FROM (SELECT rownum AS n FROM rows UNION ALL SELECT rownum FROM deleted_rows)").first();
  return Math.max(2, Number(top?.n || 0) + 1);
}

function rowLabel(data: any): string {
  const find = (name: string) => {
    const key = Object.keys(data).find((k) => k.trim().toLowerCase() === name);
    return key ? cleanText(data[key]) : "";
  };
  const useful = (v: string) => (v && !PLACEHOLDER.test(v) ? v : "");
  const exit = useful(find("exit no"));
  const bl = useful(find("bl number"));
  const consignee = useful(find("consignee name"));
  return [exit && `Exit ${exit}`, bl && `BL ${bl}`, consignee].filter(Boolean).join(" · ") || "no reference";
}

/* ------------------------------------------------------------------ */
/* Orders: from the EST number to the PL number, one team at a time     */
/* ------------------------------------------------------------------ */

// The teams a person can belong to (several are allowed). An admin may do every team's steps.
// Customs has no order step: it runs the shipment side (register, tracking, scanned declarations,
// cheque refunds, arrival reminders) and files each order's export declarations under its EST.
const TEAMS = [
  { id: "customs", label: "Customs", does: "Uploads export declarations, tracks shipments and chases cheque refunds" },
  { id: "sales", label: "Sales", does: "Raises the EST number" },
  { id: "purchase", label: "Purchase", does: "Raises the PO with the PM expected date, then enters the date the PM is received" },
  { id: "production", label: "Production", does: "Enters the expected and actual production dates" },
  { id: "dispatch", label: "Dispatch", does: "Enters the expected and actual loading dates and the PL number" },
  { id: "accounts", label: "Accounts", does: "Enters the invoice number, then whether payment is received" },
];
const TEAM_IDS = TEAMS.map((t) => t.id);
const teamLabel = (id: string) => TEAMS.find((t) => t.id === id)?.label ?? id;
const parseTeams = (text: any) => String(text || "").split(",").filter((t) => TEAM_IDS.includes(t));

// An order's steps, strictly in this order: a step can be entered only once every step before
// it is complete (all its columns filled), and cleared only while no later step has anything.
// The values are columns of the order's register row, so the declaration, containers and cheque
// scanned later go on the same row. Purchase's PO gives the date the packaging material (PM) is
// expected at the plant; Purchase then enters the day the PM was received. The last step is the
// customer's payment against the invoice: it is done only once Accounts marks it Received
// ("Pending" is recorded, and the order keeps waiting for Accounts). INVOICE PAYMENT is not the
// register's PAYMENT STATUS, which is the payment to the shipping line.
const PAYMENT_CHOICES = ["Received", "Pending"];
const ORDER_STEPS: { id: string; team: string; label: string; columns: string[]; doneWhen?: string }[] = [
  { id: "est", team: "sales", label: "EST number", columns: ["EST NUMBER"] },
  { id: "pm-ordered", team: "purchase", label: "PO raised", columns: ["PM EXPECTED DATE"] },
  { id: "pm-received", team: "purchase", label: "PM received", columns: ["PM RECEIVED DATE"] },
  { id: "production-planned", team: "production", label: "Production planned", columns: ["PRODUCTION EXPECTED DATE"] },
  { id: "production-done", team: "production", label: "Production done", columns: ["PRODUCTION ACTUAL DATE"] },
  { id: "loading-planned", team: "dispatch", label: "Loading planned", columns: ["LOADING EXPECTED DATE"] },
  { id: "loading-done", team: "dispatch", label: "Loading done", columns: ["LOADING ACTUAL DATE"] },
  { id: "pl", team: "dispatch", label: "PL number", columns: ["PL NUMBER"] },
  { id: "invoice", team: "accounts", label: "Invoice number", columns: ["INVOICE NUMBER"] },
  { id: "payment", team: "accounts", label: "Payment", columns: ["INVOICE PAYMENT"], doneWhen: "Received" },
];
const ORDER_COLUMNS = ORDER_STEPS.flatMap((s) => s.columns);
// An order can be dispatched several times. The steps from loading on are a dispatch's: the order's
// own row is its first dispatch, and each further dispatch is a register row of its own with the
// same EST (orders.parent names the order's row), with its own loading dates, PL number, export
// declaration, invoice and payment. The steps before are the order's and are entered on its row.
const DISPATCH_FROM = ORDER_STEPS.findIndex((s) => s.id === "loading-planned");
const DISPATCH_STEPS = ORDER_STEPS.slice(DISPATCH_FROM);
const DISPATCH_COLUMNS = DISPATCH_STEPS.flatMap((s) => s.columns);
const ORDER_DATE_COLUMNS = ["PM ORDERED DATE", "PM EXPECTED DATE", "PM RECEIVED DATE", "PRODUCTION EXPECTED DATE", "PRODUCTION ACTUAL DATE", "LOADING EXPECTED DATE", "LOADING ACTUAL DATE"];

// A step done later than expected needs the reason for the delay: the PM received after its expected
// date, or production done after its expected date. The reason is a column of the order's row.
const DELAYS = [
  { step: "pm-received", actual: "PM RECEIVED DATE", expected: "PM EXPECTED DATE", reason: "PM DELAY REASON", what: "PM arrived" },
  { step: "production-done", actual: "PRODUCTION ACTUAL DATE", expected: "PRODUCTION EXPECTED DATE", reason: "PRODUCTION DELAY REASON", what: "production finished" },
];
const DELAY_COLUMNS = DELAYS.map((d) => d.reason);
// True when the actual date is after the expected one (both YYYY-MM-DD, or anything toIsoDate reads).
const isLate = (actual: any, expected: any) => {
  const a = toIsoDate(cleanText(actual)), e = toIsoDate(cleanText(expected));
  return Boolean(a && e && a > e);
};

// Register columns a team owns that are not an order step: only that team may change them, on any row.
const TEAM_COLUMNS = [
  { team: "purchase", label: "PM ordered date", column: "PM ORDERED DATE" },
  { team: "purchase", label: "reason for the PM delay", column: "PM DELAY REASON" },
  { team: "production", label: "reason for the production delay", column: "PRODUCTION DELAY REASON" },
];

const teamsOf = (user: User) => (user.role === "admin" ? TEAM_IDS : user.teams);
const inTeam = (user: User, team: string) => teamsOf(user).includes(team);

// The shipment side of the site (register, tracking, scanning, documents, refunds) is Customs'.
function requireCustoms(user: User) {
  if (!inTeam(user, "customs")) throw new HttpError(403, "Only Customs can open this page.");
}

const cellOf = (data: any, hm: Map<string, string>, column: string) => data[hm.get(column.toLowerCase()) ?? column];
const estKey = (value: any) => (isBlankCell(value) ? "" : cleanText(value).toUpperCase().replace(/\s+/g, ""));

// Each step's state on a row: done when all its columns are filled (or, for the payment, Received).
const stepsDone = (data: any, hm: Map<string, string>) =>
  ORDER_STEPS.map((step) =>
    step.columns.every((c) => {
      const value = cellOf(data, hm, c);
      return step.doneWhen ? cleanText(value).toLowerCase() === step.doneWhen.toLowerCase() : !isBlankCell(value);
    })
  );

// What the order rules need to know about a register row: whether it is an order's row or one of its
// further dispatches (and then the order's row, whose steps come first), whether the order is on
// hold, and how many further dispatches the order has.
type OrderCtx = { isOrder: boolean; orderRow: number | null; parent: any | null; held: boolean; cancelled: boolean; extra: number; posPending: number };
const NOT_ORDER: OrderCtx = { isOrder: false, orderRow: null, parent: null, held: false, cancelled: false, extra: 0, posPending: 0 };
// The PM is received once the first PO's (on the order's row) and every further PO's has arrived.
const PM_RECEIVED_STEP = ORDER_STEPS.findIndex((s) => s.id === "pm-received");

async function orderContext(env: Env, rows: RowRec[], rownum: number): Promise<OrderCtx> {
  const own: any = await env.DB.prepare("SELECT rownum, parent FROM orders WHERE rownum = ?").bind(rownum).first();
  if (!own) return NOT_ORDER;
  const orderRow: number = own.parent ?? own.rownum;
  const main: any = await env.DB.prepare(
    "SELECT held_at, cancelled_at, (SELECT COUNT(*) FROM orders c JOIN rows r ON r.rownum = c.rownum WHERE c.parent = o.rownum) AS extra, " +
      "(SELECT COUNT(*) FROM order_pos p WHERE p.order_row = o.rownum AND p.received IS NULL) AS pos_pending FROM orders o WHERE o.rownum = ?"
  ).bind(orderRow).first();
  const parentRec = own.parent ? rows.find((r) => r.rownum === own.parent) : undefined;
  return { isOrder: true, orderRow, parent: parentRec ? JSON.parse(parentRec.data) : own.parent ? {} : null, held: Boolean(main?.held_at), cancelled: Boolean(main?.cancelled_at), extra: Number(main?.extra ?? 0), posPending: Number(main?.pos_pending ?? 0) };
}

// Checks a change to a register row against the order rules, wherever it comes from (the Orders
// page, the entry form or a scan): only a step's team may change its columns, on any row; on an
// order the steps must also go in order.
function checkOrderChange(user: User, hm: Map<string, string>, before: any, after: any, ctx: OrderCtx) {
  for (const owned of TEAM_COLUMNS) {
    if (cleanText(cellOf(before, hm, owned.column)) !== cleanText(cellOf(after, hm, owned.column)) && !inTeam(user, owned.team)) {
      throw new HttpError(403, `Only ${teamLabel(owned.team)} can enter the ${owned.label}.`);
    }
  }
  // A date entered later than expected needs its reason (on any row, so the register form too).
  for (const d of DELAYS) {
    const changed = cleanText(cellOf(before, hm, d.actual)) !== cleanText(cellOf(after, hm, d.actual));
    if (changed && isLate(cellOf(after, hm, d.actual), cellOf(after, hm, d.expected)) && isBlankCell(cellOf(after, hm, d.reason))) {
      throw new HttpError(422, `The ${d.what} after the expected date: enter the reason for the delay.`, { needsReason: d.reason });
    }
  }
  // On a further dispatch the order's own steps are those of the order's row.
  const own = stepsDone(after, hm);
  const done = ctx.parent ? stepsDone(ctx.parent, hm).map((d, i) => (i < DISPATCH_FROM ? d : own[i])) : own;
  if (ctx.posPending) done[PM_RECEIVED_STEP] = false;
  ORDER_STEPS.forEach((step, i) => {
    const changed = step.columns.filter((c) => cleanText(cellOf(before, hm, c)) !== cleanText(cellOf(after, hm, c)));
    if (!changed.length) return;
    // Outside an order, Customs may also put the EST number on a shipment: it is on its documents.
    const customsEst = step.id === "est" && !ctx.isOrder && inTeam(user, "customs");
    if (!inTeam(user, step.team) && !customsEst) throw new HttpError(403, `Only ${teamLabel(step.team)} can enter the ${step.label}.`);
    if (!ctx.isOrder) return;
    if (ctx.cancelled) throw new HttpError(409, "This order is cancelled. Sales can reopen it.");
    if (ctx.held) throw new HttpError(409, "This order is on hold. Sales can take it off hold.");
    if (ctx.parent && i < DISPATCH_FROM) throw new HttpError(409, `The ${step.label} is entered on the order itself (row ${ctx.orderRow}), not on a further dispatch.`);
    if (step.id === "est" && ctx.extra) throw new HttpError(409, `The order has ${ctx.extra + 1} dispatches: use Change EST, which changes it on all of them.`);
    const entered = changed.some((c) => !isBlankCell(cellOf(after, hm, c)));
    const waiting = ORDER_STEPS.slice(0, i).find((_, j) => !done[j]);
    if (entered && waiting) throw new HttpError(409, `The ${step.label} step can be entered once the ${waiting.label} step is done.`);
    const cleared = changed.some((c) => isBlankCell(cellOf(after, hm, c)));
    const later = ORDER_STEPS.slice(i + 1).find((next) => next.columns.some((c) => !isBlankCell(cellOf(after, hm, c))));
    if (cleared && later) throw new HttpError(409, `The ${step.label} step cannot be cleared while the ${later.label} step is filled in.`);
  });
}

// Statements that add columns to the register's header list the first time they are written.
function newHeaderStmts(env: Env, headers: string[], columns: string[]) {
  const hm = headerMapOf(headers);
  const added = columns.filter((c) => !hm.has(c.toLowerCase()));
  return added.length ? [metaSet(env, "headers", JSON.stringify([...headers, ...added]))] : [];
}

function orderValue(column: string, raw: any): any {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  if (value.length > (DELAY_COLUMNS.includes(column) ? 300 : 80)) throw new HttpError(422, `'${column}' is too long.`);
  if (ORDER_DATE_COLUMNS.includes(column)) {
    const iso = toIsoDate(value);
    if (!iso) throw new HttpError(422, `'${column}' must be a valid date.`);
    return iso;
  }
  // As the entry form stores it: a plain number as a number (004598 -> 4598), anything else as text.
  if (column === "EST NUMBER") return /^\d{1,15}$/.test(value) ? Number(value) : value;
  if (column === "INVOICE PAYMENT") {
    const choice = PAYMENT_CHOICES.find((c) => c.toLowerCase() === value.toLowerCase());
    if (!choice) throw new HttpError(422, `Payment must be ${PAYMENT_CHOICES.join(" or ")}.`);
    return choice;
  }
  return value;
}

// One EST number is one order: refused when another order (not counting its own dispatches) already
// has it. Register rows are not checked: an EST can have several shipments, each with its own
// export declaration and documents, and they all carry the EST.
async function rejectTakenEst(env: Env, rows: RowRec[], hm: Map<string, string>, est: any, ignoreRow?: number) {
  const key = estKey(est);
  if (!key) return;
  const { results } = await env.DB.prepare("SELECT rownum FROM orders WHERE parent IS NULL AND cancelled_at IS NULL").all();
  const orderRows = new Set((results || []).map((o: any) => o.rownum));
  const other = rows.find((r) => r.rownum !== ignoreRow && orderRows.has(r.rownum) && estKey(cellOf(JSON.parse(r.data), hm, "EST NUMBER")) === key);
  if (other) throw new HttpError(409, `EST ${cleanText(est)} already has an order (row ${other.rownum}). Open it on the Orders page.`);
}

// Every order with its step values and its dispatches (the order's own row first, then each
// further dispatch row), what it is waiting for, and its exports: each register row with the
// order's EST number and an Exit No (a dispatch's row once Customs files its declaration, and one
// more row per further declaration under the same EST).
async function loadOrders(env: Env) {
  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const { results } = await env.DB.prepare(
    "SELECT o.rownum, o.parent, o.raised_at, o.raised_by, o.held_at, o.held_by, o.hold_reason, o.cancelled_at, o.cancelled_by, o.cancel_reason, r.data FROM orders o JOIN rows r ON r.rownum = o.rownum ORDER BY o.raised_at DESC"
  ).all();
  const textOf = (data: any, column: string) => (isBlankCell(cellOf(data, hm, column)) ? "" : cleanText(cellOf(data, hm, column)));
  const exportsByEst = new Map<string, any[]>();
  for (const r of await loadRows(env)) {
    const data = JSON.parse(r.data);
    const key = estKey(cellOf(data, hm, "EST NUMBER"));
    if (!key || !textOf(data, "Exit No")) continue;
    const list = exportsByEst.get(key) ?? [];
    list.push({
      row: r.rownum,
      exitNo: textOf(data, "Exit No"),
      date: toIsoDate(textOf(data, "Date")) ?? null,
      bl: textOf(data, "BL NUMBER"),
      containers: textOf(data, "Container No"),
      destination: textOf(data, "Destination"),
    });
    exportsByEst.set(key, list);
  }
  const all = (results || []) as any[];
  const { results: poRows } = await env.DB.prepare("SELECT id, order_row, expected, received, delay_reason, created_at, created_by FROM order_pos ORDER BY id").all();
  const posOf = new Map<number, any[]>();
  for (const p of (poRows || []) as any[]) posOf.set(p.order_row, [...(posOf.get(p.order_row) ?? []), p]);
  const childrenOf = new Map<number, any[]>();
  for (const r of all) if (r.parent) childrenOf.set(r.parent, [...(childrenOf.get(r.parent) ?? []), r]);
  const valuesOf = (data: any, columns: string[]) => Object.fromEntries(columns.map((c) => [c, isBlankCell(cellOf(data, hm, c)) ? null : cellOf(data, hm, c)]));

  return all.filter((r) => !r.parent).map((r: any) => {
    const data = JSON.parse(r.data);
    const done = stepsDone(data, hm);
    const text = (column: string) => textOf(data, column);
    // Every PO: the first from the order's row, then the further ones.
    const isoOf = (column: string) => (isBlankCell(cellOf(data, hm, column)) ? null : toIsoDate(cleanText(cellOf(data, hm, column))));
    const pos = [
      { n: 1, id: null, expected: isoOf("PM EXPECTED DATE"), received: isoOf("PM RECEIVED DATE"), delayReason: text("PM DELAY REASON") },
      ...(posOf.get(r.rownum) ?? []).map((p, k) => ({ n: k + 2, id: p.id, expected: p.expected, received: p.received, delayReason: p.delay_reason || "", createdBy: p.created_by })),
    ];
    if (pos.some((p) => !p.received)) done[PM_RECEIVED_STEP] = false;
    const held = r.held_at ? { at: r.held_at, by: r.held_by, reason: r.hold_reason || "" } : null;
    const cancelled = r.cancelled_at ? { at: r.cancelled_at, by: r.cancelled_by, reason: r.cancel_reason || "" } : null;
    const orderNext = ORDER_STEPS.slice(0, DISPATCH_FROM).find((_, i) => !done[i]) ?? null;
    const dispatchRows = [{ rownum: r.rownum, data }, ...(childrenOf.get(r.rownum) ?? []).sort((a, b) => a.rownum - b.rownum).map((c) => ({ rownum: c.rownum, data: JSON.parse(c.data) }))];
    const dispatches = dispatchRows.map((d, k) => {
      const ddone = stepsDone(d.data, hm).slice(DISPATCH_FROM);
      const next = orderNext ? null : DISPATCH_STEPS.find((_, i) => !ddone[i]) ?? null;
      return {
        row: d.rownum,
        n: k + 1,
        values: valuesOf(d.data, DISPATCH_COLUMNS),
        done: ddone,
        exitNo: textOf(d.data, "Exit No"),
        nextStep: next?.id ?? null,
        waitingFor: next?.team ?? null,
      };
    });
    // Everyone the order is waiting for now: one team for the order's own steps, or each dispatch's
    // next team, and Customs for each loaded dispatch with no declaration yet. Nobody while on hold.
    const waiting = held || cancelled ? [] : orderNext
      ? [{ team: orderNext.team, step: orderNext.id, row: r.rownum, n: null }]
      : dispatches.flatMap((d) => [
          ...(d.nextStep ? [{ team: d.waitingFor, step: d.nextStep, row: d.row, n: d.n }] : []),
          ...(d.values["LOADING ACTUAL DATE"] && !d.exitNo ? [{ team: "customs", step: "export-docs", row: d.row, n: d.n }] : []),
        ]);
    const first = orderNext ?? DISPATCH_STEPS.find((s) => dispatches.some((d) => d.nextStep === s.id)) ?? null;
    return {
      row: r.rownum,
      raisedAt: r.raised_at,
      raisedBy: r.raised_by,
      consignee: text("CONSIGNEE NAME"),
      agent: text("Agent Name"),
      exitNo: text("Exit No"),
      values: valuesOf(data, [...ORDER_COLUMNS, ...DELAY_COLUMNS]),
      done,
      held,
      cancelled,
      pos,
      dispatches,
      waiting,
      // The earliest step still open anywhere on the order; null once every dispatch is paid.
      nextStep: first?.id ?? null,
      waitingFor: first?.team ?? null,
      exports: (exportsByEst.get(estKey(cellOf(data, hm, "EST NUMBER"))) ?? []).sort((a, b) => a.row - b.row),
    };
  });
}

// The order (its register row) an EST number belongs to, if any.
async function orderRowForEst(env: Env, rows: RowRec[], hm: Map<string, string>, est: any): Promise<number | null> {
  const key = estKey(est);
  if (!key) return null;
  const { results } = await env.DB.prepare("SELECT rownum FROM orders").all();
  const orderRows = new Set((results || []).map((o: any) => o.rownum));
  return rows.find((r) => orderRows.has(r.rownum) && estKey(cellOf(JSON.parse(r.data), hm, "EST NUMBER")) === key)?.rownum ?? null;
}

async function listOrders(env: Env, user: User) {
  const orders = await loadOrders(env);
  // myTeams are the person's own teams (what "waiting for me" counts); an admin may still do every step.
  return { teams: TEAMS, steps: ORDER_STEPS, myTeams: user.teams, orders };
}

// Sales raises an order: a new register row with the EST number (and the consignee and agent if known).
async function createOrder(env: Env, user: User, body: any) {
  if (!inTeam(user, "sales")) throw new HttpError(403, "Only Sales can raise an EST number.");
  const est = orderValue("EST NUMBER", body?.est);
  if (est === null) throw new HttpError(422, "Enter the EST number.");
  const consignee = typeof body?.consignee === "string" ? body.consignee.trim().replace(/\s+/g, " ").slice(0, 200) : "";
  const agent = typeof body?.agent === "string" && body.agent.trim() ? await masterAgentName(env, body.agent) : "";

  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  await rejectTakenEst(env, await loadRows(env), hm, est);

  const named = (column: string) => hm.get(column.toLowerCase()) ?? column;
  const data: Record<string, any> = { [named("EST NUMBER")]: est };
  if (consignee) data[named("CONSIGNEE NAME")] = consignee;
  if (agent) data[named("Agent Name")] = agent;
  const rownum = await nextRownum(env);
  const now = new Date().toISOString();
  await env.DB.batch([
    ...newHeaderStmts(env, headers, Object.keys(data)),
    env.DB.prepare("INSERT INTO rows(rownum, bl_key, data) VALUES (?, '', ?)").bind(rownum, JSON.stringify(data)),
    env.DB.prepare("INSERT INTO orders(rownum, raised_at, raised_by) VALUES (?, ?, ?)").bind(rownum, now, user.username),
    auditStmt(env, user, "order.create", rownum, `Raised EST ${cleanText(est)} as row ${rownum}`, diffFields({}, data)),
    metaSet(env, "modified_at", now),
  ]);
  return { success: true, row: rownum };
}

// A team enters its step on an order. `original` is what the person's form started from, so a
// value someone else changed meanwhile is reported rather than overwritten.
async function updateOrder(env: Env, user: User, body: any) {
  const rownum = body?.row;
  if (!Number.isInteger(rownum) || !isObj(body?.values) || !Object.keys(body.values).length) {
    throw new HttpError(422, "Send a 'row' number and the 'values' to change.");
  }
  const values: Record<string, any> = {};
  for (const [column, raw] of Object.entries(body.values)) {
    if (!ORDER_COLUMNS.includes(column) && !DELAY_COLUMNS.includes(column)) throw new HttpError(422, `'${column}' is not an order step.`);
    values[column] = orderValue(column, raw);
  }
  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const rows = await loadRows(env);
  const ctx = await orderContext(env, rows, rownum);
  if (!ctx.isOrder) throw new HttpError(404, `Row ${rownum} is not an order.`);
  const target = rows.find((r) => r.rownum === rownum);
  if (!target) throw new HttpError(404, `Row ${rownum} is no longer in the register.`);
  const before = JSON.parse(target.data);
  const header = (column: string) => hm.get(column.toLowerCase()) ?? column;
  const comparableOrder = (column: string, value: any) => {
    const text = cleanText(value);
    return ORDER_DATE_COLUMNS.includes(column) ? toIsoDate(text) ?? text : text;
  };

  if (isObj(body.original)) {
    const conflicts = Object.keys(values).filter(
      (column) => column in body.original && comparableOrder(column, body.original[column]) !== comparableOrder(column, before[header(column)])
    );
    if (conflicts.length) {
      throw new HttpError(409, `Someone else changed ${conflicts.join(", ")} meanwhile. Reopen the order to see the latest values.`, { conflicts });
    }
  }
  if ("EST NUMBER" in values) {
    if (values["EST NUMBER"] === null) throw new HttpError(422, "An order needs its EST number.");
    await rejectTakenEst(env, rows, hm, values["EST NUMBER"], rownum);
  }

  const after = { ...before };
  for (const [column, value] of Object.entries(values)) {
    if (value === null) delete after[header(column)];
    else after[header(column)] = value;
  }
  checkOrderChange(user, hm, before, after, ctx);
  const changes = diffFields(before, after);
  if (!Object.keys(changes).length) return { success: true, row: rownum, fieldsUpdated: [] };
  const est = cleanText(cellOf(after, hm, "EST NUMBER"));
  await env.DB.batch([
    ...newHeaderStmts(env, headers, Object.keys(values).map(header)),
    saveRowStmt(env, rownum, after, hm.get("bl number")),
    auditStmt(env, user, "order.update", rownum, `Entered ${Object.keys(changes).join(", ")} on EST ${est} (row ${rownum})`, changes),
    metaSet(env, "modified_at", new Date().toISOString()),
  ]);
  return { success: true, row: rownum, fieldsUpdated: Object.keys(changes) };
}

// Sales puts an order on hold (with an optional reason) or takes it off hold. While on hold no team
// can enter a step on it or add a dispatch, and nobody is notified about it.
async function holdOrder(env: Env, user: User, body: any) {
  if (!inTeam(user, "sales")) throw new HttpError(403, "Only Sales can put an order on hold.");
  const rownum = body?.row;
  if (!Number.isInteger(rownum) || typeof body?.hold !== "boolean") throw new HttpError(422, "Send the order's 'row' and 'hold' (true or false).");
  const order: any = await env.DB.prepare("SELECT o.rownum, o.parent, o.held_at, o.cancelled_at, r.data FROM orders o JOIN rows r ON r.rownum = o.rownum WHERE o.rownum = ?").bind(rownum).first();
  if (!order || order.parent) throw new HttpError(404, `Row ${rownum} is not an order.`);
  if (order.cancelled_at) throw new HttpError(409, "This order is cancelled. Reopen it first.");
  const { headers } = await loadHeaders(env);
  const est = cleanText(cellOf(JSON.parse(order.data), headerMapOf(headers), "EST NUMBER"));
  const reason = typeof body.reason === "string" ? body.reason.trim().replace(/\s+/g, " ").slice(0, 200) : "";
  if (body.hold === Boolean(order.held_at)) return { success: true, row: rownum };
  const now = new Date().toISOString();
  await env.DB.batch([
    body.hold
      ? env.DB.prepare("UPDATE orders SET held_at = ?, held_by = ?, hold_reason = ? WHERE rownum = ?").bind(now, user.username, reason || null, rownum)
      : env.DB.prepare("UPDATE orders SET held_at = NULL, held_by = NULL, hold_reason = NULL WHERE rownum = ?").bind(rownum),
    auditStmt(env, user, body.hold ? "order.hold" : "order.release", rownum, body.hold ? `Put EST ${est} on hold${reason ? `: ${reason}` : ""}` : `Took EST ${est} off hold`),
    metaSet(env, "modified_at", now),
  ]);
  return { success: true, row: rownum };
}

// Purchase raises a further PO on an order, with the date its PM is expected, once the first PO is
// raised and until production is done. Production then waits for every PO's PM.
async function orderForPo(env: Env, rownum: any) {
  if (!Number.isInteger(rownum)) throw new HttpError(422, "Send the order's 'row'.");
  const order: any = await env.DB.prepare("SELECT o.rownum, o.parent, o.held_at, o.cancelled_at, r.data FROM orders o JOIN rows r ON r.rownum = o.rownum WHERE o.rownum = ?").bind(rownum).first();
  if (!order || order.parent) throw new HttpError(404, `Row ${rownum} is not an order.`);
  if (order.cancelled_at) throw new HttpError(409, "This order is cancelled. Sales can reopen it.");
  if (order.held_at) throw new HttpError(409, "This order is on hold. Sales can take it off hold.");
  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const data = JSON.parse(order.data);
  return { data, hm, est: cleanText(cellOf(data, hm, "EST NUMBER")) };
}

async function addPo(env: Env, user: User, body: any) {
  if (!inTeam(user, "purchase")) throw new HttpError(403, "Only Purchase can raise a PO.");
  const expected = orderValue("PM EXPECTED DATE", body?.expected);
  if (expected === null) throw new HttpError(422, "Enter the date the PM is expected at the plant.");
  const { data, hm, est } = await orderForPo(env, body?.row);
  if (isBlankCell(cellOf(data, hm, "PM EXPECTED DATE"))) throw new HttpError(409, "Raise the first PO first.");
  if (!isBlankCell(cellOf(data, hm, "PRODUCTION ACTUAL DATE"))) throw new HttpError(409, "Production is already done on this order.");
  const count: any = await env.DB.prepare("SELECT COUNT(*) AS n FROM order_pos WHERE order_row = ?").bind(body.row).first();
  const n = Number(count?.n ?? 0) + 2;
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO order_pos(order_row, expected, received, created_at, created_by) VALUES (?, ?, NULL, ?, ?)").bind(body.row, expected, now, user.username),
    auditStmt(env, user, "order.po", body.row, `Raised PO ${n} on EST ${est}: PM expected ${expected}`),
    metaSet(env, "modified_at", now),
  ]);
  return { success: true, row: body.row, po: n };
}

// Purchase changes a further PO's expected date or enters (or clears) the date its PM was received.
async function updatePo(env: Env, user: User, body: any) {
  if (!inTeam(user, "purchase")) throw new HttpError(403, "Only Purchase can change a PO.");
  const po: any = Number.isInteger(body?.id) ? await env.DB.prepare("SELECT * FROM order_pos WHERE id = ?").bind(body.id).first() : null;
  if (!po) throw new HttpError(404, "That PO is no longer on the order.");
  const { data, hm, est } = await orderForPo(env, po.order_row);
  const expected = "expected" in body ? orderValue("PM EXPECTED DATE", body.expected) : po.expected;
  const received = "received" in body ? orderValue("PM RECEIVED DATE", body.received) : po.received;
  if (expected === null) throw new HttpError(422, "A PO needs the date its PM is expected.");
  const reason = "delayReason" in body ? (String(body.delayReason ?? "").trim().replace(/\s+/g, " ").slice(0, 300) || null) : po.delay_reason;
  if (received && received !== po.received && isLate(received, expected) && !reason) {
    throw new HttpError(422, "The PM arrived after the expected date: enter the reason for the delay.", { needsReason: "delayReason" });
  }
  if (po.received && !received && !isBlankCell(cellOf(data, hm, "PRODUCTION EXPECTED DATE"))) {
    throw new HttpError(409, "The PM received date cannot be cleared: production is already planned.");
  }
  if (expected === po.expected && received === po.received && reason === po.delay_reason) return { success: true };
  const changes: Record<string, any> = {};
  if (reason !== po.delay_reason) changes["PM DELAY REASON"] = { from: po.delay_reason, to: reason };
  if (expected !== po.expected) changes["PM EXPECTED DATE"] = { from: po.expected, to: expected };
  if (received !== po.received) changes["PM RECEIVED DATE"] = { from: po.received, to: received };
  await env.DB.batch([
    env.DB.prepare("UPDATE order_pos SET expected = ?, received = ?, delay_reason = ? WHERE id = ?").bind(expected, received, reason, po.id),
    auditStmt(env, user, "order.po", po.order_row, `Changed a PO on EST ${est}: ${Object.keys(changes).join(", ")}`, changes),
    metaSet(env, "modified_at", new Date().toISOString()),
  ]);
  return { success: true };
}

// A further PO raised by mistake: Purchase removes it while its PM has not arrived.
async function removePo(env: Env, user: User, body: any) {
  if (!inTeam(user, "purchase")) throw new HttpError(403, "Only Purchase can remove a PO.");
  const po: any = Number.isInteger(body?.id) ? await env.DB.prepare("SELECT * FROM order_pos WHERE id = ?").bind(body.id).first() : null;
  if (!po) throw new HttpError(404, "That PO is no longer on the order.");
  if (po.received) throw new HttpError(409, "Its PM has been received: clear that date first to remove the PO.");
  const { est } = await orderForPo(env, po.order_row);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM order_pos WHERE id = ?").bind(po.id),
    auditStmt(env, user, "order.po", po.order_row, `Removed a PO from EST ${est} (PM expected ${po.expected})`),
    metaSet(env, "modified_at", new Date().toISOString()),
  ]);
  return { success: true };
}

// Sales cancels an order (with an optional reason) or reopens it. A cancelled order stays on record,
// on its register rows, but no team can enter a step on it and nobody is notified; its EST may be
// raised again as a new order. Reopening is refused if another order has taken the EST meanwhile.
async function cancelOrder(env: Env, user: User, body: any) {
  if (!inTeam(user, "sales")) throw new HttpError(403, "Only Sales can cancel an order.");
  const rownum = body?.row;
  if (!Number.isInteger(rownum) || typeof body?.cancel !== "boolean") throw new HttpError(422, "Send the order's 'row' and 'cancel' (true or false).");
  const order: any = await env.DB.prepare("SELECT o.rownum, o.parent, o.cancelled_at, r.data FROM orders o JOIN rows r ON r.rownum = o.rownum WHERE o.rownum = ?").bind(rownum).first();
  if (!order || order.parent) throw new HttpError(404, `Row ${rownum} is not an order.`);
  if (body.cancel === Boolean(order.cancelled_at)) return { success: true, row: rownum };
  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const estValue = cellOf(JSON.parse(order.data), hm, "EST NUMBER");
  const est = cleanText(estValue);
  if (!body.cancel) await rejectTakenEst(env, await loadRows(env), hm, estValue, rownum);
  const reason = typeof body.reason === "string" ? body.reason.trim().replace(/\s+/g, " ").slice(0, 200) : "";
  const now = new Date().toISOString();
  await env.DB.batch([
    body.cancel
      ? env.DB.prepare("UPDATE orders SET cancelled_at = ?, cancelled_by = ?, cancel_reason = ?, held_at = NULL, held_by = NULL, hold_reason = NULL WHERE rownum = ?").bind(now, user.username, reason || null, rownum)
      : env.DB.prepare("UPDATE orders SET cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL WHERE rownum = ?").bind(rownum),
    auditStmt(env, user, body.cancel ? "order.cancel" : "order.reopen", rownum, body.cancel ? `Cancelled EST ${est}${reason ? `: ${reason}` : ""}` : `Reopened EST ${est}`),
    metaSet(env, "modified_at", now),
  ]);
  return { success: true, row: rownum };
}

// Sales corrects an order's EST number. It changes on every register row that carries the old EST:
// the order's row, its further dispatches and its export declarations, so they stay together.
async function changeOrderEst(env: Env, user: User, body: any) {
  if (!inTeam(user, "sales")) throw new HttpError(403, "Only Sales can change an EST number.");
  const rownum = body?.row;
  if (!Number.isInteger(rownum)) throw new HttpError(422, "Send the order's 'row'.");
  const est = orderValue("EST NUMBER", body?.est);
  if (est === null) throw new HttpError(422, "Enter the new EST number.");
  const order: any = await env.DB.prepare("SELECT rownum, parent, cancelled_at FROM orders WHERE rownum = ?").bind(rownum).first();
  if (!order || order.parent) throw new HttpError(404, `Row ${rownum} is not an order.`);
  if (order.cancelled_at) throw new HttpError(409, "This order is cancelled. Reopen it first.");

  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const blHeader = hm.get("bl number");
  const named = (column: string) => hm.get(column.toLowerCase()) ?? column;
  const rows = await loadRows(env);
  const main = rows.find((r) => r.rownum === rownum);
  if (!main) throw new HttpError(404, `Row ${rownum} is no longer in the register.`);
  const oldValue = cellOf(JSON.parse(main.data), hm, "EST NUMBER");
  const oldKey = estKey(oldValue);
  if (estKey(est) === oldKey) return { success: true, row: rownum, rowsUpdated: [] };
  await rejectTakenEst(env, rows, hm, est, rownum);

  const targets = rows.filter((r) => r.rownum === rownum || (oldKey && estKey(cellOf(JSON.parse(r.data), hm, "EST NUMBER")) === oldKey));
  const stmts: any[] = [];
  for (const r of targets) {
    const before = JSON.parse(r.data);
    const after = { ...before, [named("EST NUMBER")]: est };
    stmts.push(
      saveRowStmt(env, r.rownum, after, blHeader),
      auditStmt(env, user, "order.est", r.rownum, `Changed EST ${cleanText(oldValue)} to ${cleanText(est)} on row ${r.rownum}`, diffFields(before, after))
    );
  }
  stmts.push(metaSet(env, "modified_at", new Date().toISOString()));
  await env.DB.batch(stmts);
  return { success: true, row: rownum, rowsUpdated: targets.map((r) => r.rownum) };
}

// Dispatch adds a further dispatch to an order once production is done: a new register row with the
// order's EST, consignee and agent, and its expected loading date. Each dispatch then gets its own
// loading date, PL number, export declaration, invoice and payment.
async function addDispatch(env: Env, user: User, body: any) {
  if (!inTeam(user, "dispatch")) throw new HttpError(403, "Only Dispatch can add a dispatch.");
  const rownum = body?.row;
  if (!Number.isInteger(rownum)) throw new HttpError(422, "Send the order's 'row'.");
  const loadingExpected = orderValue("LOADING EXPECTED DATE", body?.loadingExpected);
  if (loadingExpected === null) throw new HttpError(422, "Enter the date this dispatch is expected to load.");
  const order: any = await env.DB.prepare("SELECT rownum, parent, held_at, cancelled_at FROM orders WHERE rownum = ?").bind(rownum).first();
  if (!order || order.parent) throw new HttpError(404, `Row ${rownum} is not an order.`);
  if (order.cancelled_at) throw new HttpError(409, "This order is cancelled. Sales can reopen it.");
  if (order.held_at) throw new HttpError(409, "This order is on hold. Sales can take it off hold.");

  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const rows = await loadRows(env);
  const main = rows.find((r) => r.rownum === rownum);
  if (!main) throw new HttpError(404, `Row ${rownum} is no longer in the register.`);
  const data = JSON.parse(main.data);
  if (!stepsDone(data, hm)[DISPATCH_FROM - 1]) throw new HttpError(409, "A dispatch can be added once production is done.");
  const { results } = await env.DB.prepare("SELECT o.rownum, r.data FROM orders o JOIN rows r ON r.rownum = o.rownum WHERE o.parent = ?").bind(rownum).all();
  const existing = [data, ...(results || []).map((c: any) => JSON.parse(c.data))];
  if (existing.some((d) => isBlankCell(cellOf(d, hm, "LOADING EXPECTED DATE")))) {
    throw new HttpError(409, "Enter the expected loading date of the dispatches already on this order first.");
  }

  const named = (column: string) => hm.get(column.toLowerCase()) ?? column;
  const copy: Record<string, any> = { [named("EST NUMBER")]: cellOf(data, hm, "EST NUMBER") };
  for (const column of ["CONSIGNEE NAME", "Agent Name"]) if (!isBlankCell(cellOf(data, hm, column))) copy[named(column)] = cellOf(data, hm, column);
  copy[named("LOADING EXPECTED DATE")] = loadingExpected;
  const est = cleanText(copy[named("EST NUMBER")]);
  const row = await nextRownum(env);
  const now = new Date().toISOString();
  await env.DB.batch([
    ...newHeaderStmts(env, headers, Object.keys(copy)),
    env.DB.prepare("INSERT INTO rows(rownum, bl_key, data) VALUES (?, '', ?)").bind(row, JSON.stringify(copy)),
    env.DB.prepare("INSERT INTO orders(rownum, raised_at, raised_by, parent) VALUES (?, ?, ?, ?)").bind(row, now, user.username, rownum),
    auditStmt(env, user, "order.dispatch", row, `Added dispatch ${existing.length + 1} to EST ${est} as row ${row}`, diffFields({}, copy)),
    metaSet(env, "modified_at", now),
  ]);
  return { success: true, row, dispatch: existing.length + 1 };
}

/* ------------------------------------------------------------------ */
/* Audit trail                                                         */
/* ------------------------------------------------------------------ */

function diffFields(before: Record<string, any>, after: Record<string, any>) {
  const changes: Record<string, { from: any; to: any }> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const from = before[key] ?? null;
    const to = after[key] ?? null;
    if (String(from) !== String(to)) changes[key] = { from, to };
  }
  return changes;
}

// Returned as a statement so it commits in the same batch as the change it records.
function auditStmt(env: Env, user: User, action: string, entityId: string | number, summary: string, changes?: Record<string, unknown>) {
  return env.DB.prepare("INSERT INTO audit_log(at, username, action, entity_id, summary, changes) VALUES (?, ?, ?, ?, ?, ?)").bind(
    new Date().toISOString(),
    user.username,
    action,
    String(entityId),
    summary,
    changes && Object.keys(changes).length ? JSON.stringify(changes) : null
  );
}

async function listAudit(env: Env, url: URL) {
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 100, 1), 500);
  const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
  const query = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  const { results } = await env.DB.prepare(
    `SELECT id, at, username, action, entity_id, summary, changes FROM audit_log
     WHERE ?1 = '' OR username LIKE ?2 ESCAPE '\\' OR summary LIKE ?2 ESCAPE '\\' OR action LIKE ?2 ESCAPE '\\' OR changes LIKE ?2 ESCAPE '\\'
     ORDER BY id DESC LIMIT ?3 OFFSET ?4`
  ).bind(query, pattern, limit + 1, offset).all();
  const rows = results || [];
  return {
    hasMore: rows.length > limit,
    entries: rows.slice(0, limit).map((r: any) => ({
      id: r.id,
      at: r.at,
      username: r.username,
      action: r.action,
      entityId: r.entity_id,
      summary: r.summary,
      changes: r.changes ? JSON.parse(r.changes) : null,
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Sign-in, sessions and roles                                         */
/* ------------------------------------------------------------------ */

// role "user" is a team member: what they may enter is set by `teams` (see TEAMS). An admin may do everything.
type User = { id: number; username: string; displayName: string; role: "admin" | "user"; teams: string[]; mustChange: boolean };

const SESSION_COOKIE = "kenzol_session";
const SESSION_DAYS = 7;
// 100,000 is the most Workers allows, but it takes more CPU than the free plan's 10 ms per request.
// PASSWORD_ITERATIONS in wrangler.jsonc lowers it there; raising it again strengthens each stored
// password the next time that person signs in.
const MAX_PBKDF2_ITERATIONS = 100000;
let PBKDF2_ITERATIONS = MAX_PBKDF2_ITERATIONS;
function configurePasswordCost(env: Env) {
  const wanted = Math.floor(Number(env.PASSWORD_ITERATIONS));
  PBKDF2_ITERATIONS = wanted >= 5000 && wanted <= MAX_PBKDF2_ITERATIONS ? wanted : MAX_PBKDF2_ITERATIONS;
}
const MIN_PASSWORD = 10;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const BOOTSTRAP_USERNAME = "admin";

const toHex = (bytes: ArrayBuffer | Uint8Array) => [...new Uint8Array(bytes as ArrayBuffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) || [], (h) => parseInt(h, 16));

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return toHex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as any, iterations }, key, 256));
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${await pbkdf2(password, salt, PBKDF2_ITERATIONS)}`;
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, iterations, salt, hash] = stored.split("$");
  return sameText(await pbkdf2(password, fromHex(salt), Number(iterations)), hash);
}

const sha256 = async (text: string) => toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

function checkNewPassword(password: any) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD || password.length > 200) {
    throw new HttpError(422, `Passwords must be at least ${MIN_PASSWORD} characters.`);
  }
}

function cookieHeader(url: URL, value: string, maxAge: number): string {
  const secure = url.protocol === "https:" ? " Secure;" : "";
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly;${secure} SameSite=Strict; Max-Age=${maxAge}`;
}

function sessionToken(request: Request): string {
  const match = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([a-f0-9]+)`));
  return match ? match[1] : "";
}

async function currentUser(env: Env, request: Request): Promise<User | null> {
  const token = sessionToken(request);
  if (!token) return null;
  const row: any = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.role, u.teams, u.must_change FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`
  ).bind(await sha256(token), new Date().toISOString()).first();
  return row ? userFromRow(row) : null;
}

const userFromRow = (row: any): User => ({ id: row.id, username: row.username, displayName: row.display_name, role: row.role, teams: parseTeams(row.teams), mustChange: Boolean(row.must_change) });
const publicUser = (user: User) => ({ id: user.id, username: user.username, displayName: user.displayName, role: user.role, teams: user.teams, mustChange: user.mustChange });

// The first admin comes from a secret, so nobody can claim the account by reaching the site first.
async function bootstrapAdmin(env: Env, username: string, password: string): Promise<any> {
  const secret = (env.BOOTSTRAP_ADMIN_PASSWORD || "").trim();
  if (secret.length < MIN_PASSWORD || username.toLowerCase() !== BOOTSTRAP_USERNAME || !sameText(password, secret)) return null;
  const count: any = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first();
  if (count.n > 0) return null;
  await env.DB.prepare("INSERT INTO users(username, display_name, password_hash, role, active, must_change, created_at) VALUES (?, ?, ?, 'admin', 1, 1, ?)")
    .bind(BOOTSTRAP_USERNAME, "Administrator", await hashPassword(password), new Date().toISOString())
    .run();
  return env.DB.prepare("SELECT * FROM users WHERE username = ?").bind(BOOTSTRAP_USERNAME).first();
}

async function login(env: Env, request: Request, url: URL) {
  const body = await readJson(request);
  const username = typeof body?.username === "string" ? body.username.trim().slice(0, 80) : "";
  const password = typeof body?.password === "string" ? body.password.slice(0, 200) : "";
  if (!username || !password) throw new HttpError(422, "Enter your username and password.");

  const key = `${username.toLowerCase()}|${request.headers.get("cf-connecting-ip") || "local"}`;
  const now = Date.now();
  const failure: any = await env.DB.prepare("SELECT count, first_at FROM login_failures WHERE key = ?").bind(key).first();
  const inWindow = failure && now - Date.parse(failure.first_at) < FAILURE_WINDOW_MS;
  if (inWindow && failure.count >= MAX_FAILURES) throw new HttpError(429, "Too many failed attempts. Try again in 15 minutes.");

  let row: any = await env.DB.prepare("SELECT * FROM users WHERE username = ?").bind(username).first();
  let valid = row ? await verifyPassword(password, row.password_hash) : false;
  if (!row) {
    row = await bootstrapAdmin(env, username, password);
    valid = Boolean(row);
    // Same work as a real check, so response time does not reveal which usernames exist.
    if (!row) await pbkdf2(password, new Uint8Array(16), PBKDF2_ITERATIONS);
  }

  if (!row || !valid || !row.active) {
    const count = inWindow ? failure.count + 1 : 1;
    const firstAt = inWindow ? failure.first_at : new Date(now).toISOString();
    await env.DB.prepare("INSERT OR REPLACE INTO login_failures(key, count, first_at) VALUES (?, ?, ?)").bind(key, count, firstAt).run();
    throw new HttpError(401, "Incorrect username or password.");
  }

  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const user = userFromRow(row);
  // A password stored at a lower cost than the current setting is re-hashed now that we have it.
  const storedCost = Number(String(row.password_hash).split("$")[1]);
  const rehash = storedCost < PBKDF2_ITERATIONS ? [env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(password), row.id)] : [];
  await env.DB.batch([
    ...rehash,
    env.DB.prepare("DELETE FROM login_failures WHERE key = ?").bind(key),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(new Date(now).toISOString()),
    env.DB.prepare("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), row.id, new Date(now + SESSION_DAYS * 86400000).toISOString()),
    auditStmt(env, user, "auth.login", row.id, `${row.username} signed in`),
  ]);
  return json({ user: publicUser(user) }, 200, { "set-cookie": cookieHeader(url, token, SESSION_DAYS * 86400) });
}

async function logout(env: Env, request: Request, url: URL) {
  const token = sessionToken(request);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ success: true }, 200, { "set-cookie": cookieHeader(url, "", 0) });
}

async function changePassword(env: Env, request: Request, user: User, body: any) {
  checkNewPassword(body?.newPassword);
  const row: any = await env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first();
  if (typeof body?.currentPassword !== "string" || !(await verifyPassword(body.currentPassword, row.password_hash))) {
    throw new HttpError(422, "Your current password is not correct.");
  }
  if (body.newPassword === body.currentPassword) throw new HttpError(422, "Choose a password different from the current one.");
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?").bind(await hashPassword(body.newPassword), user.id),
    // Any other device signed in with the old password is signed out.
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").bind(user.id, await sha256(sessionToken(request))),
    auditStmt(env, user, "user.password", user.id, `${user.username} changed their password`),
  ]);
  return { user: publicUser({ ...user, mustChange: false }) };
}

/* ---------- Users (admin) ---------- */

async function listUsers(env: Env) {
  const { results } = await env.DB.prepare("SELECT id, username, display_name, role, teams, active, must_change, created_at FROM users ORDER BY username").all();
  return {
    teams: TEAMS,
    users: (results || []).map((u: any) => ({ id: u.id, username: u.username, displayName: u.display_name, role: u.role, teams: parseTeams(u.teams), active: Boolean(u.active), mustChange: Boolean(u.must_change), createdAt: u.created_at })),
  };
}

const checkRole = (role: any) => {
  if (role !== "admin" && role !== "user") throw new HttpError(422, "Role must be admin or user.");
};

// A list of team ids, checked and in TEAMS order.
function checkTeams(teams: any): string[] {
  if (!Array.isArray(teams) || !teams.every((t) => TEAM_IDS.includes(t))) {
    throw new HttpError(422, `Teams must be some of: ${TEAM_IDS.join(", ")}.`);
  }
  return TEAM_IDS.filter((t) => teams.includes(t));
}

const accessText = (role: string, teams: string[]) => (role === "admin" ? "admin" : teams.map(teamLabel).join(", ") || "no team");

async function createUser(env: Env, admin: User, body: any) {
  const username = typeof body?.username === "string" ? body.username.trim() : "";
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new HttpError(422, "Usernames are 3 to 40 letters, numbers, dots, dashes or underscores.");
  const displayName = typeof body?.displayName === "string" && body.displayName.trim() ? body.displayName.trim().slice(0, 80) : username;
  checkRole(body?.role);
  const teams = checkTeams(body?.teams ?? []);
  if (body.role !== "admin" && !teams.length) throw new HttpError(422, "Choose at least one team, or make this person an admin.");
  checkNewPassword(body?.password);
  const taken = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(username).first();
  if (taken) throw new HttpError(409, `The username '${username}' is already taken.`);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users(username, display_name, password_hash, role, teams, active, must_change, created_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?)").bind(username, displayName, await hashPassword(body.password), body.role, teams.join(","), new Date().toISOString()),
    auditStmt(env, admin, "user.create", username, `Created user ${username} (${accessText(body.role, teams)})`),
  ]);
  return { success: true };
}

async function updateUser(env: Env, admin: User, body: any) {
  const id = body?.id;
  if (!Number.isInteger(id)) throw new HttpError(422, "Send the user 'id'.");
  const target: any = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
  if (!target) throw new HttpError(404, "That user no longer exists.");

  const sets: string[] = [];
  const binds: any[] = [];
  const said: string[] = [];
  let revoke = false;
  if (body.role !== undefined && body.role !== target.role) {
    checkRole(body.role);
    sets.push("role = ?");
    binds.push(body.role);
    said.push(body.role === "admin" ? "made admin" : "no longer admin");
  }
  if (typeof body.displayName === "string" && body.displayName.trim() && body.displayName.trim().slice(0, 80) !== target.display_name) {
    const displayName = body.displayName.trim().slice(0, 80);
    sets.push("display_name = ?");
    binds.push(displayName);
    said.push(`name to ${displayName}`);
  }
  const role = body.role ?? target.role;
  if (body.teams !== undefined) {
    const teams = checkTeams(body.teams);
    if (teams.join(",") !== String(target.teams || "")) {
      sets.push("teams = ?");
      binds.push(teams.join(","));
      said.push(`teams to ${teams.map(teamLabel).join(", ") || "none"}`);
    }
  }
  // A team member needs a team: without one they could not enter anything on an order.
  if ((body.role !== undefined || body.teams !== undefined) && role !== "admin") {
    const teams = body.teams !== undefined ? checkTeams(body.teams) : parseTeams(target.teams);
    if (!teams.length) throw new HttpError(422, `Give ${target.username} at least one team, or keep them an admin.`);
  }
  if (typeof body.active === "boolean" && body.active !== Boolean(target.active)) {
    sets.push("active = ?");
    binds.push(body.active ? 1 : 0);
    said.push(body.active ? "enabled" : "disabled");
    revoke ||= !body.active;
  }
  if (body.password !== undefined) {
    checkNewPassword(body.password);
    sets.push("password_hash = ?", "must_change = 1");
    binds.push(await hashPassword(body.password));
    said.push("reset password");
    revoke = true;
  }
  if (!sets.length) return { success: true };

  const staysAdmin = (body.role ?? target.role) === "admin" && (body.active ?? Boolean(target.active));
  if (target.role === "admin" && target.active && !staysAdmin) {
    const others: any = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?").bind(id).first();
    if (others.n === 0) throw new HttpError(409, "This is the only active admin. Make someone else an admin first.");
  }

  const stmts = [
    env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, id),
    auditStmt(env, admin, "user.update", target.username, `Changed ${target.username}: ${said.join(", ")}`),
  ];
  if (revoke) stmts.push(env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id));
  await env.DB.batch(stmts);
  return { success: true };
}

/* ------------------------------------------------------------------ */
/* Agent Master list                                                   */
/* ------------------------------------------------------------------ */

const agentKey = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, "");
const cleanAgent = (name: any) => (typeof name === "string" ? name.trim().replace(/\s+/g, " ").slice(0, 120) : "");

// Fills the list once from the names already in the register, keeping the most used spelling.
async function seedAgents(env: Env) {
  const flag: any = await env.DB.prepare("SELECT value FROM meta WHERE key = 'agents_seeded'").first();
  if (flag) return;
  const meta = await loadMeta(env);
  if (!meta.headers) return; // no register yet
  const header = headerMapOf(JSON.parse(meta.headers)).get("agent name");
  const spellings = new Map<string, Map<string, number>>();
  if (header) {
    for (const r of await loadRows(env)) {
      const name = cleanAgent(JSON.parse(r.data)[header]);
      if (!name || PLACEHOLDER.test(name) || !agentKey(name)) continue;
      const group = spellings.get(agentKey(name)) ?? new Map<string, number>();
      group.set(name, (group.get(name) || 0) + 1);
      spellings.set(agentKey(name), group);
    }
  }
  const now = new Date().toISOString();
  await env.DB.batch([
    ...[...spellings.entries()].map(([key, group]) =>
      env.DB.prepare("INSERT OR IGNORE INTO agents(name, name_key, active, created_at) VALUES (?, ?, 1, ?)").bind([...group.entries()].sort((a, b) => b[1] - a[1])[0][0], key, now)
    ),
    metaSet(env, "agents_seeded", now),
  ]);
}

async function listAgents(env: Env) {
  await seedAgents(env);
  const { results } = await env.DB.prepare("SELECT id, name, name_key, active FROM agents ORDER BY name COLLATE NOCASE").all();
  const meta = await loadMeta(env);
  const header = meta.headers ? headerMapOf(JSON.parse(meta.headers)).get("agent name") : undefined;
  const used = new Map<string, number>();
  if (header) {
    for (const r of await loadRows(env)) {
      const key = agentKey(cleanText(JSON.parse(r.data)[header]));
      if (key) used.set(key, (used.get(key) || 0) + 1);
    }
  }
  return { agents: (results || []).map((a: any) => ({ id: a.id, name: a.name, active: Boolean(a.active), shipments: used.get(a.name_key) || 0 })) };
}

// The master list's spelling of a name, or an error if it is not an active agent on the list.
async function masterAgentName(env: Env, value: string): Promise<string> {
  if (PLACEHOLDER.test(value)) return value;
  await seedAgents(env);
  const agent: any = await env.DB.prepare("SELECT name, active FROM agents WHERE name_key = ?").bind(agentKey(value)).first();
  if (!agent || !agent.active) throw new HttpError(422, `'${value}' is not on the Agent Master list. Choose an agent from the list, or ask an admin to add it.`);
  return agent.name;
}

// Near matches ("CAPTAINS" and "CAPTAINS FREIGHT SERVICES LLC") often mean the same agent.
async function checkAgentName(env: Env, name: string, force: boolean, ignoreId?: number) {
  const key = agentKey(name);
  if (!key) throw new HttpError(422, "Enter an agent name.");
  const { results } = await env.DB.prepare("SELECT id, name, name_key FROM agents").all();
  const others = (results || []).filter((a: any) => a.id !== ignoreId);
  const same = others.find((a: any) => a.name_key === key);
  if (same) throw new HttpError(409, `'${same.name}' is already on the list.`, { existing: same.name });
  const similar = others.filter((a: any) => a.name_key.includes(key) || key.includes(a.name_key)).map((a: any) => a.name);
  if (similar.length && !force) throw new HttpError(409, "Similar agents are already on the list.", { similar });
}

async function addAgent(env: Env, user: User, body: any) {
  await seedAgents(env);
  const name = cleanAgent(body?.name);
  await checkAgentName(env, name, body?.force === true);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO agents(name, name_key, active, created_at) VALUES (?, ?, 1, ?)").bind(name, agentKey(name), new Date().toISOString()),
    auditStmt(env, user, "agent.create", name, `Added agent ${name}`),
  ]);
  return { success: true };
}

// Statements that rewrite an agent's name on every register row using any spelling of `fromKey`.
async function rewriteAgentRows(env: Env, user: User, fromKey: string, toName: string) {
  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const header = hm.get("agent name");
  if (!header) return { stmts: [] as any[], rows: 0 };
  const stmts: any[] = [];
  let count = 0;
  for (const r of await loadRows(env)) {
    const data = JSON.parse(r.data);
    if (agentKey(cleanText(data[header])) !== fromKey || data[header] === toName) continue;
    const before = { ...data };
    data[header] = toName;
    stmts.push(saveRowStmt(env, r.rownum, data, hm.get("bl number")), auditStmt(env, user, "row.update", r.rownum, `Agent renamed on row ${r.rownum}`, diffFields(before, data)));
    count++;
  }
  return { stmts, rows: count };
}

async function updateAgent(env: Env, user: User, body: any) {
  const agent: any = await env.DB.prepare("SELECT * FROM agents WHERE id = ?").bind(body?.id ?? null).first();
  if (!agent) throw new HttpError(404, "That agent is no longer on the list.");
  const stmts: any[] = [];
  let rows = 0;
  if (body.name !== undefined && cleanAgent(body.name) !== agent.name) {
    const name = cleanAgent(body.name);
    await checkAgentName(env, name, body.force === true, agent.id);
    const rewrite = await rewriteAgentRows(env, user, agent.name_key, name);
    rows = rewrite.rows;
    stmts.push(
      env.DB.prepare("UPDATE agents SET name = ?, name_key = ? WHERE id = ?").bind(name, agentKey(name), agent.id),
      ...rewrite.stmts,
      auditStmt(env, user, "agent.update", name, `Renamed agent ${agent.name} to ${name} (${rows} rows)`)
    );
  }
  if (typeof body.active === "boolean" && body.active !== Boolean(agent.active)) {
    stmts.push(
      env.DB.prepare("UPDATE agents SET active = ? WHERE id = ?").bind(body.active ? 1 : 0, agent.id),
      auditStmt(env, user, "agent.update", agent.name, `${body.active ? "Reactivated" : "Deactivated"} agent ${agent.name}`)
    );
  }
  if (stmts.length) await env.DB.batch([...stmts, metaSet(env, "modified_at", new Date().toISOString())]);
  return { success: true, rows };
}

// Folds a duplicate agent into the one to keep, moving its register rows across.
async function mergeAgents(env: Env, user: User, body: any) {
  const from: any = await env.DB.prepare("SELECT * FROM agents WHERE id = ?").bind(body?.fromId ?? null).first();
  const into: any = await env.DB.prepare("SELECT * FROM agents WHERE id = ?").bind(body?.intoId ?? null).first();
  if (!from || !into) throw new HttpError(404, "That agent is no longer on the list.");
  if (from.id === into.id) throw new HttpError(422, "Choose two different agents to merge.");
  const rewrite = await rewriteAgentRows(env, user, from.name_key, into.name);
  await env.DB.batch([
    ...rewrite.stmts,
    env.DB.prepare("DELETE FROM agents WHERE id = ?").bind(from.id),
    auditStmt(env, user, "agent.merge", into.name, `Merged agent ${from.name} into ${into.name} (${rewrite.rows} rows)`),
    metaSet(env, "modified_at", new Date().toISOString()),
  ]);
  return { success: true, rows: rewrite.rows };
}

// Removes an agent nobody uses. One still on register rows must first be merged into another
// (which moves the rows) or deactivated, so no row is left naming an agent that is not on the list.
async function deleteAgent(env: Env, user: User, body: any) {
  const agent: any = await env.DB.prepare("SELECT * FROM agents WHERE id = ?").bind(body?.id ?? null).first();
  if (!agent) throw new HttpError(404, "That agent is no longer on the list.");
  const { headers } = await loadHeaders(env);
  const header = headerMapOf(headers).get("agent name");
  let rows = 0;
  if (header) {
    for (const r of await loadRows(env)) if (agentKey(cleanText(JSON.parse(r.data)[header])) === agent.name_key) rows++;
  }
  if (rows) {
    throw new HttpError(409, `${agent.name} is on ${rows} register row${rows === 1 ? "" : "s"}. Move them to another agent first, or deactivate it instead.`, { rows });
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM agents WHERE id = ?").bind(agent.id),
    auditStmt(env, user, "agent.delete", agent.name, `Deleted agent ${agent.name}`),
    metaSet(env, "modified_at", new Date().toISOString()),
  ]);
  return { success: true };
}

/* ------------------------------------------------------------------ */
/* Notification log, read state and history                            */
/* ------------------------------------------------------------------ */

// The day counts change daily, so they are worked out when read instead of being stored.
const snapshotOf = (item: any) => {
  const { days, expiryDays, ...rest } = item;
  return JSON.stringify(rest);
};

// Records what is open now, and marks anything no longer open as resolved.
async function syncNotificationLog(env: Env, items: any[]) {
  const { results } = await env.DB.prepare("SELECT id, data, resolved_at FROM notification_log").all();
  const logged = new Map<string, any>((results || []).map((r: any) => [r.id, r]));
  const open = new Set(items.map((item) => item.id));
  const now = new Date().toISOString();
  const stmts: any[] = [];
  for (const item of items) {
    const prev = logged.get(item.id);
    const data = snapshotOf(item);
    if (!prev) stmts.push(env.DB.prepare("INSERT INTO notification_log(id, data, first_seen) VALUES (?, ?, ?)").bind(item.id, data, now));
    else if (prev.resolved_at || prev.data !== data) stmts.push(env.DB.prepare("UPDATE notification_log SET data = ?, resolved_at = NULL WHERE id = ?").bind(data, item.id));
  }
  for (const [id, row] of logged) {
    if (!open.has(id) && !row.resolved_at) stmts.push(env.DB.prepare("UPDATE notification_log SET resolved_at = ? WHERE id = ?").bind(now, id));
  }
  if (stmts.length) await env.DB.batch(stmts);
}

async function notificationStates(env: Env, user: User) {
  const { results } = await env.DB.prepare("SELECT notification_id, read_at, dismissed_at FROM notification_state WHERE user_id = ?").bind(user.id).all();
  return new Map<string, any>((results || []).map((r: any) => [r.notification_id, r]));
}

async function notifications(env: Env, user: User) {
  const { today, items } = await openNotifications(env);
  await syncNotificationLog(env, items);
  const states = await notificationStates(env, user);
  const withState = items.filter(forUser(user)).map((item) => {
    const state = states.get(item.id);
    return { ...item, read: Boolean(state?.read_at), dismissed: Boolean(state?.dismissed_at) };
  });
  const visible = withState.filter((item) => !item.dismissed);
  return {
    today,
    thresholdDays: ALERT_DAYS,
    refundReminderDays: REFUND_REMINDER_DAYS,
    chequeValidDays: CHEQUE_VALID_DAYS,
    items: visible,
    unread: visible.filter((item) => !item.read).length,
    dismissed: withState.length - visible.length,
  };
}

async function notificationHistory(env: Env, user: User) {
  const { today, shipments, items } = await openNotifications(env);
  await syncNotificationLog(env, items);
  const states = await notificationStates(env, user);
  const { results } = await env.DB.prepare("SELECT id, data, first_seen, resolved_at FROM notification_log ORDER BY first_seen DESC LIMIT 1000").all();
  const byRow = new Map(shipments.map((s) => [s.row, s]));
  return {
    today,
    items: (results || []).map((r: any) => ({ r, item: JSON.parse(r.data) })).filter(({ item }) => forUser(user)(item)).map(({ r, item }) => {
      const state = states.get(r.id);
      const shipment = byRow.get(item.row);
      const received = item.kind === "refund" ? shipment?.refundStatus === RECEIVED : shipment?.paymentStatus === RECEIVED;
      const iso = item.date ? toIsoDate(item.date) : null;
      const expires = item.expires ? toIsoDate(item.expires) : null;
      return {
        ...item,
        days: iso ? daysBetween(today, iso) : null,
        expiryDays: expires ? daysBetween(today, expires) : null,
        firstSeen: r.first_seen,
        resolvedAt: r.resolved_at,
        read: Boolean(state?.read_at),
        dismissed: Boolean(state?.dismissed_at),
        // Only a "received" tick can be undone. A row deleted or moved out of range cannot.
        canReopen: Boolean(r.resolved_at && received),
      };
    }),
  };
}

async function setNotificationState(env: Env, user: User, body: any) {
  const ids = body?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((id: any) => typeof id === "string" && id.length <= 300)) {
    throw new HttpError(422, "'ids' must be a list of 1 to 500 notification ids.");
  }
  if (typeof body.read !== "boolean" && typeof body.dismissed !== "boolean") throw new HttpError(422, "Send 'read' or 'dismissed'.");
  const now = new Date().toISOString();
  const read = typeof body.read === "boolean" ? (body.read ? now : null) : undefined;
  const dismissed = typeof body.dismissed === "boolean" ? (body.dismissed ? now : null) : undefined;
  await env.DB.batch(
    ids.map((id: string) =>
      env.DB.prepare(
        `INSERT INTO notification_state(user_id, notification_id, read_at, dismissed_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(user_id, notification_id) DO UPDATE SET
           read_at = CASE WHEN ?5 THEN excluded.read_at ELSE read_at END,
           dismissed_at = CASE WHEN ?6 THEN excluded.dismissed_at ELSE dismissed_at END`
      ).bind(user.id, id, read ?? null, dismissed ?? null, read !== undefined ? 1 : 0, dismissed !== undefined ? 1 : 0)
    )
  );
  return { success: true };
}

/* ------------------------------------------------------------------ */
/* Scanned documents                                                   */
/* ------------------------------------------------------------------ */

// The scanner stores each document it reads (named by SHA-256) and reports it; this keeps the
// list. Scanning the same file again refreshes the entry instead of adding another.
async function recordDocument(env: Env, user: User, payload: any, exitNo: string): Promise<string | null> {
  const doc = payload?.document;
  if (!isObj(doc) || typeof doc.id !== "string" || !/^[0-9a-f]{64}$/.test(doc.id) || typeof doc.object !== "string") return null;
  const filename = cleanText(payload.filename).slice(0, 255) || "document";
  await env.DB.prepare(
    `INSERT INTO documents(id, object, filename, content_type, size, pages, scanned_at, scanned_by, exit_no)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
     ON CONFLICT(id) DO UPDATE SET filename = excluded.filename, scanned_at = excluded.scanned_at,
       scanned_by = excluded.scanned_by, exit_no = COALESCE(documents.exit_no, excluded.exit_no)`
  ).bind(doc.id, doc.object, filename, cleanText(doc.contentType) || "application/octet-stream", Number(doc.size) || 0,
    Number(payload.pages) || null, new Date().toISOString(), user.username, exitNo || null).run();
  return doc.id;
}

async function listDocuments(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT d.id, d.filename, d.content_type AS contentType, d.size, d.pages, d.scanned_at AS scannedAt, d.scanned_by AS scannedBy, d.exit_no AS exitNo, d.rownum, r.data FROM documents d LEFT JOIN rows r ON r.rownum = d.rownum ORDER BY d.scanned_at DESC LIMIT 5000"
  ).all();
  // The EST and cheque number of the row each document is saved to, so a search finds every
  // document of an EST (an EST can have several shipments) or of a cheque.
  const { headers } = await loadHeaders(env);
  const hm = headerMapOf(headers);
  const documents = (results || []).map(({ data, ...doc }: any) => {
    const row = data ? JSON.parse(data) : {};
    const text = (column: string) => (isBlankCell(cellOf(row, hm, column)) ? "" : cleanText(cellOf(row, hm, column)));
    return { ...doc, est: text("EST NUMBER"), cheque: text("CHEQUE NUMBER") };
  });
  return { documents, viewable: Boolean(signerKey(env)) };
}

function signerKey(env: Env): { client_email: string; private_key: string } | null {
  try {
    const key = JSON.parse(env.GCS_SIGNER_KEY || "");
    return typeof key?.client_email === "string" && typeof key?.private_key === "string" ? key : null;
  } catch {
    return null;
  }
}

// RFC 3986 encoding, as Cloud Storage's V4 signatures require.
const rfc3986 = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

let signingKeyCache: { pem: string; key: CryptoKey } | null = null;
async function signingKey(pem: string): Promise<CryptoKey> {
  if (signingKeyCache?.pem === pem) return signingKeyCache.key;
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  signingKeyCache = { pem, key };
  return key;
}

// A V4 signed URL: the browser fetches the file straight from Cloud Storage for ten minutes,
// without the bucket ever being public.
async function signedDocumentUrl(env: Env, object: string, filename: string, contentType: string, download: boolean): Promise<string> {
  const key = signerKey(env);
  const bucket = (env.DOCUMENTS_BUCKET || "").trim();
  if (!key || !bucket) throw new HttpError(503, "Viewing documents is not set up yet (DOCUMENTS_BUCKET and GCS_SIGNER_KEY).");
  const now = new Date();
  const datetime = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); // 20261115T101500Z
  const date = datetime.slice(0, 8);
  const scope = `${date}/auto/storage/goog4_request`;
  const host = "storage.googleapis.com";
  const path = `/${bucket}/${object.split("/").map(rfc3986).join("/")}`;
  const safeName = filename.replace(/["\\\r\n]/g, "_");
  const params: Record<string, string> = {
    "X-Goog-Algorithm": "GOOG4-RSA-SHA256",
    "X-Goog-Credential": `${key.client_email}/${scope}`,
    "X-Goog-Date": datetime,
    "X-Goog-Expires": "600",
    "X-Goog-SignedHeaders": "host",
    "response-content-disposition": `${download ? "attachment" : "inline"}; filename="${safeName}"`,
    "response-content-type": contentType,
  };
  const query = Object.keys(params).sort().map((k) => `${rfc3986(k)}=${rfc3986(params[k])}`).join("&");
  const canonical = ["GET", path, query, `host:${host}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const digest = toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
  const toSign = ["GOOG4-RSA-SHA256", datetime, scope, digest].join("\n");
  const signature = toHex(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(key.private_key), new TextEncoder().encode(toSign)));
  return `https://${host}${path}?${query}&X-Goog-Signature=${signature}`;
}

async function documentFile(env: Env, id: string, download: boolean): Promise<Response> {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new HttpError(422, "Unknown document.");
  const doc: any = await env.DB.prepare("SELECT object, filename, content_type FROM documents WHERE id = ?").bind(id).first();
  if (!doc) throw new HttpError(404, "This document is no longer in the list.");
  const location = await signedDocumentUrl(env, doc.object, doc.filename, doc.content_type, download);
  return new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */

function requireAdmin(user: User) {
  if (user.role !== "admin") throw new HttpError(403, "Only an admin can do this.");
}

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = request.method;

  if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

  // The only routes open without signing in.
  if (method === "GET" && pathname === "/api/health") {
    return json({
      status: "ok",
      apiKeyConfigured: Boolean((env.SAFECUBE_API || "").trim()),
      provider: "SafeCube/Sinay Container Tracking API",
    });
  }
  if (method === "POST" && pathname === "/api/auth/login") return login(env, request, url);

  const user = await currentUser(env, request);
  if (!user) throw new HttpError(401, "Please sign in.");

  if (method === "GET" && pathname === "/api/auth/me") return json({ user: publicUser(user) });
  if (method === "POST" && pathname === "/api/auth/logout") return logout(env, request, url);
  if (method === "POST" && pathname === "/api/auth/password") return json(await changePassword(env, request, user, await readJson(request)));
  if (user.mustChange) throw new HttpError(403, "Change your password to continue.");

  if (method === "GET") {
    switch (pathname) {
      case "/api/carriers":
        requireCustoms(user);
        return json({
          carriers: Object.entries(carrierScac(env)).map(([name, sealine]) => ({ name, sealine, configured: true })),
          autoDetectAvailable: true,
          note: "MCL appears only after the MCL_SCAC secret is set with a verified provider sealine code.",
        });
      case "/api/track":
        requireCustoms(user);
        return json(
          await trackShipment(env, queryParam(url, "bl_number", 5, 80), url.searchParams.get("carrier"))
        );
      case "/api/track/container":
        requireCustoms(user);
        return json(await lookupContainer(env, queryParam(url, "number", 11, 20)));
      case "/api/sealines":
        requireCustoms(user);
        return json(await getSealines(env));
      case "/api/scan/ready":
        requireCustoms(user);
        return json(await scannerReady(env));
      case "/api/excel":
        requireCustoms(user);
        return json(await excelSummary(env, url.searchParams.get("view") === "all"));
      case "/api/excel/download":
        requireCustoms(user);
        return downloadExcel(env, (url.searchParams.get("format") || "xlsx").toLowerCase());
      case "/api/shipments":
        requireCustoms(user);
        return json(await listShipments(env));
      case "/api/sync":
        return json({ version: (await env.DB.prepare("SELECT value FROM meta WHERE key = 'modified_at'").first())?.value ?? null });
      case "/api/notifications":
        return json(await notifications(env, user));
      case "/api/notifications/history":
        return json(await notificationHistory(env, user));
      case "/api/register/row":
        requireCustoms(user);
        return json(await getEntry(env, Number(queryParam(url, "row", 1, 12))));
      case "/api/agents":
        return json(await listAgents(env));
      case "/api/orders":
        return json(await listOrders(env, user));
      case "/api/documents":
        requireCustoms(user);
        return json(await listDocuments(env));
      case "/api/documents/file":
        requireCustoms(user);
        return documentFile(env, url.searchParams.get("id") || "", url.searchParams.get("download") === "1");
      case "/api/register/deleted":
        requireAdmin(user);
        return json(await listDeletedRows(env));
      case "/api/users":
        requireAdmin(user);
        return json(await listUsers(env));
      case "/api/audit":
        requireAdmin(user);
        return json(await listAudit(env, url));
    }
  } else if (method === "POST") {
    switch (pathname) {
      case "/api/update-excel":
        requireCustoms(user);
        return json(
          await updateExcel(env, user, queryParam(url, "bl_number", 5, 80), url.searchParams.get("carrier"))
        );
      case "/api/shipments/update":
        requireCustoms(user);
        return json(await updateShipment(env, user, await readJson(request)));
      case "/api/register/create":
        requireCustoms(user);
        return json(await createEntry(env, user, await readJson(request)));
      case "/api/register/update":
        requireCustoms(user);
        return json(await updateEntry(env, user, await readJson(request)));
      case "/api/notifications/state":
        return json(await setNotificationState(env, user, await readJson(request)));
      case "/api/scan":
        requireCustoms(user);
        return json(await scanDocument(request, env, user));
      case "/api/scan/match":
        requireCustoms(user);
        return json(await matchManual(env, await readJson(request)));
      case "/api/scan/save":
        requireCustoms(user);
        return json(await saveScan(env, user, await readJson(request)));
      case "/api/orders/create":
        return json(await createOrder(env, user, await readJson(request)));
      case "/api/orders/update":
        return json(await updateOrder(env, user, await readJson(request)));
      case "/api/orders/hold":
        return json(await holdOrder(env, user, await readJson(request)));
      case "/api/orders/po":
        return json(await addPo(env, user, await readJson(request)));
      case "/api/orders/po/update":
        return json(await updatePo(env, user, await readJson(request)));
      case "/api/orders/po/remove":
        return json(await removePo(env, user, await readJson(request)));
      case "/api/orders/cancel":
        return json(await cancelOrder(env, user, await readJson(request)));
      case "/api/orders/est":
        return json(await changeOrderEst(env, user, await readJson(request)));
      case "/api/orders/dispatch":
        return json(await addDispatch(env, user, await readJson(request)));
      case "/api/register/delete":
        requireAdmin(user);
        return json(await deleteRegisterRows(env, user, await readJson(request)));
      case "/api/register/restore":
        requireAdmin(user);
        return json(await restoreRow(env, user, await readJson(request)));
      case "/api/users":
        requireAdmin(user);
        return json(await createUser(env, user, await readJson(request)));
      case "/api/users/update":
        requireAdmin(user);
        return json(await updateUser(env, user, await readJson(request)));
      case "/api/agents":
        requireAdmin(user);
        return json(await addAgent(env, user, await readJson(request)));
      case "/api/agents/update":
        requireAdmin(user);
        return json(await updateAgent(env, user, await readJson(request)));
      case "/api/agents/merge":
        requireAdmin(user);
        return json(await mergeAgents(env, user, await readJson(request)));
      case "/api/agents/delete":
        requireAdmin(user);
        return json(await deleteAgent(env, user, await readJson(request)));
    }
  }
  throw new HttpError(404, "Not found");
}

// Nightly database backup (cron in wrangler.jsonc). The Worker only starts it: the scanner service
// on Google Cloud asks Cloudflare for a full SQL export and keeps it in the documents bucket, so
// none of the work counts against the Worker's CPU limit.
async function runBackup(env: Env): Promise<void> {
  const scannerUrl = (env.SCANNER_URL || "").trim().replace(/\/+$/, "");
  const scannerKey = (env.SCANNER_API_KEY || "").trim();
  if (!scannerUrl || !scannerKey) {
    console.error("Backup skipped: SCANNER_URL and SCANNER_API_KEY are not set.");
    return;
  }
  // Google's front end refuses a POST without Content-Length, so send an empty JSON body.
  const response = await fetch(`${scannerUrl}/backup`, {
    method: "POST",
    headers: { "x-scanner-key": scannerKey, "content-type": "application/json" },
    body: "{}",
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Backup failed (HTTP ${response.status}): ${body.slice(0, 500)}`);
  console.log(`Backup stored: ${body}`);
}

export default {
  // Only waitUntil is needed from the context, so it is typed here rather than pulling in the runtime types.
  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(runBackup(env));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    configurePasswordCost(env);
    try {
      return await route(request, env, new URL(request.url));
    } catch (err) {
      if (err instanceof HttpError) return json({ detail: err.detail, ...err.extra }, err.status);
      console.error("Unhandled error", err);
      return json({ detail: "Unexpected server error." }, 500);
    }
  },
};