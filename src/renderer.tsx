import { jsxRenderer } from 'hono/jsx-renderer'
import { getSessionUser } from './lib/session'

export function escapeJsonForScript(json: string): string {
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export const renderer = jsxRenderer(async ({ children, title, description, jsonLd }, c) => {
  const sessionUser = await getSessionUser(c.env.DB, c.req.raw)
  const pageTitle = title ? `${title} · Studio2U` : 'Studio2U — We Bring The Studio To You'
  const pageDescription =
    description ||
    'Studio2U is mobile recording. Book a professional recording engineer to come record your session tonight — no studio required.'
  const canonicalUrl = new URL(c.req.url).origin + new URL(c.req.url).pathname
  return (
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{pageTitle}</title>
        <meta name="description" content={pageDescription} />
        <link rel="canonical" href={canonicalUrl} />

        {/* Open Graph / Twitter Card — SEO + social share previews */}
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Studio2U" />
        <meta property="og:title" content={pageTitle} />
        <meta property="og:description" content={pageDescription} />
        <meta property="og:url" content={canonicalUrl} />
        <meta property="og:image" content={`${new URL(c.req.url).origin}/static/brand/header-badge.png`} />
        <meta name="twitter:card" content="summary" />
        <meta name="twitter:title" content={pageTitle} />
        <meta name="twitter:description" content={pageDescription} />
        <meta name="twitter:image" content={`${new URL(c.req.url).origin}/static/brand/header-badge.png`} />

        {/* Escape <, >, & and line separators so user-controlled strings inside the
            JSON-LD (an engineer's display_name/bio) can never close the <script>
            element and inject markup. JSON.parse still decodes these escapes. */}
        {jsonLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: escapeJsonForScript(jsonLd) }}></script>}

        <link rel="icon" type="image/png" sizes="16x16" href="/static/brand/favicon-16.png" />
        <link rel="icon" type="image/png" sizes="32x32" href="/static/brand/favicon-32.png" />
        <link rel="icon" type="image/png" sizes="48x48" href="/static/brand/favicon-48.png" />
        <link rel="apple-touch-icon" sizes="180x180" href="/static/brand/favicon-180.png" />

        <script src="https://cdn.tailwindcss.com"></script>
        <script
          dangerouslySetInnerHTML={{
            __html: `
            tailwind.config = {
              theme: {
                extend: {
                  colors: {
                    ink: '#12100E',
                    surface: '#1C1713',
                    surface2: '#241E18',
                    gold: {
                      DEFAULT: '#D9A448',
                      light: '#EBC780',
                      dark: '#B7833A'
                    },
                    wine: {
                      DEFAULT: '#6E2A3A',
                      light: '#8C3B4D',
                      dark: '#4E1D29'
                    },
                    teal: {
                      DEFAULT: '#3ED8CC',
                      light: '#6EE5DB',
                      dark: '#1E9E93'
                    },
                    cream: '#F3ECE0',
                    muted: '#A89A8C'
                  },
                  fontFamily: {
                    display: ['"Playfair Display"', 'serif'],
                    sans: ['"Inter"', 'sans-serif']
                  }
                }
              }
            }
          `
          }}
        ></script>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700;800&family=Inter:wght@400;500;600;700;800&display=swap"
          rel="stylesheet"
        />
        <link href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css" rel="stylesheet" />
        <link href="/static/styles.css" rel="stylesheet" />
      </head>
      <body class="bg-ink text-cream font-sans antialiased">
        <header id="site-header" class="fixed top-0 left-0 right-0 z-50 border-b border-gold/10 bg-ink/80 backdrop-blur-md">
          <nav class="max-w-6xl mx-auto flex items-center justify-between gap-2 px-4 sm:px-5 py-4">
            <a href="/" class="flex items-center gap-2 group shrink-0">
              <img src="/static/brand/header-badge.png" alt="Studio2U" class="w-9 h-9 object-contain" />
              <span class="font-display text-lg tracking-wide">Studio<span class="text-gold">2</span>U</span>
            </a>
            <div class="hidden md:flex items-center gap-8 text-sm font-medium text-muted">
              <a href="/label" class="lw-nav-btn relative inline-flex items-center gap-1.5 text-ink font-bold pl-4 pr-5 py-2 mr-2 rounded-full text-sm transition hover:scale-[1.04]" style="background:linear-gradient(135deg,#e8bf6b,#3ED8CC);box-shadow:0 0 18px rgba(62,216,204,.35)"><i class="fa-solid fa-crown text-xs"></i> Label World<span class="absolute -top-2.5 -right-3 bg-wine text-cream text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full ring-2 ring-ink">New</span></a>
              <a href="/engineers" class="hover:text-gold transition">Engineers</a>
              <a href="/#pricing" class="hover:text-gold transition">Pricing</a>
              <a href="/pricing" class="hover:text-gold transition">Engineer Plans</a>
              <a href="/#about" class="hover:text-gold transition">About</a>
              <a href="/#faq" class="hover:text-gold transition">FAQ</a>
              <a href="/status" class="hover:text-gold transition">My Bookings</a>
            </div>
            <div class="flex items-center gap-2 sm:gap-3">
              <a href="/label" aria-label="Label World" title="Label World" class="md:hidden inline-flex items-center justify-center w-10 h-10 shrink-0 text-ink rounded-full" style="background:linear-gradient(135deg,#e8bf6b,#3ED8CC);box-shadow:0 0 14px rgba(62,216,204,.35)"><i class="fa-solid fa-crown"></i></a>
              {sessionUser ? (
                <a href="/dashboard" class="inline-flex items-center gap-2 bg-gold hover:bg-gold-light text-ink font-semibold px-5 py-2.5 rounded-full text-sm transition shadow-lg shadow-gold/20">
                  <i class="fa-solid fa-gauge text-xs"></i> Dashboard
                </a>
              ) : (
                <>
                  <a href="/login" class="hidden sm:inline-flex items-center text-sm font-medium text-muted hover:text-gold transition px-3 py-2.5">
                    Log In
                  </a>
                  <a href="/signup" class="inline-flex items-center gap-2 whitespace-nowrap bg-gold hover:bg-gold-light text-ink font-semibold px-4 sm:px-5 py-2.5 rounded-full text-sm transition shadow-lg shadow-gold/20">
                    Sign Up <i class="fa-solid fa-arrow-right text-xs"></i>
                  </a>
                </>
              )}
              <button
                type="button"
                id="mobile-nav-toggle"
                aria-label="Open menu"
                aria-expanded="false"
                aria-controls="mobile-nav-menu"
                class="md:hidden inline-flex items-center justify-center w-10 h-10 rounded-full border border-gold/20 text-cream hover:border-gold/50 transition"
              >
                <i class="fa-solid fa-bars text-sm"></i>
              </button>
            </div>
          </nav>
          <div id="mobile-nav-menu" class="hidden md:hidden border-t border-gold/10 bg-ink/95 backdrop-blur-md">
            <div class="max-w-6xl mx-auto px-5 py-4 flex flex-col gap-1 text-sm font-medium text-muted">
              <a href="/label" class="py-2.5 font-bold text-teal-light flex items-center gap-2"><i class="fa-solid fa-crown"></i> Label World <span class="bg-wine text-cream text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full">New</span></a>
              <a href="/engineers" class="py-2.5 hover:text-gold transition">Engineers</a>
              <a href="/#pricing" class="py-2.5 hover:text-gold transition">Pricing</a>
              <a href="/pricing" class="py-2.5 hover:text-gold transition">Engineer Plans</a>
              <a href="/#about" class="py-2.5 hover:text-gold transition">About</a>
              <a href="/#faq" class="py-2.5 hover:text-gold transition">FAQ</a>
              <a href="/status" class="py-2.5 hover:text-gold transition">My Bookings</a>
              {!sessionUser && (
                <a href="/login" class="py-2.5 hover:text-gold transition border-t border-gold/10 mt-1 pt-3">Log In</a>
              )}
            </div>
          </div>
        </header>

        <main class="pt-20">{children}</main>

        <footer class="border-t border-gold/10 bg-surface mt-24">
          <div class="max-w-6xl mx-auto px-5 py-12 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-10">
            <div class="sm:col-span-2 md:col-span-1">
              <div class="flex items-center gap-2 mb-3">
                <img src="/static/brand/header-badge.png" alt="Studio2U" class="w-8 h-8 object-contain" />
                <span class="font-display text-base">Studio2U</span>
              </div>
              <p class="text-sm text-muted leading-relaxed">We bring the studio to you. Professional mobile recording, on your schedule.</p>
            </div>
            <div>
              <h4 class="font-semibold text-cream mb-3 text-sm uppercase tracking-wider">Explore</h4>
              <ul class="space-y-2 text-sm text-muted">
                <li><a href="/#services" class="hover:text-gold transition">Services</a></li>
                <li><a href="/#pricing" class="hover:text-gold transition">Pricing</a></li>
                <li><a href="/#about" class="hover:text-gold transition">About Studio2You</a></li>
                <li><a href="/#faq" class="hover:text-gold transition">FAQ</a></li>
              </ul>
            </div>
            <div>
              <h4 class="font-semibold text-cream mb-3 text-sm uppercase tracking-wider">Book</h4>
              <ul class="space-y-2 text-sm text-muted">
                <li><a href="/label" class="hover:text-gold transition">Label World: Run Your Label</a></li>
                <li><a href="/engineers" class="hover:text-gold transition">Find an Engineer</a></li>
                <li><a href="/status" class="hover:text-gold transition">Check Booking Status</a></li>
                <li><a href="/signup" class="hover:text-gold transition">Become an Engineer</a></li>
              </ul>
            </div>
            <div id="legal">
              <h4 class="font-semibold text-cream mb-3 text-sm uppercase tracking-wider">Legal</h4>
              <ul class="space-y-2 text-sm text-muted">
                <li><a href="/terms" class="hover:text-gold transition">Terms of Service</a></li>
                <li><a href="/privacy" class="hover:text-gold transition">Privacy Policy</a></li>
                <li><a href="/consent" class="hover:text-gold transition">Recording Consent Agreement</a></li>
                <li><a href="/security" class="hover:text-gold transition">Security & Acceptable Use Policy</a></li>
                <li><a href="/refund-policy" class="hover:text-gold transition">Refund/Cancellation Policy</a></li>
              </ul>
            </div>
            <div id="contact">
              <h4 class="font-semibold text-cream mb-3 text-sm uppercase tracking-wider">Contact</h4>
              <ul class="space-y-2 text-sm text-muted">
                <li><i class="fa-solid fa-envelope mr-2 text-gold"></i>booking@studio2u.com</li>
                <li><i class="fa-solid fa-location-dot mr-2 text-gold"></i>Mobile — we come to you</li>
              </ul>
            </div>
          </div>
          <div class="border-t border-gold/10 py-5 text-center text-xs text-muted">
            © 2026 Studio2U LLC · Wilmington, Delaware. All rights reserved. We bring the studio to you.
          </div>
        </footer>
        <script
          dangerouslySetInnerHTML={{
            __html: `
            (function() {
              var toggle = document.getElementById('mobile-nav-toggle');
              var menu = document.getElementById('mobile-nav-menu');
              if (toggle && menu) {
                var icon = toggle.querySelector('i');
                function closeMenu() {
                  menu.classList.add('hidden');
                  toggle.setAttribute('aria-expanded', 'false');
                  if (icon) { icon.className = 'fa-solid fa-bars text-sm'; }
                }
                function openMenu() {
                  menu.classList.remove('hidden');
                  toggle.setAttribute('aria-expanded', 'true');
                  if (icon) { icon.className = 'fa-solid fa-xmark text-sm'; }
                }
                toggle.addEventListener('click', function() {
                  if (menu.classList.contains('hidden')) { openMenu(); } else { closeMenu(); }
                });
                menu.querySelectorAll('a').forEach(function(a) {
                  a.addEventListener('click', closeMenu);
                });
              }
            })();
            (function() {
              try {
                var sid = sessionStorage.getItem('s2u_sid');
                if (!sid) {
                  sid = Math.random().toString(36).slice(2) + Date.now().toString(36);
                  sessionStorage.setItem('s2u_sid', sid);
                }
                fetch('/api/track', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ path: location.pathname, referrer: document.referrer || '', sessionId: sid }),
                  keepalive: true
                }).catch(function() {});
              } catch (e) {}
            })();
          `
          }}
        ></script>
      </body>
    </html>
  )
})
