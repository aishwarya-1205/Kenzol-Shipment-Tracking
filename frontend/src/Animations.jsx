import { useEffect, useState } from "react";

/* Loading animations. Pure SVG + CSS (see "Animations" in styles.css), so they cost nothing to
   load, and they hold still for anyone whose system asks for reduced motion. */

/* A container ship sailing from the port crane to the lighthouse, on rolling water. */
export function ShipLoader({ label, hint, size = "md" }) {
  return (
    <div className={`ship-loader ship-${size}`} role="status" aria-live="polite">
      <svg viewBox="0 0 240 80" aria-hidden="true">
        <defs>
          <clipPath id="sea-clip"><rect x="0" y="0" width="240" height="80" /></clipPath>
        </defs>

        {/* Port: quay and crane */}
        <g className="anim-port">
          <rect x="4" y="60" width="38" height="10" rx="1.5" />
          <path d="M18 60 V22 M14 60 L18 40 L22 60 M18 24 H46 M42 24 V36" />
          <rect x="38" y="36" width="8" height="5" rx="1" className="anim-crane-box" />
        </g>

        {/* Destination: lighthouse with a blinking light */}
        <g className="anim-port">
          <path d="M214 70 L218 34 H226 L230 70 Z" />
          <rect x="215.5" y="28" width="13" height="6" rx="1" />
        </g>
        <circle cx="222" cy="31" r="2.6" className="anim-beacon" />

        {/* Route */}
        <path d="M48 52 Q130 18 210 52" className="anim-route" />

        {/* Ship */}
        <g className="anim-ship">
          <g className="anim-bob">
            <rect x="6" y="46" width="9" height="8" rx="1" className="anim-box-a" />
            <rect x="16" y="46" width="9" height="8" rx="1" className="anim-box-b" />
            <rect x="26" y="46" width="9" height="8" rx="1" className="anim-box-a" />
            <rect x="11" y="39" width="9" height="7" rx="1" className="anim-box-c" />
            <rect x="21" y="39" width="9" height="7" rx="1" className="anim-box-b" />
            <path d="M37 54 V38 H45 V54 Z" className="anim-bridge" />
            <rect x="39" y="41" width="4" height="2.5" className="anim-window" />
            <path d="M0 54 H54 L48 66 H6 Z" className="anim-hull" />
          </g>
        </g>

        {/* Water: two wave bands drifting at different speeds */}
        <g clipPath="url(#sea-clip)">
          <path className="anim-wave anim-wave-back" d="M0 66 q10 -4 20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 V80 H0 Z" />
          <path className="anim-wave anim-wave-front" d="M0 70 q10 -4 20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 t20 0 V80 H0 Z" />
        </g>
      </svg>
      {label && <strong>{label}</strong>}
      {hint && <span className="muted">{hint}</span>}
    </div>
  );
}

/* A declaration under a scanning beam, next to an oil can dripping onto a turning gear. */
export function ScanLoader({ waking = false }) {
  const seconds = useElapsed(waking);
  return (
    <div className="scan-loader" role="status" aria-live="polite">
      <svg viewBox="0 0 220 120" aria-hidden="true">
        {/* Document */}
        <g className="anim-doc">
          <path d="M28 8 H86 L100 22 V112 H28 Z" />
          <path d="M86 8 V22 H100" className="anim-doc-fold" />
        </g>
        <g className="anim-doc-lines">
          <rect x="36" y="30" width="34" height="4" rx="2" />
          <rect x="36" y="42" width="54" height="3" rx="1.5" />
          <rect x="36" y="50" width="46" height="3" rx="1.5" />
          <rect x="36" y="62" width="22" height="9" rx="1.5" className="anim-field anim-field-1" />
          <rect x="62" y="62" width="28" height="9" rx="1.5" className="anim-field anim-field-2" />
          <rect x="36" y="80" width="54" height="3" rx="1.5" />
          <rect x="36" y="88" width="40" height="3" rx="1.5" />
          <rect x="36" y="98" width="26" height="7" rx="1.5" className="anim-field anim-field-3" />
        </g>
        <g className="anim-beam">
          <rect x="22" y="0" width="84" height="12" className="anim-beam-glow" />
          <rect x="22" y="10" width="84" height="2.5" rx="1.25" className="anim-beam-line" />
        </g>

        {/* Oil can */}
        <g className="anim-can">
          <path d="M150 22 H176 V44 H150 Z" />
          <path d="M150 28 L136 20 L133 23 L148 34" />
          <path d="M158 22 V16 H168 V22" />
        </g>
        <path className="anim-drop" d="M134 28 C134 28 129 35 129 38 A5 5 0 0 0 139 38 C139 35 134 28 134 28 Z" />

        {/* Gear */}
        <g className="anim-gear">
          <circle cx="134" cy="88" r="17" className="anim-gear-teeth" />
          <circle cx="134" cy="88" r="13" className="anim-gear-body" />
          <circle cx="134" cy="88" r="4.5" className="anim-gear-hub" />
        </g>
        <g className="anim-gear anim-gear-small">
          <circle cx="166" cy="102" r="10" className="anim-gear-teeth" />
          <circle cx="166" cy="102" r="7.5" className="anim-gear-body" />
          <circle cx="166" cy="102" r="2.5" className="anim-gear-hub" />
        </g>
      </svg>
      {waking ? (
        <>
          <strong>Starting the scanner…</strong>
          <span className="muted">It sleeps when nobody is scanning and takes about a minute to wake · {seconds}s</span>
          <span className="muted small">Your document is read as soon as it is ready.</span>
        </>
      ) : (
        <>
          <strong>Reading the document…</strong>
          <span className="muted">Looking for the Exit No, containers and cheque details · {seconds}s</span>
          <span className="muted small">This usually takes under a minute.</span>
        </>
      )}
    </div>
  );
}

