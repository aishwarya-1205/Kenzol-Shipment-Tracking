// What to photograph for the guide, and which elements get numbered markers.
const T = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim().includes(${JSON.stringify(text)}))`;
const click = (expr) => `(${expr})?.click()`;
const setSelect = (sel, value) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return; const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set; set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event("change", { bubbles: true })); })()`;
const SAMPLE = "D:/Projects/kenzol-demo/input/20261022112815.pdf";

export const scenarios = [
  { hash: "dashboard", login: false, settle: 3500, ops: [{ shot: { name: "01-login", marks: [
    { n: 1, sel: "input[autocomplete=username]" },
    { n: 2, sel: "input[type=password]" },
    { n: 3, sel: ".login-card button[type=submit]" }
  ] } }] },

  { hash: "dashboard", ops: [{ shot: { name: "02-layout", marks: [
    { n: 1, sel: ".nav" },
    { n: 2, sel: ".brand-link" },
    { n: 3, sel: ".bell-btn" },
    { n: 4, sel: "button[aria-label='Change password']" },
    { n: 5, sel: "button[aria-label='Sign out']" },
    { n: 6, sel: ".collapse-btn" }
  ] } }] },

  { hash: "dashboard", ops: [{ shot: { name: "03-dashboard", marks: [
    { n: 1, sel: ".view .tabs" },
    { n: 2, sel: ".view .search" },
    { n: 3, sel: ".view tbody tr:nth-child(2)" },
    { n: 4, sel: ".view a[href*='download']" }
  ] } }] },

  { hash: "dashboard", h: 1560, ops: [
    { js: click(`[...document.querySelectorAll('.view tbody tr')].find((r) => /5098/.test(r.textContent))`), after: 1200 },
    { shot: { name: "04-update-panel", clip: ".drawer-form", pad: 14, marks: [
      { n: 1, sel: ".drawer-form input[inputmode=decimal]" },
      { n: 2, sel: ".drawer-form input[type=date]" },
      { n: 3, sel: ".drawer-form .segmented" },
      { n: 4, js: T(".drawer-form .check", "Payment") },
      { n: 5, js: T(".drawer-form .check", "refund") },
      { n: 6, sel: ".drawer-form button[type=submit]" }
    ] } }
  ] },

  { hash: "track", ops: [{ shot: { name: "05-track", marks: [
    { n: 1, sel: ".track-form input" },
    { n: 2, sel: ".track-form select" },
    { n: 3, sel: ".track-form button[type=submit]" },
    { n: 4, sel: ".nav-sub" }
  ] } }] },

  { hash: "agents", ops: [{ shot: { name: "06-agents", marks: [
    { n: 1, sel: ".agent-list .search" },
    { n: 2, sel: ".agent-list ul" },
    { n: 3, sel: ".agent-detail .table-wrap" }
  ] } }] },

  { hash: "register", settle: 7000, ops: [{ shot: { name: "07-register", marks: [
    { n: 1, js: T(".head-actions .btn", "Add entry") },
    { n: 2, js: T(".head-actions .btn", "Sync BL") },
    { n: 3, sel: ".view .toolbar .search" },
    { n: 4, sel: ".picker > .btn" },
    { n: 5, sel: ".filter-row" },
    { n: 6, sel: ".register-table tbody tr:nth-child(3)" },
    { n: 7, sel: ".table-foot" }
  ] } }] },

  { hash: "register", settle: 7000, ops: [
    { js: setSelect("select[aria-label='Filter Type']", "EXPORT"), after: 1200 },
    { shot: { name: "08-register-filter", marks: [
      { n: 1, sel: "select[aria-label='Filter Type']" },
      { n: 2, js: T(".toolbar .btn", "Clear") },
      { n: 3, sel: ".table-foot span" }
    ] } }
  ] },

  { hash: "register", settle: 7000, ops: [
    { js: click(`document.querySelector('.picker > .btn')`) },
    { shot: { name: "09-columns", marks: [
      { n: 1, sel: ".picker-presets" },
      { n: 2, sel: ".picker-list" }
    ] } }
  ] },

  { hash: "register", settle: 7000, h: 1500, ops: [
    { js: click(`[...document.querySelectorAll('.register-table tbody tr')].find((r) => /5098/.test(r.textContent))`), after: 1200 },
    { shot: { name: "10-row-panel", clip: ".drawer", pad: 0, marks: [
      { n: 1, sel: ".row-nav" },
      { n: 2, sel: ".container-list" },
      { n: 3, js: T(".drawer-actions .btn", "Track BL") },
      { n: 4, js: T(".drawer-actions .btn", "Edit row") }
    ] } }
  ] },

  { hash: "register", settle: 7000, ops: [
    { js: click(T(".head-actions .btn", "Add entry")), after: 1500 },
    { shot: { name: "11-add-entry", clip: ".modal", pad: 0, marks: [
      { n: 1, js: `document.querySelector('.modal input')` },
      { n: 2, js: `document.querySelector('.modal select')` },
      { n: 3, js: `document.querySelector('.modal button[type=submit], .modal .btn-primary')` }
    ] } }
  ] },

  { hash: "register", settle: 7000, ops: [
    { js: click(T(".head-actions .btn", "Sync BL")) },
    { shot: { name: "12-sync-bl", clip: { x: 250, y: 70, w: 1190, h: 190 }, pad: 0, marks: [
      { n: 1, sel: ".track-form input" },
      { n: 2, sel: ".track-form select" },
      { n: 3, sel: ".track-form button[type=submit]" }
    ] } }
  ] },

  { hash: "scan", ops: [
    { shot: { name: "13-scan", marks: [
      { n: 1, sel: ".view-head .tabs" },
      { n: 2, sel: ".scan-drop" },
      { n: 3, sel: ".scan-drop .btn" }
    ] } },
    { upload: "input[type=file]", file: SAMPLE, after: 2500 },
    { shot: { name: "14-scanning", clip: ".scan-drop", marks: [] } },
    { waitFor: "Boolean(document.querySelector('.scan-review'))", timeout: 300000, after: 1500 },
    { shot: { name: "15-review", marks: [
      { n: 1, sel: ".scan-review > p.muted" },
      { n: 2, sel: ".scan-review tbody tr:nth-child(2) input.input" },
      { n: 3, sel: ".scan-review tbody tr:nth-child(2) td:last-child" },
      { n: 4, sel: ".scan-actions .btn-primary" }
    ] } },
    { js: `document.querySelector('.scan-review tbody tr:last-child').scrollIntoView({ block: "center" })`, after: 600 },
    { shot: { name: "16-review-notes", marks: [
      { n: 1, js: `document.querySelector('.scan-note')` },
      { n: 2, sel: ".scan-actions .btn-primary" }
    ] } },
    { js: click(`document.querySelector('.scan-actions .btn-primary')`), after: 2500 },
    { js: "window.scrollTo(0,0)", after: 500 },
    { shot: { name: "17-saved", clip: { x: 230, y: 0, w: 1210, h: 330 }, pad: 0, marks: [{ n: 1, sel: ".notice" }] } }
  ] },

  { hash: "scan", ops: [
    { upload: "input[type=file]", file: "D:/Projects/kenzol-demo/input/20261106091519.pdf", after: 2500 },
    { waitFor: "Boolean(document.querySelector('.scan-review'))", timeout: 300000, after: 1500 },
    { js: click(`document.querySelector('.scan-actions .btn-primary')`), after: 3000 },
    { js: "window.scrollTo(0,0)", after: 500 },
    { shot: { name: "17-saved", clip: ".notice", pad: 40, marks: [{ n: 1, sel: ".notice" }] } }
  ] },

  { hash: "scan/documents", ops: [{ shot: { name: "18-documents", marks: [
    { n: 1, sel: ".docs-folders" },
    { n: 2, sel: ".docs-main .search" },
    { n: 3, sel: ".doc-card" },
    { n: 4, sel: ".doc-actions .link-btn, .doc-actions .badge" },
    { n: 5, sel: ".doc-buttons" }
  ] } }] },

  { hash: "dashboard", ops: [
    { js: click(`document.querySelector('.bell-btn')`), after: 1000 },
    { shot: { name: "19-bell", clip: ".popover", pad: 0, marks: [
      { n: 1, sel: ".note-section:nth-child(1) .note-section-head" },
      { n: 2, sel: ".note:first-child .note-main" },
      { n: 3, js: T(".note:first-child .note-actions .btn", "Mark") },
      { n: 4, js: T(".note:first-child .note-actions .btn", "Dismiss") },
      { n: 5, js: T(".note:first-child .note-actions .btn", "received") },
      { n: 6, sel: ".popover-foot" }
    ] } },
    { js: `(() => { const b = document.querySelector('.popover-body'); const sec = document.querySelector('.note-section:nth-child(2)'); b.scrollTop += sec.getBoundingClientRect().top - b.getBoundingClientRect().top; })()`, after: 600 },
    { shot: { name: "20-bell-refunds", clip: ".popover", pad: 0, marks: [
      { n: 1, sel: ".note-section:nth-child(2) .note-section-head" },
      { n: 2, js: `document.querySelector('.note-section:nth-child(2) .note .note-main span')` },
      { n: 3, js: T(".note-section:nth-child(2) .note .note-actions .btn", "Refund received") }
    ] } }
  ] },

  { hash: "notifications", ops: [{ shot: { name: "21-history", marks: [
    { n: 1, sel: ".view .toolbar .tabs" },
    { n: 2, sel: ".history-section h2" },
    { n: 3, js: `document.querySelector('.history-section .cell-action')` }
  ] } }] },

  { hash: "dashboard", ops: [
    { js: click(`document.querySelector("button[aria-label='Change password']")`), after: 800 },
    { shot: { name: "22-password", clip: ".auth-modal", pad: 0, marks: [] } }
  ] },

  { hash: "admin/users", ops: [{ shot: { name: "23-admin-users", marks: [
    { n: 1, sel: "[aria-label='Admin sections']" },
    { n: 2, sel: ".admin-form" },
    { n: 3, sel: ".view .table-wrap" }
  ] } }] },
  { hash: "admin/agents", ops: [{ shot: { name: "24-admin-agents", marks: [] } }] },
  { hash: "admin/activity", ops: [{ shot: { name: "25-admin-activity", marks: [] } }] },
  { hash: "admin/deleted", ops: [{ shot: { name: "26-admin-deleted", marks: [] } }] },

  { hash: "dashboard", w: 390, h: 844, dsf: 2, mobile: true, ops: [
    { shot: { name: "27-phone", marks: [
      { n: 1, sel: ".menu-btn" },
      { n: 2, sel: ".bell-btn" }
    ] } }
  ] }
];
