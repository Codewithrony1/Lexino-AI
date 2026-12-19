# Lexino Firebase rollout

The web app uses lexinoai (249040966651). Keep production on Clerk until staging and account reconciliation pass.

1. Set NEXT_PUBLIC_FIREBASE_API_KEY from the Lexino AI web app. Provide server-only Firebase Admin credentials via Application Default Credentials or FIREBASE_SERVICE_ACCOUNT_JSON for lexinoai. Keep credentials out of source control and chat.
2. Apply prisma/auth-code.sql to the staging PostgreSQL database. Set DATABASE_URL, AUTH_CODE_SECRET (at least 32 random bytes), RESEND_API_KEY and AUTH_EMAIL_FROM (verified sender). Use separate staging secrets. Restrict staging access. Authorize the exact staging hostname for Google sign-in.
3. Test Google, email registration, wrong and expired codes, reset, logout, chat, subscriptions and owner access. Verify cookies across www, accounts and chat using [Firebase session cookie guidance](https://firebase.google.com/docs/auth/admin/manage-cookies).
4. Back up the database and identities. With live CLERK_SECRET_KEY and Firebase Admin access in a trusted environment, run node scripts/migrate-identities.cjs from website for a read-only report. Review conflicts, existing Firebase identities, disabled accounts, MFA and owner accounts manually. Verify each mapping against database IDs. Do not grant roles by email alone.
5. Freeze registration during cutover. After approval run node scripts/migrate-identities.cjs --apply. This creates eligible identities with their old IDs. Password users must use Forgot password. Existing sessions require sign-in. Interrupted imports can leave disabled accounts that require review. Recheck IDs, subscriptions, Google links, roles and history before enabling traffic.
6. Apply the SQL and environment settings in production, then deploy the verified build. Keep the previous deployment and Clerk configuration available for rollback. Reconcile any new accounts before switching back.
