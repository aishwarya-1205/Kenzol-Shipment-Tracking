-- Each workbook row is stored as JSON keyed by its Excel header, so the
-- columns you have in the sheet (including ones I haven't seen) are all kept.
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rows (
  rownum INTEGER PRIMARY KEY,           -- original Excel row number
  bl_key TEXT NOT NULL DEFAULT '',      -- '|TOKEN1|TOKEN2|' normalized BL tokens
  data   TEXT NOT NULL                  -- JSON object: { "BL NUMBER": "...", ... }
);

-- Rows removed from the register, kept so an admin can restore them.
CREATE TABLE IF NOT EXISTS deleted_rows (
  rownum     INTEGER PRIMARY KEY,
  bl_key     TEXT NOT NULL DEFAULT '',
  data       TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  deleted_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'user')),
  teams         TEXT NOT NULL DEFAULT '',   -- for role 'user': comma-separated teams (sales, accounts, ...)
  active        INTEGER NOT NULL DEFAULT 1,
  must_change   INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,            -- SHA-256 of the cookie value
  user_id    INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_failures (
  key      TEXT PRIMARY KEY,              -- 'username|ip'
  count    INTEGER NOT NULL,
  first_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,
  username  TEXT NOT NULL,                -- kept as text so entries outlive the account
  action    TEXT NOT NULL,                -- e.g. row.update, user.create
  entity_id TEXT NOT NULL DEFAULT '',
  summary   TEXT NOT NULL,
  changes   TEXT                          -- JSON: { "Column": { "from": ..., "to": ... } }
);
CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log(at);

-- The Agent Master list. name_key ignores case, spacing and punctuation to stop duplicates.
CREATE TABLE IF NOT EXISTS agents (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  name_key   TEXT NOT NULL UNIQUE,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- Notifications are worked out from the register; this log is what makes a history possible.
CREATE TABLE IF NOT EXISTS notification_log (
  id          TEXT PRIMARY KEY,           -- 'arrival:<bl>' or 'refund:<row>'
  data        TEXT NOT NULL,
  first_seen  TEXT NOT NULL,
  resolved_at TEXT
);

-- Read and dismissed are per person: one user's dismissal does not hide it from the others.
CREATE TABLE IF NOT EXISTS notification_state (
  user_id         INTEGER NOT NULL,
  notification_id TEXT NOT NULL,
  read_at         TEXT,
  dismissed_at    TEXT,
  PRIMARY KEY (user_id, notification_id)
);

-- Documents read by the scanner. The file itself is in the Cloud Storage bucket, named by its
-- SHA-256 (id); rownum is set once the reviewed values are saved to the register.
CREATE TABLE IF NOT EXISTS documents (
  id           TEXT PRIMARY KEY,
  object       TEXT NOT NULL,
  filename     TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size         INTEGER NOT NULL,
  pages        INTEGER,
  scanned_at   TEXT NOT NULL,
  scanned_by   TEXT NOT NULL,
  exit_no      TEXT,
  rownum       INTEGER
);
CREATE INDEX IF NOT EXISTS documents_scanned_at ON documents(scanned_at);

-- Register rows raised as orders on the Orders page (EST number first). Only these follow the
-- order steps; older rows that happen to have an EST number do not.
CREATE TABLE IF NOT EXISTS orders (
  rownum      INTEGER PRIMARY KEY,
  raised_at   TEXT NOT NULL,
  raised_by   TEXT NOT NULL,
  parent      INTEGER,               -- a further dispatch of an order: the order's row
  held_at     TEXT,                  -- set while Sales has the order on hold
  held_by     TEXT,
  hold_reason TEXT,
  cancelled_at  TEXT,                -- set while Sales has the order cancelled
  cancelled_by  TEXT,
  cancel_reason TEXT
);

-- Further POs of an order (the first PO's dates are in the order's register row).
CREATE TABLE IF NOT EXISTS order_pos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_row  INTEGER NOT NULL,
  expected   TEXT NOT NULL,
  received   TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  delay_reason TEXT                 -- why the PM arrived after its expected date
);
CREATE INDEX IF NOT EXISTS order_pos_order ON order_pos(order_row);
