import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { getSessionUser } from '../lib/session'
import {
  getEngineerProfileByUserId,
  upsertEngineerProfile,
  getPortfolioItems,
  addPortfolioItem,
  deletePortfolioItem,
  setEngineerStripeAccountId,
  updateEngineerStripeStatus,
  addToEngineerStorageUsed
} from '../lib/db-engineers'
import { getBookingsByEngineerProfile, transitionBookingStatus, getBookingById } from '../lib/db'
import { onBookingCompleted } from '../lib/booking-lifecycle'
import { ensureReferralCode, getReferralStatsForUser, getAccountCreditBalance } from '../lib/db-referrals'
import { setUserRoles } from '../lib/db-users'
import { geocodeLocation, jitterCoordinate } from '../lib/geocode'
import {
  getWeeklyAvailability,
  setWeeklyAvailability,
  getOverridesForDate,
  setOverridesForDate,
  deleteOverrideDate,
  getUpcomingOverrides
} from '../lib/db-availability'
import {
  getStripeClient,
  createConnectAccount,
  createAccountOnboardingLink,
  getAccountStatus,
  getOrCreateSubscriptionCustomer,
  createSubscriptionCheckoutSession,
  createBillingPortalSession
} from '../lib/stripe'
import { validateImageUpload, validateProjectFileUpload } from '../lib/upload-validation'
import { logAuditEvent } from '../lib/audit-log'
import {
  getProjectsForEngineer,
  getProjectById,
  createProject,
  deleteProject,
  getProjectFiles,
  addProjectFile,
  getProjectFileById,
  deleteProjectFile
} from '../lib/db-projects'
import { getTierConfig } from '../lib/subscriptions'
import {
  getPackageOffersForEngineer,
  createPackageOffer,
  setPackageOfferActive,
  deletePackageOffer,
  getPackagePurchasesForEngineer
} from '../lib/db-packages'
import {
  getMessagesForBooking,
  sendMessage,
  markMessagesReadByEngineer,
  getUnreadCountsForEngineer
} from '../lib/db-messages'
import { MessagesThreadPage } from '../pages/messages-thread'
import { DashboardHomePage } from '../pages/dashboard-home'
import { DashboardProfilePage } from '../pages/dashboard-profile'
import { DashboardPortfolioPage } from '../pages/dashboard-portfolio'
import { DashboardBookingsPage } from '../pages/dashboard-bookings'
import { DashboardAvailabilityPage } from '../pages/dashboard-availability'
import { DashboardPaymentsPage } from '../pages/dashboard-payments'
import { DashboardSubscriptionPage } from '../pages/dashboard-subscription'
import { DashboardProjectsPage } from '../pages/dashboard-projects'
import { DashboardPackagesPage } from '../pages/dashboard-packages'
import { BecomeEngineerPage } from '../pages/dashboard-become-engineer'
import { getSubscriptionPriceIds, priceIdFieldFor } from '../lib/subscriptions'
import { setEngineerStripeCustomerId, applyScheduledDowngradeIfDue } from '../lib/db-engineers'

export const dashboardRoutes = new Hono<AppEnv>()

// Require login for everything under /dashboard
dashboardRoutes.use('/dashboard/*', async (c, next) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  c.set('sessionUser' as never, user as never)
  await next()
})
dashboardRoutes.use('/dashboard', async (c, next) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  c.set('sessionUser' as never, user as never)
  await next()
})

dashboardRoutes.get('/dashboard', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = user.is_engineer === 1 ? await getEngineerProfileByUserId(c.env.DB, user.id) : null
  const referralCode = await ensureReferralCode(c.env.DB, user.id)
  const referralStats = await getReferralStatsForUser(c.env.DB, user.id)
  const creditBalance = await getAccountCreditBalance(c.env.DB, user.id)
  return c.render(
    <DashboardHomePage
      user={user}
      engineerProfile={profile}
      referralCode={referralCode}
      referralStats={referralStats}
      creditBalance={creditBalance}
    />,
    { title: 'Dashboard' }
  )
})

dashboardRoutes.get('/dashboard/become-engineer', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  if (user.is_engineer === 1) return c.redirect('/dashboard/profile')
  return c.render(<BecomeEngineerPage />, { title: 'Become an Engineer' })
})

