import { useCallback, useEffect, useRef, useState } from "react";
import { BellRinging, ClipboardText, Database, FileMagnifyingGlass, Key, List, MagnifyingGlass, ShieldCheck, SidebarSimple, SignOut, SquaresFour, UsersThree } from "@phosphor-icons/react";
import { ShipmentDrawer } from "./components.jsx";
import { EntryForm } from "./EntryForm.jsx";
import { LoginPage, PasswordForm } from "./Login.jsx";
import { NotificationBell } from "./Notifications.jsx";
import { CATEGORIES, accessLabel, apiRequest, inTeam, isCustoms, readStorage, writeStorage } from "./lib.js";
import { AdminView } from "./views/Admin.jsx";
import { AgentsView } from "./views/Agents.jsx";
import { Dashboard } from "./views/Dashboard.jsx";
import { NotificationHistory } from "./views/NotificationHistory.jsx";
import { OrdersView, waitingForMe } from "./views/Orders.jsx";
import { RegisterView } from "./views/Register.jsx";
import { ScanView } from "./views/Scan.jsx";
import { TrackView } from "./views/Track.jsx";
import { ShipLoader } from "./Animations.jsx";
import "./orders.css";

const RECENT_KEY = "kenzol-recent";
const SIDEBAR_KEY = "kenzol-sidebar-collapsed";
const NOTIFICATION_CHECK_MS = 60 * 60 * 1000;
const SYNC_CHECK_MS = 15 * 1000; // how quickly one person sees another's change

const VIEWS = ["dashboard", "orders", "track", "agents", "register", "scan", "notifications", "admin"];
// The shipment side of the site, which only Customs (and an admin) sees. Everyone else works on Orders.
const CUSTOMS_VIEWS = new Set(["dashboard", "track", "agents", "register", "scan"]);

