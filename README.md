# Sterling Facility Solutions

This repository contains the public cleaning website and the Client, Cleaner and Admin portals. Express and Prisma use Microsoft SQL Server for operational records. Supabase supplies identity, private file storage and private Realtime broadcasts when configured.

## Local setup

Use Windows x64 with Node.js 22 or 24, npm, and SQL Server Express with TCP/IP enabled. The supplied Windows setup uses the current Windows login.

```powershell
npm ci
Copy-Item .env.example .env
npm run db:setup
npm run dev
```

Preserve an existing `.env` and review its settings instead of replacing it. `db:setup` creates the named database if missing, applies the migrations, and loads synthetic fixtures. Run it only against the intended development database. For a different server or database, pass the corresponding arguments to `scripts/create-local-database.ps1` and change `DATABASE_URL` to match.

If the named SQL Express instance works with `sqlcmd -S '.\SQLEXPRESS' -E` but Prisma cannot resolve it, query the instance's TCP listeners and verify the address and port with `sqlcmd`. Use the verified endpoint in `DATABASE_URL` for the current shell. An Express dynamic port can change when SQL Server restarts.

```powershell
sqlcmd -S '.\SQLEXPRESS' -E -Q "SELECT ip_address, port, state_desc FROM sys.dm_tcp_listener_states;"
# Replace the sample port with the confirmed local TCP listener.
$env:DATABASE_URL = 'sqlserver://127.0.0.1:1433;database=SterlingFacilitySolutions;schema=dbo;integratedSecurity=true;trustServerCertificate=true'
npm run dev
```

