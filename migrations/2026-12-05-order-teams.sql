-- Teams for the order steps (Sales, Accounts, Purchase, Production, Dispatch) and the orders list.
-- Run once on a database created before this change, BEFORE deploying the Worker that reads them:
--   npx wrangler d1 execute kenzol --remote --file=migrations/2026-12-05-order-teams.sql
ALTER TABLE users ADD COLUMN teams TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS orders (
  rownum    INTEGER PRIMARY KEY,
  raised_at TEXT NOT NULL,
  raised_by TEXT NOT NULL
);
