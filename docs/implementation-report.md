# Implementation status

The system runs on Express, TypeScript, Prisma and SQL Server Express. The public pages, portal, browser tab icon and quote template use the supplied Sterling Facility Solutions brand. SQL migrations are versioned and the local seed is synthetic.

## Testimonial portraits, multimedia banner and demo administrator

| Area | Files and behavior |
| --- | --- |
| Testimonials | `public/app.js`, `public/website.css`, `public/portal-cms.js`, `src/routes/cms.ts` and `src/routes/public.ts` add labeled portraits, customer names, businesses, titles, feedback and optional ratings. Admins can preview the card, select or upload a portrait, edit publication and set display order. Existing genuine testimonial records keep their identities. |
| Banner and media | `public/website.js`, `public/website.css`, `public/portal-cms.js`, `src/domain/cms-content.ts`, `src/domain/website-media.ts`, `src/routes/cms-media.ts` and `src/services/cms-service.ts` add motion settings, private previews, responsive posters and captions, media validation and byte ranges. Only the active clip is loaded. Still images are optimized automatically. Video uploads use bounded, precompressed MP4 or WebM. |
| Demo administrator | `prisma/seed-demo-admin.ts`, `src/services/demo-admin.ts`, `src/routes/auth.ts`, `public/portal.js` and `public/portal.html` add opt-in provisioning and sign-in. The command checks independently marked targets, verifies ownership through server-controlled Auth metadata, and assigns the existing SQL Server roles. Cleanup revokes local access before removing the seed-owned provider identity and preserves audit history. |
| Migrations, setup and tests | `prisma/schema.prisma`, SQL migration `20261206001000_multimedia_feedback_demo`, Supabase migration `202612060001_website_media_and_demo_target.sql`, `prisma/seed.ts`, `.env.example`, `README.md` and `docs/api.md` cover the schema and setup. New cases in `tests/website-update.integration.test.ts`, `tests/website-rules.test.ts` and `tests/demo-admin.integration.test.ts` cover media, playback and access. |

Run the SQL Server migration and the website seed in development. Apply the Supabase migration to the independently verified development project before uploading video or enabling demo sign-in.

~~~powershell
npm run db:migrate
npm run db:seed:website
npm run build
npm run lint
npm run typecheck
npm test -- --testTimeout=60000 --hookTimeout=40000
npx prisma migrate status
~~~

All 11 SQL Server migrations were applied locally. The website seed ran twice and supplied three illustrated sample customer profiles. Edge rendered the homepage at 390, 820 and 1280 pixels with the SQL-backed sample cards and a local mixed-media banner fixture. The browser check verified responsive image and poster selection, carousel buttons, keyboard navigation, muted video playback, captions and reduced-motion poster fallback. Automated tests also cover mixed-media timing, blocked playback and poster recovery. SQL-backed HTTP tests use short H.264 and VP9 files and a private Storage test double.

Build, lint and type checking passed. The focused suite passed all 9 tests. The full suite passed all 40 tests across 10 files using the local SQL Server and the standard Prisma engine, including the existing booking, SMS and role checks. An earlier run with Prisma's Windows binary engine encountered intermittent SQL timeouts.

