-- The reason a further PO's PM arrived after its expected date (the first PO's and production's
-- reasons are register columns: PM DELAY REASON, PRODUCTION DELAY REASON). Run once, BEFORE deploying:
--   npx wrangler d1 execute kenzol --remote --file=migrations/2027-01-01-delay-reasons.sql
ALTER TABLE order_pos ADD COLUMN delay_reason TEXT;
