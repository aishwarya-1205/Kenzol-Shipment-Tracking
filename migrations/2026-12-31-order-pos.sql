-- Several POs per order: the first PO's dates stay in the order's register row (PM EXPECTED DATE,
-- PM RECEIVED DATE); each further PO is a row here. Run once, BEFORE deploying the Worker:
--   npx wrangler d1 execute kenzol --remote --file=migrations/2026-12-31-order-pos.sql
CREATE TABLE IF NOT EXISTS order_pos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_row  INTEGER NOT NULL,           -- the order's register row
  expected   TEXT NOT NULL,              -- PM expected at the plant (YYYY-MM-DD)
  received   TEXT,                       -- PM received (YYYY-MM-DD), once it arrives
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS order_pos_order ON order_pos(order_row);
