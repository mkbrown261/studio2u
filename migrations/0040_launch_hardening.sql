-- Launch hardening pass (2026-12-03). Additive except where noted.

-- #12: the Stripe webhook looks bookings up by checkout session on every event.
CREATE INDEX IF NOT EXISTS idx_bookings_checkout_session ON bookings(stripe_checkout_session_id);
-- Slot checks (engineer + date), account booking lists, and the abandoned-checkout sweep.
CREATE INDEX IF NOT EXISTS idx_bookings_engineer_date ON bookings(engineer_profile_id, session_date);
CREATE INDEX IF NOT EXISTS idx_bookings_customer_user ON bookings(customer_user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status_created ON bookings(status, created_at);
CREATE INDEX IF NOT EXISTS idx_package_purchases_customer_user ON package_purchases(customer_user_id);

-- #5: package hours are now reserved atomically when a redemption booking is created
-- (1 = this booking holds hours; released if it is cancelled/rejected). Legacy rows stay
-- 0 and keep the old "deduct when completed" behaviour.
ALTER TABLE bookings ADD COLUMN package_hours_reserved INTEGER NOT NULL DEFAULT 0;
-- #4: why a booking/purchase was cancelled ('checkout_expired' lets a late payment reinstate it).
ALTER TABLE bookings ADD COLUMN cancel_reason TEXT;
ALTER TABLE package_purchases ADD COLUMN cancel_reason TEXT;

-- #6: at most one credit-redemption debit per booking. Any duplicates are the
-- double-debit bug itself; record them in audit_log, then remove the extras
-- (keeps the earliest row) so the customer's balance is correct.
INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, metadata)
  SELECT 'system', 'migration-0040', 'account_credit.duplicate_redemption_removed', 'account_credit', CAST(a.id AS TEXT),
         json_object('user_id', a.user_id, 'amount', a.amount, 'booking_id', a.related_booking_id)
  FROM account_credits a
  WHERE a.reason = 'booking_redemption' AND a.related_booking_id IS NOT NULL
    AND a.id > (SELECT MIN(b.id) FROM account_credits b WHERE b.reason = 'booking_redemption' AND b.related_booking_id = a.related_booking_id);
DELETE FROM account_credits
  WHERE reason = 'booking_redemption' AND related_booking_id IS NOT NULL
    AND id > (SELECT MIN(b.id) FROM account_credits b WHERE b.reason = 'booking_redemption' AND b.related_booking_id = account_credits.related_booking_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_account_credits_booking_redemption ON account_credits(related_booking_id) WHERE reason = 'booking_redemption';

-- #6: Stripe events already handled (dedupe + audit trail).
CREATE TABLE IF NOT EXISTS stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  processed_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- #8: fixed-window request counters (one atomic UPSERT per check).
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_window ON rate_limit_buckets(window_start);

-- #7: single-use password reset links (only the SHA-256 of the token is stored).
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT 'self',
  expires_at DATETIME NOT NULL,
  used_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);

-- #7 (destructive, intentional): sessions and admin_sessions now store SHA-256(token)
-- instead of the raw cookie value. Existing rows hold raw tokens and can never match
-- again, so remove them. Effect: every user and admin signs in once more.
DELETE FROM sessions;
DELETE FROM admin_sessions;
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- #5/#6: one key per booking request. Used to make the slot-checked INSERT and the
-- package-hours reservation one atomic batch, and to replay a retried/double-clicked
-- POST /api/bookings instead of creating a second booking.
ALTER TABLE bookings ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_bookings_idempotency_key ON bookings(idempotency_key) WHERE idempotency_key IS NOT NULL;