dashboardRoutes.post('/dashboard/become-engineer', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  await setUserRoles(c.env.DB, user.id, true, user.is_artist === 1)
  return c.redirect('/dashboard/profile')
})

// ---------- Engineer profile builder ----------

dashboardRoutes.get('/dashboard/profile', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  if (user.is_engineer !== 1) return c.redirect('/dashboard/become-engineer')

  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  return c.render(<DashboardProfilePage profile={profile} />, { title: 'Your Profile' })
})

dashboardRoutes.post('/dashboard/profile', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  if (user.is_engineer !== 1) return c.redirect('/dashboard/become-engineer')

  const existing = await getEngineerProfileByUserId(c.env.DB, user.id)
  const formData = await c.req.formData()

  const displayName = ((formData.get('display_name') as string) || '').trim()
  const bio = ((formData.get('bio') as string) || '').trim()
  const hourlyRate = parseFloat((formData.get('hourly_rate') as string) || '40')
  const travelRadiusMiles = parseInt((formData.get('travel_radius_miles') as string) || '30', 10)
  const offerDiscount = formData.get('offer_discount') === '1'
  const discountAmount = offerDiscount ? parseFloat((formData.get('discount_amount') as string) || '0') : null
  const discountHours = offerDiscount ? parseFloat((formData.get('discount_hours') as string) || '0') : null
  const genres = ((formData.get('genres') as string) || '').trim()
  const equipmentText = ((formData.get('equipment_text') as string) || '').trim()
  const micSpec = ((formData.get('mic_spec') as string) || '').trim()
  const dawSpec = ((formData.get('daw_spec') as string) || '').trim()
  const interfaceSpec = ((formData.get('interface_spec') as string) || '').trim()
  // cashapp_handle is no longer collected on this form — Phase 3 M5 replaced the Cash
  // App deposit flow with mandatory Stripe Connect onboarding (see /dashboard/payments).
  // Preserve whatever value an existing pre-M5 profile already has (shown historically
  // on old bookings only); never blank it out, but never require or re-collect it either.
  const cashappHandle = existing?.cashapp_handle || ''
  const locationLabel = ((formData.get('location_label') as string) || '').trim()
  const offersRemote = formData.get('offers_remote') === '1'
  const remoteDetails = ((formData.get('remote_details') as string) || '').trim()

  if (!displayName || !bio || !locationLabel) {
    return c.render(<DashboardProfilePage profile={existing} error="Please fill out all required fields." />, { title: 'Your Profile' })
  }

  // Photo uploads — validated against an image-type allowlist + 5MB size cap
  // (security hardening pass) before ever touching R2.
  let photoUrl: string | undefined
  const photoFile = formData.get('photo') as File | null
  if (photoFile && photoFile.size > 0) {
    const check = validateImageUpload(photoFile)
    if (!check.valid) {
      return c.render(<DashboardProfilePage profile={existing} error={check.error} />, { title: 'Your Profile' })
    }
    const key = `engineer-photos/${user.id}-${Date.now()}.${check.extension}`
    await c.env.R2.put(key, await photoFile.arrayBuffer(), { httpMetadata: { contentType: photoFile.type } })
    photoUrl = key
  }

  let equipmentPhotoUrl: string | undefined
  const equipmentPhotoFile = formData.get('equipment_photo') as File | null
  if (equipmentPhotoFile && equipmentPhotoFile.size > 0) {
    const check = validateImageUpload(equipmentPhotoFile)
    if (!check.valid) {
      return c.render(<DashboardProfilePage profile={existing} error={check.error} />, { title: 'Your Profile' })
    }
    const key = `engineer-equipment/${user.id}-${Date.now()}.${check.extension}`
    await c.env.R2.put(key, await equipmentPhotoFile.arrayBuffer(), { httpMetadata: { contentType: equipmentPhotoFile.type } })
    equipmentPhotoUrl = key
  }

  // Geocode only if location changed (or first time) to avoid hammering Nominatim on every save
  let lat = existing?.lat ?? null
  let lng = existing?.lng ?? null
  if (!existing || existing.location_label !== locationLabel || lat == null) {
    const geo = await geocodeLocation(locationLabel)
    if (geo) {
      const jittered = jitterCoordinate(geo.lat, geo.lng)
      lat = jittered.lat
      lng = jittered.lng
    }
  }

  await upsertEngineerProfile(c.env.DB, {
    userId: user.id,
    displayName,
    bio,
    photoUrl,
    hourlyRate,
    firstTimeDiscountAmount: discountAmount,
    firstTimeDiscountHours: discountHours,
    genres,
    travelRadiusMiles,
    equipmentText,
    equipmentPhotoUrl,
    micSpec,
    dawSpec,
    interfaceSpec,
    cashappHandle,
    locationLabel,
    lat,
    lng,
    offersRemote,
    remoteDetails
  })

  const updated = await getEngineerProfileByUserId(c.env.DB, user.id)
  return c.render(<DashboardProfilePage profile={updated} success="Profile published! It's live on the engineer directory." />, { title: 'Your Profile' })
})