// Routes live in the hash: #dashboard, #orders, #orders/<row> (one order open), #track, #track/export, #agents, #register, #scan, #scan/documents, #notifications, #admin/users.
function parseRoute(hash = window.location.hash) {
  const [view, sub = ""] = hash.replace(/^#/, "").split("/");
  if (!VIEWS.includes(view)) return { view: "dashboard", sub: "" };
  if (view === "admin") return { view, sub };
  if (view === "scan") return { view, sub: sub === "documents" ? sub : "" };
  if (view === "orders") return { view, sub: /^\d+$/.test(sub) ? sub : "" };
  return { view, sub: view === "track" && CATEGORIES.some((c) => c.id === sub) ? sub : "" };
}

function Sidebar({ route, onNavigate, collapsed: collapsedSetting, onToggle, mobileOpen, onCloseMobile, isAdmin, customs, ordersWaiting }) {
  // The mobile menu always opens full width.
  const collapsed = collapsedSetting && !mobileOpen;
  const items = [
    { view: "dashboard", label: "Dashboard", icon: SquaresFour },
    { view: "orders", label: "Orders", icon: ClipboardText, count: ordersWaiting },
    { view: "track", label: "Track shipment", icon: MagnifyingGlass, children: CATEGORIES },
    { view: "agents", label: "Shipping agents", icon: UsersThree },
    { view: "register", label: "Register", icon: Database },
    { view: "scan", label: "Scan document", icon: FileMagnifyingGlass, children: [{ id: "documents", label: "Scanned documents" }] },
    { view: "notifications", label: "Notification history", icon: BellRinging },
    ...(isAdmin ? [{ view: "admin", label: "Admin", icon: ShieldCheck }] : [])
  ].filter((item) => customs || !CUSTOMS_VIEWS.has(item.view));
  return (
    <>
      {mobileOpen && <div className="scrim" onClick={onCloseMobile} />}
      <aside className={`sidebar ${collapsed ? "is-collapsed" : ""} ${mobileOpen ? "is-open" : ""}`}>
        <div className="brand">
          <button className="brand-link" onClick={() => onNavigate(customs ? "track" : "orders")} title={customs ? "Track shipment" : "Orders"} aria-label={`Kenzol: go to ${customs ? "Track shipment" : "Orders"}`}>
            {collapsed ? <img src="/kenzol-mark.svg" alt="" className="brand-mark" /> : <img src="/kenzol-logo-tagline.png" alt="" className="brand-logo" />}
          </button>
        </div>
        <nav className="nav" aria-label="Main">
          {items.map(({ view, label, icon: Icon, children, count }) => {
            const active = route.view === view;
            const here = active && (!route.sub || !children); // an open order is still the Orders page
            return (
              <div key={view}>
                <button
                  className={`nav-item ${here ? "active" : ""} ${active ? "in-section" : ""}`}
                  onClick={() => onNavigate(view)}
                  aria-current={here ? "page" : undefined}
                  title={collapsed ? label : undefined}
                >
                  <Icon size={18} weight={active ? "fill" : "regular"} />
                  <span className="nav-text">{label}</span>
                  {count > 0 && <span className="nav-count" title={`${count} waiting for you`}>{count}</span>}
                </button>
                {children && !collapsed && (
                  <div className="nav-sub">
                    {children.map((child) => (
                      <button
                        key={child.id}
                        className={`nav-subitem ${active && route.sub === child.id ? "active" : ""}`}
                        onClick={() => onNavigate(view, child.id)}
                        aria-current={active && route.sub === child.id ? "page" : undefined}
                      >
                        {child.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
        <button className="nav-item collapse-btn" onClick={onToggle} title={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
          <SidebarSimple size={18} />
          <span className="nav-text">Collapse</span>
        </button>
      </aside>
    </>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined); // undefined while checking the session

  useEffect(() => {
    apiRequest("/api/auth/me").then((payload) => setUser(payload.user)).catch(() => setUser(null));
    const onSignedOut = () => setUser(null);
    window.addEventListener("kenzol:signed-out", onSignedOut);
    return () => window.removeEventListener("kenzol:signed-out", onSignedOut);
  }, []);

  const signOut = useCallback(async () => {
    try { await apiRequest("/api/auth/logout", { method: "POST" }); } catch { /* signed out either way */ }
    setUser(null);
  }, []);

  if (user === undefined) return <main className="auth-page"><ShipLoader size="lg" label="Setting sail…" /></main>;
  if (user === null) return <LoginPage onSignedIn={setUser} />;
  if (user.mustChange) {
    return (
      <main className="auth-page">
        <div className="card auth-card"><PasswordForm forced onDone={setUser} onCancel={signOut} /></div>
      </main>
    );
  }
  return <Shell key={user.id} user={user} onUserChange={setUser} onSignOut={signOut} />;
}

function Shell({ user, onUserChange, onSignOut }) {
  const isAdmin = user.role === "admin";
  const customs = isCustoms(user);
  const [requestedRoute, setRoute] = useState(() => parseRoute());
  // Customs pages are not shown to the other teams: their links open Orders instead.
  const route = customs || !CUSTOMS_VIEWS.has(requestedRoute.view) ? requestedRoute : { view: "orders", sub: "" };
  // An order's EST and dispatch, carried to the scan page by "Upload export declaration".
  const [scanEst, setScanEst] = useState(null);
  const [collapsed, setCollapsed] = useState(() => readStorage(SIDEBAR_KEY, false));
  const [mobileNav, setMobileNav] = useState(false);
  const [health, setHealth] = useState(null);

  const [shipments, setShipments] = useState({ data: null, error: "" });
  const [notifications, setNotifications] = useState(null);
  const [orders, setOrders] = useState({ data: null, error: "" });
  const [drawerRow, setDrawerRow] = useState(null);
  const [entryForm, setEntryForm] = useState(null); // { row: null } to add, { row: n } to edit
  const [changingPassword, setChangingPassword] = useState(false);
  const [dataVersion, setDataVersion] = useState(null);

  const [excel, setExcel] = useState({ data: null, loading: false, error: "" });
  const excelRequest = useRef(0);

  const [blNumber, setBlNumber] = useState("");
  const [carrier, setCarrier] = useState("");
  const [tracked, setTracked] = useState(null);
  const [trackLoading, setTrackLoading] = useState(false);
  const [trackError, setTrackError] = useState("");
  const [lastSearched, setLastSearched] = useState("");
  const [savingExcel, setSavingExcel] = useState(false);
  const [notice, setNotice] = useState(null);
  const [highlightRows, setHighlightRows] = useState([]);
  const [recent, setRecent] = useState(() => readStorage(RECENT_KEY, []));

  useEffect(() => writeStorage(RECENT_KEY, recent.slice(0, 5)), [recent]);
  useEffect(() => writeStorage(SIDEBAR_KEY, collapsed), [collapsed]);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    fetch("/api/health").then((r) => (r.ok ? r.json() : false)).then(setHealth).catch(() => setHealth(false));
  }, []);

  const loadShipments = useCallback(async () => {
    if (!customs) return;
    try {
      setShipments({ data: await apiRequest("/api/shipments"), error: "" });
    } catch (err) {
      setShipments((prev) => ({ ...prev, error: err.message }));
    }
  }, [customs]);

  // Notifications are a reminder only; a failed check is retried on the next interval.
  const loadNotifications = useCallback(async () => {
    try { setNotifications(await apiRequest("/api/notifications")); } catch { /* retried later */ }
  }, []);

  const loadOrders = useCallback(async () => {
    try {
      setOrders({ data: await apiRequest("/api/orders"), error: "" });
    } catch (err) {
      setOrders((prev) => ({ ...prev, error: err.message }));
    }
  }, []);

  const loadExcel = useCallback(async () => {
    const id = ++excelRequest.current; // ignore stale responses when reloads overlap
    setExcel((prev) => ({ ...prev, loading: true, error: "" }));
    try {
      // Every column is loaded; the register page chooses which to show and filter.
      const data = await apiRequest("/api/excel?view=all");
      if (id === excelRequest.current) setExcel({ data, loading: false, error: "" });
    } catch (err) {
      if (id === excelRequest.current) setExcel((prev) => ({ ...prev, loading: false, error: err.message }));
    }
  }, []);

  const reloadAll = useCallback(async () => {
    await Promise.all([loadShipments(), loadNotifications(), loadOrders(), route.view === "register" ? loadExcel() : null]);
  }, [loadShipments, loadNotifications, loadOrders, loadExcel, route.view]);

  useEffect(() => {
    loadShipments();
    loadNotifications();
    loadOrders();
    const id = setInterval(loadNotifications, NOTIFICATION_CHECK_MS);
    return () => clearInterval(id);
  }, [loadShipments, loadNotifications, loadOrders]);

  useEffect(() => { if (route.view === "register") loadExcel(); }, [route.view, loadExcel]);

  // Everyone's screens follow the register: any saved change bumps a version, and each open
  // page checks it often, and again whenever the tab comes back into view.
  const reloadRef = useRef(reloadAll);
  reloadRef.current = reloadAll;
  useEffect(() => {
    let known = null;
    async function check() {
      if (document.hidden) return;
      try {
        const { version } = await apiRequest("/api/sync");
        if (known !== null && version !== known) {
          setDataVersion(version);
          await reloadRef.current();
        }
        known = version;
      } catch { /* retried on the next check */ }
    }
    check();
    const id = setInterval(check, SYNC_CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", check); };
  }, []);

  function navigate(view, sub = "") {
    window.location.hash = sub ? `${view}/${sub}` : view;
    setRoute({ view, sub });
    setNotice(null);
    setMobileNav(false);
    window.scrollTo({ top: 0 });
  }

  async function trackShipment(value = blNumber, carrierValue = carrier) {
    const cleaned = value.trim().replace(/\s+/g, "");
    if (cleaned.length < 5) {
      setTrackError("Enter a valid Bill of Lading number (at least 5 characters).");
      return;
    }
    setBlNumber(cleaned);
    setTrackLoading(true);
    setTrackError("");
    setNotice(null);
    setLastSearched(cleaned);
    try {
      const params = new URLSearchParams({ bl_number: cleaned });
      if (carrierValue) params.set("carrier", carrierValue);
      const payload = await apiRequest(`/api/track?${params.toString()}`);
      setTracked(payload);
      setRecent((prev) => [
        { bl: cleaned, carrier: carrierValue, status: payload.status, searchedAt: new Date().toISOString() },
        ...prev.filter((item) => item.bl !== cleaned)
      ].slice(0, 5));
    } catch (err) {
      setTracked(null);
      setTrackError(err.message || "Something went wrong while tracking this shipment.");
    } finally {
      setTrackLoading(false);
    }
  }

  function trackFromList(bl) {
    setDrawerRow(null);
    setCarrier("");
    if (route.view !== "track") navigate("track");
    window.scrollTo({ top: 0 });
    trackShipment(bl, "");
  }

  async function syncToExcel(bl, carrierValue) {
    setSavingExcel(true);
    setNotice(null);
    try {
      const params = new URLSearchParams({ bl_number: bl });
      if (carrierValue) params.set("carrier", carrierValue);
      const payload = await apiRequest(`/api/update-excel?${params.toString()}`, { method: "POST" });
      setHighlightRows(payload.rowsUpdated || []);
      setNotice({
        type: "success",
        title: (() => {
          const what = /^[A-Z]{3}[UJZ]\d{7}$/i.test(bl) ? `Container ${bl.toUpperCase()}` : `BL ${bl}`;
          return payload.action === "created" ? `${what} added to the register` : `Register updated for ${what}`;
        })(),
        text: `Row ${(payload.rowsUpdated || []).join(", ")}${payload.fieldsUpdated?.length ? ` · ${payload.fieldsUpdated.join(", ")}` : ""}`
      });
      await Promise.all([loadShipments(), loadNotifications(), loadExcel()]);
      return true;
    } catch (err) {
      setNotice({ type: "error", title: "Register was not updated", text: err.message });
      return false;
    } finally {
      setSavingExcel(false);
    }
  }

  async function deleteRow(row, bl) {
    const payload = await apiRequest("/api/register/delete", { method: "POST", body: JSON.stringify({ rows: [row] }) });
    setHighlightRows([]);
    setNotice({ type: "success", title: `Row ${row} deleted`, text: `${bl ? `BL ${bl}. ` : ""}${payload.deleted} row removed from the register.`, undoRow: row });
    await reloadAll();
  }

  async function undoDelete(row) {
    try {
      await apiRequest("/api/register/restore", { method: "POST", body: JSON.stringify({ row }) });
      setHighlightRows([row]);
      setNotice({ type: "success", title: `Row ${row} restored` });
      await reloadAll();
    } catch (err) {
      setNotice({ type: "error", title: "The row was not restored", text: err.message });
    }
  }

  async function entrySaved(row, edited) {
    setEntryForm(null);
    setHighlightRows([row]);
    setNotice({ type: "success", title: edited ? `Row ${row} updated` : `Added to the register as row ${row}` });
    await reloadAll();
  }

  const openRow = useCallback((rowOrShipment) => setDrawerRow(typeof rowOrShipment === "number" ? rowOrShipment : rowOrShipment.row), []);
  const closeDrawer = useCallback(() => setDrawerRow(null), []);
  // Opens one order on the Orders page (null closes it). Kept in the hash, so Back closes it too.
  const openOrder = (row) => navigate("orders", row === null || row === undefined ? "" : String(row));
  const drawerShipment = drawerRow !== null ? shipments.data?.shipments.find((s) => s.row === drawerRow) : null;

  const track = {
    blNumber, setBlNumber, carrier, setCarrier,
    loading: trackLoading, error: trackError, shipment: tracked, saving: savingExcel, notice, recent,
    onSubmit: () => trackShipment(),
    onRefresh: () => trackShipment(lastSearched, carrier),
    onSave: () => syncToExcel(tracked.shipmentNumber || lastSearched, carrier),
    onClear: () => { setTracked(null); setTrackError(""); setNotice(null); setBlNumber(""); },
    onDismissError: () => setTrackError(""),
    onDismissNotice: () => setNotice(null),
    onOpenRegister: () => navigate("register"),
    onPickRecent: (item) => { setCarrier(item.carrier || ""); trackShipment(item.bl, item.carrier || ""); },
    onClearRecent: () => setRecent([])
  };

  const healthState = health === null ? "" : !health ? "offline" : health.apiKeyConfigured ? "ok" : "warn";
  const healthText = { offline: "Service offline", warn: "Tracking API key missing", ok: "Tracking API connected" }[healthState];

  return (
    <div className={`app ${collapsed ? "sidebar-collapsed" : ""}`}>
      <Sidebar
        route={route}
        onNavigate={navigate}
        collapsed={collapsed}
        onToggle={() => setCollapsed((v) => !v)}
        mobileOpen={mobileNav}
        onCloseMobile={() => setMobileNav(false)}
        isAdmin={isAdmin}
        customs={customs}
        ordersWaiting={waitingForMe(orders.data).length}
      />

      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setMobileNav(true)} aria-label="Open menu"><List size={20} /></button>
          <span className="topbar-title">Shipping Tracking</span>
          <div className="topbar-right">
            {healthState && healthState !== "ok" && <span className={`health health-${healthState}`}>{healthText}</span>}
            {healthState === "ok" && <span className="health-dot" title={healthText} aria-label={healthText} />}
            <NotificationBell data={notifications} onChanged={reloadAll} onOpenRow={openRow} onOpenOrder={openOrder} onHistory={() => navigate("notifications")} />
            <span className="topbar-user" title={accessLabel(user)}>
              {user.displayName}
              <small className="muted">{accessLabel(user)}</small>
            </span>
            <button className="icon-btn" onClick={() => setChangingPassword(true)} aria-label="Change password" title="Change password"><Key size={16} /></button>
            <button className="icon-btn" onClick={onSignOut} aria-label="Sign out" title="Sign out"><SignOut size={16} /></button>
          </div>
        </header>

        <main className="page">
          {shipments.error && !shipments.data && route.view !== "register" && (
            <p className="form-error">Could not load the register: {shipments.error}</p>
          )}
          {route.view === "dashboard" && <Dashboard data={shipments.data} onOpen={openRow} />}
          {route.view === "orders" && (
            <OrdersView
              data={orders.data}
              error={orders.error}
              user={user}
              onReload={reloadAll}
              onOpenRow={customs ? openRow : null}
              openOrderRow={route.sub ? Number(route.sub) : null}
              onOpenOrder={openOrder}
              onUploadExport={customs ? (est, dispatch) => { setScanEst({ est: String(est), dispatch }); navigate("scan"); } : null}
            />
          )}
          {route.view === "track" && (
            <TrackView category={route.sub} onCategory={(sub) => navigate("track", sub)} data={shipments.data} onOpen={openRow} onTrack={trackFromList} track={track} />
          )}
          {route.view === "agents" && <AgentsView data={shipments.data} onOpen={openRow} onTrack={trackFromList} isAdmin={isAdmin} onChanged={reloadAll} />}
          {route.view === "register" && (
            <RegisterView
              excel={excel}
              onReload={loadExcel}
              onSync={syncToExcel}
              onDelete={deleteRow}
              onUndoDelete={undoDelete}
              onAdd={() => setEntryForm({ row: null })}
              onEdit={(row) => setEntryForm({ row })}
              isAdmin={isAdmin}
              onTrack={trackFromList}
              savingExcel={savingExcel}
              notice={notice}
              onDismissNotice={() => setNotice(null)}
              highlightRows={highlightRows}
            />
          )}
          {route.view === "scan" && (
            <ScanView sub={route.sub} onSub={(sub) => navigate("scan", sub)} version={dataVersion} onOpenRow={openRow} onSaved={reloadAll} onOpenRegister={() => navigate("register")} presetEst={scanEst?.est ?? ""} presetDispatch={scanEst?.dispatch ?? null} onPresetUsed={() => setScanEst(null)} />
          )}
          {route.view === "notifications" && <NotificationHistory version={dataVersion} onChanged={reloadAll} onOpenRow={openRow} onOpenOrder={openOrder} />}
          {route.view === "admin" && isAdmin && <AdminView tab={route.sub} onTab={(tab) => navigate("admin", tab)} currentUser={user} onChanged={reloadAll} />}
          {route.view === "admin" && !isAdmin && <p className="empty">Only an admin can open this page.</p>}
        </main>
      </div>

      {drawerShipment && <ShipmentDrawer shipment={drawerShipment} onClose={closeDrawer} onSaved={reloadAll} onTrack={trackFromList} onEdit={(row) => { setDrawerRow(null); setEntryForm({ row }); }} />}
      {entryForm && <EntryForm canEditEst={inTeam(user, "sales")} row={entryForm.row} onClose={() => setEntryForm(null)} onSaved={entrySaved} />}
      {changingPassword && (
        <div className="modal-backdrop">
          <div className="modal modal-sm auth-modal" role="dialog" aria-modal="true" aria-label="Change password">
            <PasswordForm onDone={(next) => { setChangingPassword(false); onUserChange(next); }} onCancel={() => setChangingPassword(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