// Seconds since mount, restarting whenever `phase` changes.
function useElapsed(phase) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    setSeconds(0);
    const id = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(id);
  }, [phase]);
  return seconds;
}

/* Behind the sign-in card: shipping routes between the register's real ports with ships moving
   along them, slow gears for the lubricants side of the business, and ships crossing the sea. */
const PORTS = [
  { name: "Jebel Ali", x: 1090, y: 430 },
  { name: "Sharjah", x: 1130, y: 392 },
  { name: "Mombasa", x: 1010, y: 640 },
  { name: "Dar es Salaam", x: 880, y: 700 },
  { name: "Douala", x: 260, y: 560 },
  { name: "Baghdad", x: 1000, y: 260 },
  { name: "Antwerp", x: 330, y: 150 },
  { name: "Mundra", x: 1320, y: 480 }
];
const ROUTES = [
  { from: 0, to: 3, bend: -120, dur: 11 },
  { from: 0, to: 4, bend: -170, dur: 15 },
  { from: 1, to: 6, bend: -150, dur: 14 },
  { from: 0, to: 7, bend: -60, dur: 8 },
  { from: 1, to: 2, bend: 90, dur: 10 },
  { from: 0, to: 5, bend: 40, dur: 9 }
];

function routePath({ from, to, bend }) {
  const a = PORTS[from];
  const b = PORTS[to];
  return `M${a.x} ${a.y} Q${(a.x + b.x) / 2} ${(a.y + b.y) / 2 + bend} ${b.x} ${b.y}`;
}

function MiniShip({ scale = 1 }) {
  return (
    <g transform={`scale(${scale})`}>
      <g className="login-bob">
        <rect x="6" y="46" width="9" height="8" rx="1" className="anim-box-a" />
        <rect x="16" y="46" width="9" height="8" rx="1" className="anim-box-b" />
        <rect x="26" y="46" width="9" height="8" rx="1" className="anim-box-a" />
        <rect x="11" y="39" width="9" height="7" rx="1" className="anim-box-c" />
        <rect x="21" y="39" width="9" height="7" rx="1" className="anim-box-b" />
        <path d="M37 54 V38 H45 V54 Z" className="anim-bridge" />
        <path d="M0 54 H54 L48 66 H6 Z" className="anim-hull" />
      </g>
    </g>
  );
}

const wave = (y, amp) => `M0 ${y} ${Array.from({ length: 40 }, () => `q20 ${-amp} 40 0 t40 0`).join(" ")} V900 H0 Z`;

export function LoginScene() {
  const [still] = useState(() => typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches));
  return (
    <div className="login-scene" aria-hidden="true">
      <svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="login-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fbfaf7" />
            <stop offset="0.7" stopColor="#f1f5f6" />
            <stop offset="1" stopColor="#e3eef3" />
          </linearGradient>
          <pattern id="login-grid" width="48" height="48" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="#d9d8d2" />
          </pattern>
        </defs>
        <rect width="1440" height="900" fill="url(#login-sky)" />
        <rect width="1440" height="760" fill="url(#login-grid)" opacity="0.6" />

        <g className="login-gear login-gear-big"><circle cx="1290" cy="140" r="120" className="login-teeth" /><circle cx="1290" cy="140" r="98" className="login-gear-body" /><circle cx="1290" cy="140" r="34" className="login-gear-hub" /></g>
        <g className="login-gear login-gear-small"><circle cx="1130" cy="250" r="62" className="login-teeth" /><circle cx="1130" cy="250" r="48" className="login-gear-body" /><circle cx="1130" cy="250" r="16" className="login-gear-hub" /></g>
        <g className="login-gear login-gear-left"><circle cx="110" cy="200" r="80" className="login-teeth" /><circle cx="110" cy="200" r="62" className="login-gear-body" /><circle cx="110" cy="200" r="22" className="login-gear-hub" /></g>

        {ROUTES.map((route, i) => (
          <g key={i}>
            <path id={`login-route-${i}`} d={routePath(route)} className="login-route" />
            {!still && (
              <circle r="4.5" className="login-vessel">
                <animateMotion dur={`${route.dur}s`} repeatCount="indefinite" begin={`${-i * 1.7}s`}>
                  <mpath href={`#login-route-${i}`} />
                </animateMotion>
              </circle>
            )}
          </g>
        ))}
        {PORTS.map((port, i) => (
          <g key={port.name} className="login-port">
            <circle cx={port.x} cy={port.y} r="10" className="login-port-pulse" style={{ animationDelay: `${i * 0.35}s` }} />
            <circle cx={port.x} cy={port.y} r="4" className="login-port-dot" />
            <text x={port.x + 9} y={port.y - 8}>{port.name}</text>
          </g>
        ))}

        <path d={wave(770, 6)} className="login-wave login-wave-1" />
        <g className="login-ship login-ship-far"><MiniShip scale={1.1} /></g>
        <path d={wave(795, 8)} className="login-wave login-wave-2" />
        <g className="login-ship login-ship-near"><MiniShip scale={2} /></g>
        <path d={wave(830, 10)} className="login-wave login-wave-3" />
      </svg>
    </div>
  );
}