The demo CLI was exercised with the disabled flag and with missing target settings. SQL-backed tests simulate the Auth provider and exercise repeated provisioning, normal server-side Admin role checks, unrelated account protection, cleanup and revoked-token denial. Live provisioning, the normal password sign-in through a real Supabase project and live Storage remain open until isolated Supabase credentials and both target markers are configured. The exact setup, seed and cleanup commands are in [the README](../README.md#isolated-demo-administrator). [Supabase Auth Admin create user](https://supabase.com/docs/reference/javascript/auth-admin-createuser)

### Generated sample assets

The built-in ImageGen tool generated three fictional portraits for the labeled sample cards. It used a square, centered, chest-up editorial portrait on a muted blue-gray studio backdrop with soft window light, a relaxed expression and no text, logos or watermark. Optimized 320-pixel WebP files are bundled below.

| Asset | Subject prompt |
| --- | --- |
| [amaya.webp](../assets/sample-portraits/amaya.webp) | A fictional Black Afro-Caribbean woman in her late 30s, a small-business operations coordinator, with short natural curls and a navy blazer over a light blue shirt. |
| [darius.webp](../assets/sample-portraits/darius.webp) | A fictional Black man in his early 40s, a property operations manager, with short natural hair and a charcoal-blue business-casual jacket over an open-collar shirt. |
| [leila.webp](../assets/sample-portraits/leila.webp) | A fictional South Asian woman in her early 40s, an office manager, with dark shoulder-length straight hair, a slate blazer and a cream top. |

### Published starter banners

The targeted local seed publishes two image slides and one silent, eight-second video on sites without any homepage slide records. The three entries appear in **Homepage Banners**. Local files are in [assets/homepage-banners](../assets/homepage-banners). The public route applies the same publication checks to these files and to uploaded media.

The banner artwork uses free stock images and video. [Office photograph by Paul Seling](https://www.pexels.com/photo/interior-design-of-meeting-room-in-office-20390771/) · [Living room photograph by Curtis Adams](https://www.pexels.com/photo/modern-living-room-with-stylish-decor-and-natural-light-37760315/) · [Table cleaning clip by Towfiqu barbhuiya](https://www.pexels.com/video/person-wiping-a-table-8638173/) · [Pexels license](https://www.pexels.com/license/)

### Service page photo credits

- Commercial and office cleaning. [Meeting room by Paul Seling](https://www.pexels.com/photo/interior-design-of-meeting-room-in-office-20390771/) · [Glass cleaning by Antonius Ferret](https://www.pexels.com/photo/woman-wearing-brown-apron-cleaning-window-glass-6223025/)
- Residential deep cleaning. [Living room by Curtis Adams](https://www.pexels.com/photo/modern-living-room-with-stylish-decor-and-natural-light-37760315/) · [Cabinet cleaning by Liliana Drew](https://www.pexels.com/photo/a-woman-wiping-the-surface-of-a-cabinet-9462233/)
- Move-in and move-out cleaning. [Empty apartment by Gustavo Galeano Maz](https://www.pexels.com/photo/empty-room-with-wooden-flooring-9826456/) · [Moving boxes by Ketut Subiyanto](https://www.pexels.com/photo/empty-apartment-with-packed-carton-boxes-before-moving-4246119/)
- Specialized add-ons. [Window cleaning by Tima Miroshnichenko](https://www.pexels.com/photo/a-grayscale-photo-of-a-man-cleaning-the-glass-window-6197120/) · [Oven cleaning by Liliana Drew](https://www.pexels.com/photo/a-person-cleaning-an-oven-9462298/)

## Website CMS and online booking update

The homepage and service pages now lead to the guest calendar at `/book`. The public Service Availability and Instant Estimate sections were removed. The SQL Server quote records, quote-compatible APIs, portal estimate PDFs and legacy service routes were retained.

| Area | Implementation files |
| --- | --- |
| Public branding and content | `public/index.html`, `public/brand.css`, `public/website.css`, `public/website.js`, `public/app.js` and `public/services/*.html` use the supplied logo, responsive homepage banners and clearly labeled sample feedback. |
| CMS and publishing | `public/portal-cms.js`, `src/routes/cms.ts`, `src/routes/cms-media.ts`, `src/domain/cms-content.ts` and `src/services/cms-service.ts` cover drafts, structured blocks, templates, postings, validation, publication, redirects, revisions, and referenced-image access. New pages publish under `/pages` and posts under `/posts`. |
| Booking and dispatch | `public/book.html`, `public/booking.js`, `public/portal-bookings.js`, `src/routes/online-bookings.ts`, `src/services/online-schedule.ts` and the dispatch, cleaner and portal modules connect the guest flow to staffing capacity and administrator actions. |
| Notification delivery | `src/services/booking-notice.ts`, `src/services/outbox-service.ts`, `src/routes/admin.ts` and `public/portal-operations.js` use the existing durable queue. The administrator can check a provider status or queue a bounded retry. |
| Database, setup and tests | `prisma/schema.prisma`, migration `20261205000900_website_cms_online_booking`, `prisma/seed.ts`, `.env.example`, `README.md`, `docs/api.md` and the website unit and integration suites. |

For an existing local database, apply the additive migration, then run the targeted seed and start the application.

~~~powershell
npm run db:migrate
npm run db:seed:website
npm run dev
~~~

The seed preserves edits to the three sample testimonials. It establishes a synthetic test ZIP and example time windows on a local installation that has no booking policy. Production booking hours, approved ZIPs and staffing remain business configuration. The default holds an eligible appointment as **Pending Confirmation**. Existing service pages retain their addresses. New editorial pages and posts have SEO titles, descriptions, canonical links and sitemap entries.

The supplied logo file and the served asset have the same SHA-256 digest. Edge showed the booking form at narrow and desktop widths. At desktop width, keyboard navigation selected an available day and exposed a time in the business timezone. The homepage displayed all three sample labels and links to `/book`. SQL Server integration tests cover CMS publication and private-media access with a storage double, as well as concurrent booking, idempotency, rescheduling, cancellation and the Twilio request with a provider double.

The previous preview passed 30 tests before the website update. The full website run passed all 37 tests across 9 files using the confirmed local SQL Server Express IPv4 listener. The migration status reported all 10 migrations applied, and the targeted seed ran twice. The longer test timeouts allow for the full SQL-backed workflow on this machine.

The final navigation change compiled with the existing generated Prisma client after Windows blocked a repeat engine-file replacement. Editorial and banner tests passed on the final revision. A focused booking rerun passed after an earlier attempt hit an intermittent SQL timeout reopening a blackout date.

~~~powershell
npm run lint
npm run build
npm run typecheck
npx prisma migrate status
npm test -- --testTimeout=45000 --hookTimeout=40000
~~~

Live Supabase Auth and Storage, actual staff windows and approved ZIPs, a configured Twilio sender and recipients, and a controlled delivery check are required for staging acceptance. The publication API test verifies that an active slide returns its mobile image reference. The browser-script test exercises rotation, controls and reduced motion. Visual checks on a published banner require approved images in the configured development bucket. SmarterASP.NET staging, backup restore and release approval remain open. [Twilio Message resource](https://www.twilio.com/docs/messaging/api/message-resource)

## Platform phases

| Phase | Implemented locally | Acceptance still open |
| --- | --- | --- |
| 1. Public website and identity | Service pages, contact intake, searchable FAQs, labeled feedback cards, CMS-managed content and banners, approved before-and-after publication, SEO files and signed-JWT identity sync | Supply actual coverage, contact details and hours, approved media and an authorized Google listing. Verify magic-link sign-in, uploads and image publication on a development Supabase project. |
| 2. Quotes and booking | Historical quote access and PDFs, internal pricing, a guest calendar with a capacity-checked reservation, admin confirmation, rescheduling, cancellation, and durable delivery queues | Confirm production service durations, service areas, hours and capacity. Validate private storage and email/SMS with sandbox recipients. |
| 3. Portal and operations | Client history and schedule requests, filtered dispatch list and week agenda, conflict-checked assignments and reassignments, restricted property notes, job history, CRM ownership and follow-up queue, invoice issuance and line items, manual payments and reversals, PDF statements, agreement template versions and recurring schedules | Verify live private broadcasts and signing with configured providers. Continue improving navigation from dashboard totals to individual records. |
| 4. Cleaner and staffing | Application review, onboarding approval and availability controls, versioned staff agreements and signing, direct private document upload and review, roster, checklist, consented location sharing and photo review | Supply approved SOPs, video and agreement text. Verify the onboarding-to-job workflow with configured storage and confirm the handling of sensitive HR files. |
| Deployment | Local Express and Windows SQL Server setup, Docker option, Supabase policy migration, IIS templates and cutover runbook | Confirm the account-specific SmarterASP.NET plan, test a staging restore and reconcile balances. Production cutover requires explicit approval. |

## Verification scope

The homepage and health endpoint responded over localhost. The generated quote, invoice and statement were rendered and visually inspected in earlier work. The current website update was checked in Edge as described above.

The suite includes SQL-backed booking concurrency, service-area lookup, authorized quote PDF access, JWT identity and role checks, manual ledger reconciliation, recurring-job deduplication, dispatch assignment conflicts and reassignment access, lead follow-up and communication history, and staff document ownership and review. It also checks pricing, job state transitions, geofencing, retry outcomes and public logo assets. The external provider paths require separate development credentials.

The dependency lock contains known Prisma CLI/config advisories. Review these before releasing. The current Prisma connector is retained for the verified Windows integrated-auth development connection.
