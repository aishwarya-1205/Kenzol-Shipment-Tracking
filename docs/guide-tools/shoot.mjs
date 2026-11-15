// Screenshots for the employee guide, through the Chrome DevTools protocol.
// node --experimental-websocket shoot.mjs <outdir> <cookie> <scenarios.mjs>
import { spawn } from "child_process";
import fs from "fs";
const [out, cookie, scenarioFile] = process.argv.slice(2);
const all = (await import("file:///" + scenarioFile)).scenarios;
const only = (process.env.ONLY || "").split(",").filter(Boolean);
const scenarios = only.length ? all.filter((sc) => (sc.ops || []).some((op) => op.shot && only.includes(op.shot.name))) : all;
const port = 9400 + Math.floor(Math.random() * 400);
const profile = `${out}/profile-${port}`;
const chrome = spawn("C:/Program Files/Google/Chrome/Application/chrome.exe", ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 60 && !ws; i++) {
  try { const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); const page = list.find((t) => t.type === "page"); if (page) ws = page.webSocketDebuggerUrl; } catch {}
  if (!ws) await wait(250);
}
const sock = new WebSocket(ws);
await new Promise((r) => (sock.onopen = r));
let id = 0; const pending = new Map();
sock.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d.result ?? d.error); pending.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); sock.send(JSON.stringify({ id: n, method, params })); });
const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))?.result?.value;
await send("Network.enable");
await send("DOM.enable");
await send("Page.enable");
// Freeze animations mid-way so pictures are steady.
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

const RECT = `(sel) => { const el = typeof sel === "string" ? document.querySelector(sel) : sel; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }`;

for (const sc of scenarios) {
  const w = sc.w || 1440, h = sc.h || 900, dsf = sc.dsf || 1.5;
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dsf, mobile: Boolean(sc.mobile) });
  await send("Network.clearBrowserCookies");
  if (sc.login !== false) await send("Network.setCookie", { name: "kenzol_session", value: cookie, url: "http://127.0.0.1:8787" });
  await send("Page.navigate", { url: "about:blank" }); await wait(200);
  await send("Page.navigate", { url: `http://127.0.0.1:8787/#${sc.hash}` });
  await wait(sc.settle || 5000);
  for (const op of sc.ops || []) {
    if (op.js) { await evaluate(op.js); await wait(op.after ?? 700); }
    if (op.wait) await wait(op.wait);
    if (op.waitFor) {
      const until = Date.now() + (op.timeout || 30000);
      while (Date.now() < until && !(await evaluate(op.waitFor))) await wait(1000);
      await wait(op.after ?? 800);
    }
    if (op.upload) {
      const { root } = await send("DOM.getDocument", { depth: -1, pierce: true });
      const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: op.upload });
      await send("DOM.setFileInputFiles", { nodeId, files: [op.file] });
      await wait(op.after ?? 1500);
    }
    if (op.shot) {
      const s = op.shot;
      const marks = [];
      for (const m of s.marks || []) {
        const rect = await evaluate(`(${RECT})(${m.js ? m.js : JSON.stringify(m.sel)})`);
        if (!rect) console.log(`  ! ${s.name}: mark ${m.n} not found (${m.sel || m.js})`);
        else marks.push({ ...m, rect });
      }
      let clip = null;
      if (s.clip) clip = typeof s.clip === "string" ? await evaluate(`(${RECT})(${JSON.stringify(s.clip)})`) : s.clip;
      const params = { format: "png" };
      if (clip) params.clip = { x: Math.max(0, clip.x - (s.pad ?? 12)), y: Math.max(0, clip.y - (s.pad ?? 12)), width: clip.w + 2 * (s.pad ?? 12), height: clip.h + 2 * (s.pad ?? 12), scale: 1 };
      const { data } = await send("Page.captureScreenshot", params);
      fs.writeFileSync(`${out}/${s.name}.png`, Buffer.from(data, "base64"));
      fs.writeFileSync(`${out}/${s.name}.json`, JSON.stringify({ dsf, clip: params.clip || null, marks }));
      console.log(`shot ${s.name} (${marks.length} marks)`);
    }
  }
}
sock.close(); chrome.kill();