Open [the local website](http://localhost:3000/), [online booking](http://localhost:3000/book) or [the portal](http://localhost:3000/portal.html). The development seed supplies example rates, services, FAQs, clearly labeled sample feedback, and synthetic staffing and booking availability. Run `npm run db:seed:website` for an existing seeded local database after applying the website migration. It supplies three starter banners for a homepage with no slide records and preserves existing slides, sample edits, and booking policy. Restart a running `npm start` process after rebuilding to load the current routes.

In the Admin portal, use **Media Library** for JPEG, PNG, WebP, H.264 MP4, VP8/VP9/AV1 WebM and UTF-8 WebVTT. Use **Homepage Banners** to set display order, image time, transition time and the advance mode for each clip. Choose a poster for every video and add captions whenever the file has an audio track. **Customer Feedback** supports portraits, business names, job titles, an optional rating and a card preview.

Use **Web Pages** and **Posts and Templates** to preview and publish content under `/pages/{slug}` and `/posts/{slug}`. Replacing a slug preserves a redirect from prior addresses. The site checks SQL Server on each request for current publication state.

In **Bookings → Availability settings**, set business hours, capacity, advance notice and blackout dates. Online booking also requires active service catalog entries, a staffed window and an approved ZIP without a travel fee. The default policy records **Pending Confirmation** while holding capacity. The synthetic ZIP `00000` is for development. Enter real business hours and eligible ZIPs before staging customer bookings.

Docker is optional. Set `MSSQL_SA_PASSWORD` in the ignored local environment, run `docker compose up -d sqlserver`, and set `DATABASE_URL` to the container host and port with SQL credentials. Create the development database with a SQL client, then run `npm run db:migrate` and `npm run db:seed`. Local Docker and Express may use a database certificate trust override. Hosted environments should validate the database certificate.

## Integrations

- Run the versioned SQL in `supabase/migrations/` on a development Supabase project. Enable email authentication, configure asymmetric JWT signing keys, and allow the exact `/portal.html` redirect. For the default link flow, keep the sign-in email template’s `ConfirmationURL` variable. [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates)
- Apply the restrictive private-bucket and Realtime policies. Disable public channels in Supabase Realtime settings. SQL Server checks roles and assignments before granting short-lived subscription scope. Broadcasts carry a refresh signal and the portal reloads its authorized SQL Server records. [Supabase Realtime authorization](https://supabase.com/docs/guides/realtime/authorization)
- Media Library uploads are stored in SQL Server. Apply the SQL Server migrations before starting the updated app. Video files can be up to 100 MiB (104,857,600 bytes), or a lower value set by `WEBSITE_VIDEO_SIZE_LIMIT`, at up to 4K UHD and 60 seconds. The server re-encodes still images into WebP and a thumbnail. Use a compressed, fast-start MP4 for progressive loading. Admin previews require sign-in. Public delivery checks current SQL Server publication references.
- Existing Supabase Media Library uploads continue to load from the private bucket until copied. With the intended SQL Server and legacy Supabase settings configured, run `npm run db:media:move-to-sql` after applying the migrations. The copy verifies the file bytes before switching each media record. It preserves media IDs, draft and published links, and the source files in Supabase.
- Add the first administrator by mapping the administrator’s verified Supabase user subject to the SQL Server identity created at sign-in. Grant `Admin` in `role_assignments` through an authorized database operator and record the grant in `audit_logs`. Bootstrap the role only after independently verifying the identity. The synthetic role assignments do not grant access to real Supabase identities.
- Build and run `npm run outbox:once` from a separately supervised or scheduled Node process. It generates upcoming contract jobs and drains configured queues in bounded batches. `Accepted` means the downstream provider accepted a request. Delivery and receipt are separate events. Pending work remains in SQL Server when a provider is disabled.
- For administrator alerts, set `SMS_PROVIDER=twilio`, `SMS_ENABLED=true`, `ADMIN_SMS_RECIPIENTS` as a comma-separated list of E.164 numbers, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER_OR_MESSAGING_SERVICE_SID`, and `PUBLIC_APP_URL` in protected server settings. Restart the web app and worker after changing the environment. Existing customer SMS retains its per-request consent. The admin queue supports retry and checking provider status. An uncertain Twilio send requires checking the provider before retrying. Use a controlled staging number for a live check. [Twilio Message resource](https://www.twilio.com/docs/messaging/api/message-resource)
- Set `MAPS_LINKS_ENABLED=true` to enable directions links on the assigned cleaner’s roster. The browser opens Google Maps only from a click. Review this setting with the business before enabling it for customer addresses. [Google Maps URLs](https://developers.google.com/maps/documentation/urls/get-started)
- Live job location is a one-time share with explicit consent. Dispatch only sees recent points during active assigned work. The worker clears raw shared coordinates after 24 hours and retained clock-event coordinates after `CLOCK_COORDINATE_RETENTION_DAYS`. Clock events, validation outcomes and the financial ledger are preserved. Define staff document retention and scanning policy separately before collecting real HR files.

## Verification

```powershell
npm run lint
npm run typecheck
npm test
npm run build
npx prisma migrate status
```

The SQL-backed integration tests require a migrated development database with the synthetic seed. They exercise real database writes and authorization with a locally signed test JWT. Provider integration tests require separate development credentials.

See [API endpoints](docs/api.md), [staging and cutover](docs/cutover.md) and the [implementation report](docs/implementation-report.md).

## Local administrator without Supabase

With the migrated development database and its synthetic administrator seeded, run `npm run dev:local-admin` on the same computer. The app serves only `127.0.0.1`, uses the configured port (3000 by default), and reads or creates the sign-in details in `SterlingFacilitySolutions/local-admin-sign-in.txt` under your Windows LocalAppData directory. Open [the local portal](http://127.0.0.1:3000/portal.html) and enter the email from that file as your username, along with the saved password. The existing database account and Admin role control access. Sign-out and server restarts revoke the local session.

## Isolated demo administrator

Use a separate non-production SQL Server database and Supabase project. Apply the SQL Server migration and the Supabase multimedia migration before provisioning. Configure asymmetric JWT signing for normal portal authentication. Set these values in ignored local environment settings or the environment’s secret manager.

| Setting | Value |
| --- | --- |
| `NODE_ENV` | `development` or `test` |
| `DEMO_ADMIN_TARGET` | The same value as `NODE_ENV`, or `isolated-demo` for an authorized demonstration |
| `SEED_DEMO_ADMIN` | `true` to enable the seed, cleanup and demo password sign-in |
| `DEMO_ADMIN_SQL_SERVER` and `DEMO_ADMIN_SQL_DATABASE` | The exact results of `SELECT @@SERVERNAME, DB_NAME()` on the isolated SQL Server |
| `DEMO_ADMIN_SUPABASE_ORIGIN` | The exact origin used by `SUPABASE_URL`, without a trailing slash |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` | The isolated project URL and credentials |
| `DEMO_ADMIN_EMAIL` | A dedicated demo address. The default is `admin.demo@example.com` |
| `DEMO_ADMIN_PASSWORD` | Operator-supplied password of 16 to 72 bytes, with mixed case, a number and a symbol |

Create a singleton marker in each isolated database. Replace the environment and origin in both statements with the same values.

~~~sql
-- SQL Server, on the independently verified demo database
INSERT INTO dbo.demo_provisioning_targets (id, environment, supabase_origin)
VALUES (1, N'isolated-demo', N'https://your-demo-project.supabase.co');

-- Supabase, in the independently verified demo project's SQL editor
INSERT INTO public.sterling_demo_target (id, environment, project_origin)
VALUES (1, 'isolated-demo', 'https://your-demo-project.supabase.co');
~~~

~~~powershell
npm run db:seed:demo-admin
~~~

On `/portal.html`, open **Demo administrator sign-in** and enter the configured email and password. Supabase issues the session and the portal checks the existing SQL Server Admin role. Rerunning the seed verifies ownership and retains the existing password.

~~~powershell
npm run db:cleanup:demo-admin
~~~

Cleanup first revokes the Admin role and disables the SQL identity. It then removes the matching seed-owned Supabase identity and retains local audit history. Retry the same command if the provider is unavailable. Set `SEED_DEMO_ADMIN=false` after cleanup. [Supabase server-side administrative user provisioning](https://supabase.com/docs/reference/javascript/auth-admin-createuser)
#   S t e r l i n g F a c i l i t y S o l u t i o n s  
 
