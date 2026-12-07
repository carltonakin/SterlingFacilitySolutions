# SmarterASP.NET staging and cutover

SmarterASP.NET documents IIS `httpPlatformHandler` for its Node.js setup. The root `web.config` uses that handler and passes its allocated TCP port to Express. The repository also includes `deploy/web.iisnode.config` for plans that explicitly support iisnode. The application accepts either a numeric port or a Windows named pipe. [SmarterASP.NET Node.js setup](https://www.smarterasp.net/support/kb/a1970/quick-start-node_js.aspx)

## Staging

1. Confirm the specific plan can run Node.js 22 or 24 x64, supports the chosen handler, provides a compatible SQL Server and exposes the necessary TLS and outbound endpoints. Verify a separate scheduled Node worker or another supervised runner can reach the database and providers. Shared web processes may shut down while idle.
2. Build on Windows x64 with the target Node major version. Prepare the generated Prisma runtime and production dependencies, the compiled source under `dist/src`, the `public` and `assets` directories and the chosen `web.config`. Use the app root as the process working directory. Keep the dependency lock and the migrations in the operator’s release bundle.
3. Create distinct staging and production databases and Supabase projects. Use SQL Server certificate validation, individual least-privilege runtime credentials, and a separate migration principal. Set provider credentials through the host’s private configuration and configure the exact HTTPS application origin and Supabase redirect.
4. Take a verified backup of the source database and restore to staging when supported. Apply the versioned migrations from the release bundle. If backup restore is unavailable, rehearse an approved SQL Server export/import using preserved identifiers and UTC timestamps. Compare row counts, foreign keys, invoice totals, payments, credits and outstanding balances with the source.
5. Verify the home page, nested service pages, portal callback, asset MIME types, HTTPS redirects, request limits, sanitized logs and `/health`. Publish an approved image and video slide with responsive stills and captions. Check draft privacy, image replacement, time-based and playback-based advance, pause/play, reduced motion and slug redirects. Exercise quote history, contracts, schedule approval, manual payments, statements and job completion with synthetic accounts. Keep the demo seed flag disabled in production.
6. Set approved booking hours, staffing and ZIP coverage. Verify date and time selection, blackout dates, repeat submission, and the admin confirmation, rescheduling and cancellation flows. Use one sandbox SMS recipient. Verify the administrator link, provider message ID, delivery status and retry controls. Confirm a worker or provider failure leaves the booking in SQL Server, and check that a second worker run cannot duplicate completed queue work.

## Cutover and rollback

Obtain explicit production approval after staging sign-off. Agree on a maintenance window, recovery point and named operators. Keep the previous application build, configuration snapshot, DNS values and a verified pre-cutover backup available.

Stop writes to the source, drain or record pending outbox work, perform the approved transfer, apply migrations and reconcile before allowing traffic. Perform smoke tests including a portal sign-in, booking and manual billing reconciliation, then switch traffic. Start only the worker for the active environment and monitor health, schedule conflicts and provider queues.

On a failed smoke test, suspend new writes and the worker, restore the preceding application and routing, and use the verified restore procedure if the schema or data cannot serve the prior release. If the new system received real transactions, reconcile and preserve those records before restoring over an active database. Recheck TLS, health, ledger balances and ownership before reopening service.
