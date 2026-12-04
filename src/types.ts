export type Bindings = {
  DB: D1Database
  R2: R2Bucket
  YOUTUBE_DATA_API_KEY?: string
  ADMIN_PASSWORD?: string
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
  // 32 random bytes, base64 encoded; set as a Cloudflare secret, never commit.
  LLM_KEY_ENCRYPTION_SECRET?: string
  // Signs private customer booking/package links (see lib/booking-access.ts).
  // Optional: falls back to an existing secret with domain separation.
  BOOKING_LINK_SECRET?: string
  // Transactional email (password reset) via Resend. Both must be set to send.
  RESEND_API_KEY?: string
  ALERT_EMAIL_FROM?: string
  // Operator alerts (cron failures, webhook failures) to a private ntfy.sh topic.
  OPS_NTFY_TOPIC?: string
}

export type AppEnv = {
  Bindings: Bindings
}

export interface Engineer {
  id: number
  name: string
  bio: string | null
  photo_url: string | null
  genres: string | null
  travel_radius_miles: number | null
  cashapp_handle: string | null
  rating: number
  is_active: number
}

export interface Service {
  id: number
  slug: string
  name: string
  description: string | null
  is_bookable: number
  base_rate_note: string | null
  sort_order: number
}

export type BookingStatus =
  | 'pending_payment'
  | 'pending_approval'
  | 'confirmed'
  | 'completed'
  | 'cancelled'
  | 'rejected'

export interface Booking {
  id: number
  customer_id: number
  engineer_id: number
  engineer_profile_id: number | null
  customer_user_id: number | null
  reviewed?: number
  service_id: number
  session_date: string
  session_time: string
  duration_hours: number
  is_custom_time_request: number
  location_type: string
  location_address: string | null
  special_notes: string | null
  song_count: number | null
  genre: string | null
  customer_name: string
  customer_email: string
  customer_phone: string
  is_first_time_rate: number
  price_amount: number
  price_breakdown: string | null
  payment_method: string
  payment_proof_url: string | null
  payment_transaction_id: string | null
  stripe_payment_intent_id: string | null
  stripe_checkout_session_id: string | null
  platform_fee_amount: number | null
  engineer_payout_amount: number | null
  credit_applied_cents: number
  package_purchase_id: number | null
  package_hours_reserved?: number
  cancel_reason?: string | null
  idempotency_key?: string | null
  status: BookingStatus
  admin_notes: string | null
  created_at: string
  updated_at: string
}
