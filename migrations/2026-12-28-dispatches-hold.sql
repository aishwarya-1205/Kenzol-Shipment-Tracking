-- Several dispatches per order, and orders on hold.
-- Run once, BEFORE deploying the Worker that reads these columns:
--   npx wrangler d1 execute kenzol --remote --file=migrations/2026-12-28-dispatches-hold.sql
-- parent: set on a further dispatch of an order (its own register row): the order's row.
-- held_at / held_by / hold_reason: set while Sales has put the order on hold.
ALTER TABLE orders ADD COLUMN parent INTEGER;
ALTER TABLE orders ADD COLUMN held_at TEXT;
ALTER TABLE orders ADD COLUMN held_by TEXT;
ALTER TABLE orders ADD COLUMN hold_reason TEXT;