// ---------- Portfolio ----------

dashboardRoutes.get('/dashboard/portfolio', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const items = await getPortfolioItems(c.env.DB, profile.id)
  return c.render(<DashboardPortfolioPage items={items} />, { title: 'Your Portfolio' })
})

dashboardRoutes.post('/dashboard/portfolio', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const body = await c.req.parseBody()
  const title = ((body['title'] as string) || '').trim()
  const embedUrl = ((body['embed_url'] as string) || '').trim()

  if (!title || !embedUrl) {
    const items = await getPortfolioItems(c.env.DB, profile.id)
    return c.render(<DashboardPortfolioPage items={items} error="Please fill out both fields." />, { title: 'Your Portfolio' })
  }

  await addPortfolioItem(c.env.DB, profile.id, title, embedUrl)
  return c.redirect('/dashboard/portfolio')
})

dashboardRoutes.post('/dashboard/portfolio/:id/delete', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const itemId = parseInt(c.req.param('id'), 10)
  await deletePortfolioItem(c.env.DB, itemId, profile.id)
  return c.redirect('/dashboard/portfolio')
})

// ---------- Projects (deliverable file handoff) ----------
//
// v1 scope (see migrations/0012_projects.sql): an engineer creates a Project — optionally
// linked to one of their bookings — and drags files onto it, which upload straight to R2.
// The artist sees the same files under their booking on /status. No OS-level folder sync,
// no share-link system beyond the booking/customer link that already exists.

dashboardRoutes.get('/dashboard/projects', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const projects = await getProjectsForEngineer(c.env.DB, profile.id)
  const bookings = await getBookingsByEngineerProfile(c.env.DB, profile.id)
  const tierConfig = await getTierConfig(c.env.DB, (profile.subscription_tier as any) || 'free')

  return c.render(
    <DashboardProjectsPage projects={projects} bookings={bookings} profile={profile} tierConfig={tierConfig} />,
    { title: 'Your Projects' }
  )
})

dashboardRoutes.post('/dashboard/projects', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const body = await c.req.parseBody()
  const name = ((body['name'] as string) || '').trim()
  const notes = ((body['notes'] as string) || '').trim()
  const bookingIdRaw = (body['booking_id'] as string) || ''
  const bookingId = bookingIdRaw ? parseInt(bookingIdRaw, 10) : null

  if (!name) {
    return c.redirect('/dashboard/projects')
  }

  // If a booking was picked, make sure it actually belongs to this engineer before
  // trusting the customer_id link (defense against a tampered form field).
  let customerId: number | null = null
  if (bookingId && !Number.isNaN(bookingId)) {
    const booking = await getBookingById(c.env.DB, bookingId)
    if (booking && booking.engineer_profile_id === profile.id) {
      const customerRow = await c.env.DB.prepare('SELECT id FROM customers WHERE email = ?')
        .bind(booking.customer_email)
        .first<{ id: number }>()
      customerId = customerRow?.id ?? null
    }
  }

  const projectId = await createProject(c.env.DB, {
    engineerProfileId: profile.id,
    bookingId: bookingId && !Number.isNaN(bookingId) ? bookingId : null,
    customerId,
    name,
    notes
  })

  return c.redirect(`/dashboard/projects/${projectId}`)
})

