-- Sales can cancel an order (and reopen it). Run once, BEFORE deploying the Worker that reads these:
--   npx wrangler d1 execute kenzol --remote --file=migrations/2026-12-31-order-cancel.sql
ALTER TABLE orders ADD COLUMN cancelled_at TEXT;
ALTER TABLE orders ADD COLUMN cancelled_by TEXT;
ALTER TABLE orders ADD COLUMN cancel_reason TEXT;
