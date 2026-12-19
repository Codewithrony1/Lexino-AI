// Preview-only readiness check. No identity data or credentials in logs.
if (process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_GIT_COMMIT_REF === 'codex/firebase-auth') {
  (async () => {
    const env = process.env;
    const headers = {Authorization: 'Bearer ' + env.CLERK_SECRET_KEY};
    const result = await fetch('https://api.clerk.com/v1/users/count', {headers, redirect:'error'});
    const count = (await result.json()).total_count;
    const matches = Buffer.from((env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || '').split('_')[2] || '', 'base64').toString() === 'clean-whippet-89.clerk.accounts.dev$';
    console.log('Migration check Clerk', matches, env.CLERK_SECRET_KEY?.startsWith('sk_test_'), result.status, Number(count));
    const {initializeApp, cert} = require('firebase-admin/app');
    const admin = require('firebase-admin/auth').getAuth(initializeApp({
      credential:cert(JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON)), projectId:'lexinoai'
    }));
    await admin.listUsers(1);
    console.log('Migration check Firebase OK');
  })().catch(()=>console.log('Migration check failed'));
}