dashboardRoutes.get('/dashboard/projects/:id', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const projectId = parseInt(c.req.param('id'), 10)
  const project = await getProjectById(c.env.DB, projectId)
  if (!project || project.engineer_profile_id !== profile.id) return c.notFound()

  const projects = await getProjectsForEngineer(c.env.DB, profile.id)
  const bookings = await getBookingsByEngineerProfile(c.env.DB, profile.id)
  const files = await getProjectFiles(c.env.DB, projectId)
  const tierConfig = await getTierConfig(c.env.DB, (profile.subscription_tier as any) || 'free')

  return c.render(
    <DashboardProjectsPage
      projects={projects}
      bookings={bookings}
      profile={profile}
      tierConfig={tierConfig}
      activeProject={project}
      files={files}
    />,
    { title: project.name }
  )
})

dashboardRoutes.post('/dashboard/projects/:id/upload', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const projectId = parseInt(c.req.param('id'), 10)
  const project = await getProjectById(c.env.DB, projectId)
  if (!project || project.engineer_profile_id !== profile.id) return c.notFound()

  const tierConfig = await getTierConfig(c.env.DB, (profile.subscription_tier as any) || 'free')
  const limitBytes = tierConfig.storageLimitGb * 1024 * 1024 * 1024

  const formData = await c.req.formData()
  const files = formData.getAll('files') as File[]
  const relativePaths = formData.getAll('relative_paths') as string[]

  let error: string | undefined
  let usedBytes = profile.storage_used_bytes
  let uploadedCount = 0

  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    if (!file || file.size <= 0) continue

    const check = validateProjectFileUpload(file)
    if (!check.valid) {
      error = check.error
      break
    }
    if (usedBytes + file.size > limitBytes) {
      error = `Storage limit reached (${tierConfig.storageLimitGb}GB on the ${tierConfig.label} plan). Upgrade your plan or free up space to keep uploading.`
      break
    }

    const relativePath = relativePaths[i] && relativePaths[i] !== file.name ? relativePaths[i] : null
    const uuid = crypto.randomUUID()
    const key = `projects/${projectId}/${uuid}-${file.name}`

    await c.env.R2.put(key, await file.arrayBuffer(), {
      httpMetadata: { contentType: file.type || 'application/octet-stream' }
    })
    await addProjectFile(c.env.DB, {
      projectId,
      r2Key: key,
      fileName: file.name,
      relativePath,
      contentType: file.type || null,
      sizeBytes: file.size,
      uploadedByUserId: user.id
    })
    await addToEngineerStorageUsed(c.env.DB, profile.id, file.size)
    usedBytes += file.size
    uploadedCount++
  }

  if (error && uploadedCount === 0) {
    const projects = await getProjectsForEngineer(c.env.DB, profile.id)
    const bookings = await getBookingsByEngineerProfile(c.env.DB, profile.id)
    const projectFiles = await getProjectFiles(c.env.DB, projectId)
    return c.render(
      <DashboardProjectsPage
        projects={projects}
        bookings={bookings}
        profile={profile}
        tierConfig={tierConfig}
        activeProject={project}
        files={projectFiles}
        error={error}
      />,
      { title: project.name }
    )
  }

  return c.redirect(`/dashboard/projects/${projectId}${error ? '?error=' + encodeURIComponent(error) : ''}`)
})

dashboardRoutes.get('/dashboard/projects/:id/files/:fileId', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const projectId = parseInt(c.req.param('id'), 10)
  const project = await getProjectById(c.env.DB, projectId)
  if (!project || project.engineer_profile_id !== profile.id) return c.notFound()

  const fileId = parseInt(c.req.param('fileId'), 10)
  const file = await getProjectFileById(c.env.DB, fileId)
  if (!file || file.project_id !== projectId) return c.notFound()

  const object = await c.env.R2.get(file.r2_key)
  if (!object) return c.notFound()

  return new Response(object.body, {
    headers: {
      'Content-Type': file.content_type || 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${file.file_name.replace(/"/g, '')}"`
    }
  })
})

dashboardRoutes.post('/dashboard/projects/:id/files/:fileId/delete', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const projectId = parseInt(c.req.param('id'), 10)
  const project = await getProjectById(c.env.DB, projectId)
  if (!project || project.engineer_profile_id !== profile.id) return c.notFound()

  const fileId = parseInt(c.req.param('fileId'), 10)
  const file = await getProjectFileById(c.env.DB, fileId)
  if (file && file.project_id === projectId) {
    await c.env.R2.delete(file.r2_key)
    await deleteProjectFile(c.env.DB, fileId)
    await addToEngineerStorageUsed(c.env.DB, profile.id, -file.size_bytes)
  }

  return c.redirect(`/dashboard/projects/${projectId}`)
})

dashboardRoutes.post('/dashboard/projects/:id/delete', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const projectId = parseInt(c.req.param('id'), 10)
  const project = await getProjectById(c.env.DB, projectId)
  if (!project || project.engineer_profile_id !== profile.id) return c.notFound()

  // Reclaim storage: delete every file's R2 object + tally the freed bytes before
  // wiping the D1 rows (deleteProject cascades project_files itself).
  const files = await getProjectFiles(c.env.DB, projectId)
  let freedBytes = 0
  for (const f of files) {
    await c.env.R2.delete(f.r2_key)
    freedBytes += f.size_bytes
  }
  if (freedBytes > 0) {
    await addToEngineerStorageUsed(c.env.DB, profile.id, -freedBytes)
  }

  await deleteProject(c.env.DB, projectId, profile.id)
  return c.redirect('/dashboard/projects')
})

// ---------- Packages (prepaid hours bundles) ----------
// See migrations/0016_packages.sql for the full design rationale.

dashboardRoutes.get('/dashboard/packages', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const offers = await getPackageOffersForEngineer(c.env.DB, profile.id)
  const purchases = await getPackagePurchasesForEngineer(c.env.DB, profile.id)

  return c.render(<DashboardPackagesPage offers={offers} purchases={purchases} />, { title: 'Your Packages' })
})

dashboardRoutes.post('/dashboard/packages', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const body = await c.req.parseBody()
  const title = ((body['title'] as string) || '').trim()
  const totalHours = parseFloat((body['total_hours'] as string) || '')
  const priceDollars = parseFloat((body['price_dollars'] as string) || '')

  if (!Number.isFinite(totalHours) || totalHours <= 0 || !Number.isFinite(priceDollars) || priceDollars <= 0) {
    return c.redirect('/dashboard/packages')
  }

  await createPackageOffer(c.env.DB, {
    engineerProfileId: profile.id,
    title,
    totalHours,
    priceCents: Math.round(priceDollars * 100)
  })

  return c.redirect('/dashboard/packages')
})

dashboardRoutes.post('/dashboard/packages/:id/toggle', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const offerId = parseInt(c.req.param('id'), 10)
  const body = await c.req.parseBody()
  const active = body['active'] === '1'
  await setPackageOfferActive(c.env.DB, offerId, profile.id, active)

  return c.redirect('/dashboard/packages')
})

dashboardRoutes.post('/dashboard/packages/:id/delete', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const offerId = parseInt(c.req.param('id'), 10)
  await deletePackageOffer(c.env.DB, offerId, profile.id)

  return c.redirect('/dashboard/packages')
})

// ---------- Engineer's own booking queue ----------

dashboardRoutes.get('/dashboard/bookings', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const bookings = await getBookingsByEngineerProfile(c.env.DB, profile.id)
  const unreadCounts = await getUnreadCountsForEngineer(c.env.DB, profile.id)
  return c.render(<DashboardBookingsPage bookings={bookings} unreadCounts={unreadCounts} />, { title: 'Your Bookings' })
})

dashboardRoutes.post('/dashboard/bookings/:id/status', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const bookingId = parseInt(c.req.param('id'), 10)
  const booking = await getBookingById(c.env.DB, bookingId)
  if (!booking || booking.engineer_profile_id !== profile.id) {
    return c.text('Unauthorized', 403)
  }

  const body = await c.req.parseBody()
  const status = body['status'] as string
  // Guarded transition (see BOOKING_TRANSITIONS in lib/db.ts): a stale form or double
  // click can't complete twice or move a booking backwards.
  if (await transitionBookingStatus(c.env.DB, bookingId, status)) {
    await logAuditEvent(c.env.DB, { actorType: 'user', actorId: user.id, action: 'booking.status_change', targetType: 'booking', targetId: bookingId, metadata: { status } })
    if (status === 'completed') {
      await onBookingCompleted(c.env.DB, bookingId)
    }
  }
  return c.redirect('/dashboard/bookings')
})

// ---------- Messaging (engineer side) ----------
// Gated to confirmed/completed bookings, same as the customer /status/messages route —
// no messaging on a booking that hasn't been paid/approved yet.

dashboardRoutes.get('/dashboard/bookings/:id/messages', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const bookingId = parseInt(c.req.param('id'), 10)
  const booking = await getBookingById(c.env.DB, bookingId)
  if (!booking || booking.engineer_profile_id !== profile.id) return c.notFound()
  if (booking.status !== 'confirmed' && booking.status !== 'completed') {
    return c.redirect('/dashboard/bookings')
  }

  await markMessagesReadByEngineer(c.env.DB, bookingId)
  const messages = await getMessagesForBooking(c.env.DB, bookingId)
  return c.render(
    <MessagesThreadPage
      booking={booking}
      messages={messages}
      viewer="engineer"
      backHref="/dashboard/bookings"
      postAction={`/dashboard/bookings/${bookingId}/messages`}
    />,
    { title: 'Messages' }
  )
})

dashboardRoutes.post('/dashboard/bookings/:id/messages', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const bookingId = parseInt(c.req.param('id'), 10)
  const booking = await getBookingById(c.env.DB, bookingId)
  if (!booking || booking.engineer_profile_id !== profile.id) return c.notFound()
  if (booking.status !== 'confirmed' && booking.status !== 'completed') {
    return c.redirect('/dashboard/bookings')
  }

  const body = await c.req.parseBody()
  const text = ((body['body'] as string) || '').trim().slice(0, 4000)
  if (text) {
    await sendMessage(c.env.DB, { bookingId, senderType: 'engineer', senderName: profile.display_name, body: text })
  }
  return c.redirect(`/dashboard/bookings/${bookingId}/messages`)
})

// ---------- Availability calendar ----------

dashboardRoutes.get('/dashboard/availability', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const weekly = await getWeeklyAvailability(c.env.DB, profile.id)
  const overrideDate = c.req.query('override_date') || ''
  const overrideHours = new Set<number>()
  if (overrideDate) {
    const overrides = await getOverridesForDate(c.env.DB, profile.id, overrideDate)
    // Seed the checkbox grid with the effective open hours for that date: start
    // from the weekly template for that day-of-week, then apply overrides.
    const dow = new Date(`${overrideDate}T00:00:00`).getDay()
    for (const h of weekly[dow] || []) overrideHours.add(h)
    for (const o of overrides) {
      if (o.isAvailable) overrideHours.add(o.hour)
      else overrideHours.delete(o.hour)
    }
  }
  const today = new Date().toISOString().split('T')[0]
  const upcoming = await getUpcomingOverrides(c.env.DB, profile.id, today)
  const upcomingDates = Array.from(new Set(upcoming.map((o) => o.date))).sort()

  return c.render(
    <DashboardAvailabilityPage
      weekly={weekly}
      overrideDate={overrideDate}
      overrideHours={overrideHours}
      upcomingOverrideDates={upcomingDates}
    />,
    { title: 'Your Availability' }
  )
})

dashboardRoutes.post('/dashboard/availability', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const body = await c.req.parseBody({ all: true })
  const raw = body['slot']
  const values = Array.isArray(raw) ? raw : raw ? [raw] : []
  const slots = (values as string[])
    .map((v) => {
      const [dayStr, hourStr] = v.split('-')
      return { dayOfWeek: parseInt(dayStr, 10), hour: parseInt(hourStr, 10) }
    })
    .filter((s) => !Number.isNaN(s.dayOfWeek) && !Number.isNaN(s.hour))

  await setWeeklyAvailability(c.env.DB, profile.id, slots)

  const weekly = await getWeeklyAvailability(c.env.DB, profile.id)
  const today = new Date().toISOString().split('T')[0]
  const upcoming = await getUpcomingOverrides(c.env.DB, profile.id, today)
  const upcomingDates = Array.from(new Set(upcoming.map((o) => o.date))).sort()

  return c.render(
    <DashboardAvailabilityPage
      weekly={weekly}
      overrideDate=""
      overrideHours={new Set()}
      upcomingOverrideDates={upcomingDates}
      success="Weekly availability saved."
    />,
    { title: 'Your Availability' }
  )
})

dashboardRoutes.post('/dashboard/availability/override', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const body = await c.req.parseBody({ all: true })
  const overrideDate = (body['override_date'] as string) || ''
  const raw = body['ohour']
  const values = Array.isArray(raw) ? raw : raw ? [raw] : []
  const openHours = new Set((values as string[]).map((v) => parseInt(v, 10)).filter((n) => !Number.isNaN(n)))

  if (overrideDate) {
    const weekly = await getWeeklyAvailability(c.env.DB, profile.id)
    const dow = new Date(`${overrideDate}T00:00:00`).getDay()
    const templateOpen = new Set(weekly[dow] || [])

    // Only store rows where the override actually DIFFERS from the weekly
    // template (is_available=1 for hours opened beyond the template, =0 for
    // hours in the template that got closed for this date).
    const overrides: Array<{ hour: number; isAvailable: boolean }> = []
    for (const h of Array.from({ length: 24 }, (_, i) => i)) {
      const inTemplate = templateOpen.has(h)
      const inSelection = openHours.has(h)
      if (inSelection && !inTemplate) overrides.push({ hour: h, isAvailable: true })
      if (!inSelection && inTemplate) overrides.push({ hour: h, isAvailable: false })
    }
    await setOverridesForDate(c.env.DB, profile.id, overrideDate, overrides)
  }

  const weekly = await getWeeklyAvailability(c.env.DB, profile.id)
  const today = new Date().toISOString().split('T')[0]
  const upcoming = await getUpcomingOverrides(c.env.DB, profile.id, today)
  const upcomingDates = Array.from(new Set(upcoming.map((o) => o.date))).sort()

  return c.render(
    <DashboardAvailabilityPage
      weekly={weekly}
      overrideDate={overrideDate}
      overrideHours={openHours}
      upcomingOverrideDates={upcomingDates}
      success={`Overrides saved for ${overrideDate}.`}
    />,
    { title: 'Your Availability' }
  )
})

dashboardRoutes.post('/dashboard/availability/override/delete', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const body = await c.req.parseBody()
  const overrideDate = (body['override_date'] as string) || ''
  if (overrideDate) {
    await deleteOverrideDate(c.env.DB, profile.id, overrideDate)
  }
  return c.redirect('/dashboard/availability')
})

dashboardRoutes.get('/dashboard/bookings/:id/proof', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  const bookingId = parseInt(c.req.param('id'), 10)
  const booking = await getBookingById(c.env.DB, bookingId)
  if (!booking || booking.engineer_profile_id !== profile.id || !booking.payment_proof_url) {
    return c.notFound()
  }

  const object = await c.env.R2.get(booking.payment_proof_url)
  if (!object) return c.notFound()

  return new Response(object.body, {
    headers: { 'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream' }
  })
})

// ---------- Stripe Connect onboarding (Phase 3 M5) ----------

dashboardRoutes.get('/dashboard/payments', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  // If they already have a connected account but our local flags haven't been
  // refreshed (e.g. they just returned from Stripe's hosted onboarding), re-check
  // live status against Stripe before rendering so the page never shows stale info.
  if (profile.stripe_account_id && !profile.stripe_charges_enabled && c.env.STRIPE_SECRET_KEY) {
    try {
      const stripe = getStripeClient(c.env.STRIPE_SECRET_KEY)
      const status = await getAccountStatus(stripe, profile.stripe_account_id)
      await updateEngineerStripeStatus(c.env.DB, profile.id, status)
      profile.stripe_charges_enabled = status.chargesEnabled ? 1 : 0
      profile.stripe_onboarding_complete = status.detailsSubmitted ? 1 : 0
    } catch (err) {
      console.error('Failed to refresh Stripe account status', err)
    }
  }

  return c.render(<DashboardPaymentsPage profile={profile} />, { title: 'Payments' })
})

dashboardRoutes.post('/dashboard/payments/connect', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  if (!c.env.STRIPE_SECRET_KEY) {
    return c.render(
      <DashboardPaymentsPage profile={profile} error="Stripe is not configured on this deployment yet." />,
      { title: 'Payments' }
    )
  }

  const stripe = getStripeClient(c.env.STRIPE_SECRET_KEY)
  const origin = new URL(c.req.url).origin

  try {
    let accountId = profile.stripe_account_id
    if (!accountId) {
      accountId = await createConnectAccount(stripe, { email: user.email, name: profile.display_name })
      await setEngineerStripeAccountId(c.env.DB, profile.id, accountId)
    }

    const onboardingUrl = await createAccountOnboardingLink(
      stripe,
      accountId,
      `${origin}/dashboard/payments`, // return_url
      `${origin}/dashboard/payments/connect` // refresh_url — re-hit this route to get a fresh link
    )

    return c.redirect(onboardingUrl)
  } catch (err) {
    console.error('Stripe Connect onboarding error', err)
    return c.render(
      <DashboardPaymentsPage profile={profile} error="Could not start Stripe onboarding. Please try again." />,
      { title: 'Payments' }
    )
  }
})

// ---------- Subscription Tiers (Free / Pro / Elite) ----------
//
// Separate Stripe Customer/Checkout flow from Connect above: this bills the ENGINEER
// (on the platform's own Stripe account) for their Pro/Elite plan, rather than the
// engineer receiving money. See lib/subscriptions.ts for the full tier model.

dashboardRoutes.get('/dashboard/subscription', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  let profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')

  // Lazy safety net (same pattern as Stripe Connect status refresh above): if a
  // cancel-at-period-end webhook was ever missed, catch it here on page load rather
  // than leaving the engineer stuck on stale tier benefits forever.
  profile = await applyScheduledDowngradeIfDue(c.env.DB, profile)

  return c.render(<DashboardSubscriptionPage profile={profile} />, { title: 'Subscription' })
})

dashboardRoutes.post('/dashboard/subscription/checkout', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile) return c.redirect('/dashboard/profile')
  if (!c.env.STRIPE_SECRET_KEY) {
    return c.render(<DashboardSubscriptionPage profile={profile} error="Stripe is not configured on this deployment yet." />, {
      title: 'Subscription'
    })
  }

  const body = await c.req.parseBody()
  const tier = body['tier'] === 'elite' ? 'elite' : body['tier'] === 'pro' ? 'pro' : null
  const period = body['period'] === 'annual' ? 'annual' : 'monthly'
  if (!tier) return c.redirect('/pricing')

  const priceIds = await getSubscriptionPriceIds(c.env.DB)
  const priceId = priceIds[priceIdFieldFor(tier, period)]
  if (!priceId) {
    return c.render(
      <DashboardSubscriptionPage profile={profile} error="Subscription plans aren't set up on this deployment yet." />,
      { title: 'Subscription' }
    )
  }

  try {
    const stripe = getStripeClient(c.env.STRIPE_SECRET_KEY)
    const customerId = await getOrCreateSubscriptionCustomer(stripe, {
      existingCustomerId: profile.stripe_customer_id,
      email: user.email,
      name: profile.display_name
    })
    if (!profile.stripe_customer_id) {
      await setEngineerStripeCustomerId(c.env.DB, profile.id, customerId)
    }

    const origin = new URL(c.req.url).origin
    const checkout = await createSubscriptionCheckoutSession(stripe, {
      customerId,
      priceId,
      successUrl: `${origin}/dashboard/subscription?upgraded=1`,
      cancelUrl: `${origin}/pricing`,
      engineerProfileId: profile.id,
      tier,
      period
    })
    return c.redirect(checkout.url)
  } catch (err) {
    console.error('Subscription checkout error', err)
    return c.render(<DashboardSubscriptionPage profile={profile} error="Could not start checkout. Please try again." />, {
      title: 'Subscription'
    })
  }
})

dashboardRoutes.post('/dashboard/subscription/portal', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.raw)
  if (!user) return c.redirect('/login')
  const profile = await getEngineerProfileByUserId(c.env.DB, user.id)
  if (!profile || !profile.stripe_customer_id || !c.env.STRIPE_SECRET_KEY) return c.redirect('/dashboard/subscription')

  try {
    const stripe = getStripeClient(c.env.STRIPE_SECRET_KEY)
    const origin = new URL(c.req.url).origin
    const portal = await createBillingPortalSession(stripe, {
      customerId: profile.stripe_customer_id,
      returnUrl: `${origin}/dashboard/subscription`
    })
    return c.redirect(portal.url)
  } catch (err) {
    console.error('Billing portal session error', err)
    return c.redirect('/dashboard/subscription')
  }
})
