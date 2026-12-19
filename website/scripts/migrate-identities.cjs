// Dry-run by default. Never change or merge an existing Firebase identity.
const { initializeApp, cert } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { randomBytes } = require('node:crypto');

function candidate(user) {
  const primary = user.email_addresses.find(e => e.id === user.primary_email_address_id);
  if (!primary || primary.verification?.status !== 'verified' || user.two_factor_enabled ||
      user.banned || user.locked || user.public_metadata?.role) return null;
  const email = primary.email_address.toLowerCase();
  const google = user.external_accounts?.find(a =>
    a.provider === 'oauth_google' && a.email_address?.toLowerCase() === email &&
    a.verification?.status === 'verified' && a.provider_user_id);
  if (!google && !user.password_enabled) return null;
  const claims = {};
  for (const key of ['tier','subscriptionStatus','subscriptionExpiresAt','cooldownUntil']) {
    const value = user.public_metadata?.[key];
    if (typeof value === 'string') claims[key] = value;
  }
  return {
    uid:user.id, email, emailVerified:true,
    displayName:[user.first_name,user.last_name].filter(Boolean).join(' ') || undefined,
    photoURL:user.image_url || undefined,
    ...(user.password_enabled ? {password:randomBytes(40).toString('hex')} : {}),
    ...(google ? {providerToLink:{providerId:'google.com',uid:google.provider_user_id,email}} : {}),
    claims
  };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const secret = process.env.CLERK_SECRET_KEY;
  const domain = Buffer.from((process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || '').split('_')[2] || '', 'base64').toString();
  if (domain !== 'clean-whippet-89.clerk.accounts.dev$' || !secret?.startsWith('sk_test_'))
    throw Error('Expected the Clerk instance used by www.lexinoai.in');
  const key = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const auth = getAuth(initializeApp({ projectId:'lexinoai', ...(key ? {credential:cert(JSON.parse(key))} : {}) }));
  const summary = {eligible:0,existing:0,manualReview:0,created:0,conflicts:0,roles:0,passwords:0,google:0};
  const pending = [];
  for (let offset=0;;offset+=100) {
    const res = await fetch('https://api.clerk.com/v1/users?limit=100&order_by=%2Bcreated_at&offset='+offset,
      {headers:{Authorization:'Bearer '+secret}});
    if (!res.ok) throw Error('Clerk read failed '+res.status);
    const users = await res.json();
    for (const user of users) {
      const item = candidate(user);
      if (!item) {
        summary.manualReview++;
        if (user.public_metadata?.role) {
          summary.roles++;
          const clean = candidate({...user,public_metadata:{}});
          const match = clean && (await auth.getUsers([{uid:clean.uid},{email:clean.email}])).users;
          console.log('Role review', JSON.stringify({owner:user.public_metadata.role==='OWNER',verified:!!clean,
            google:!!clean?.providerToLink,password:!!clean?.password, matches:match?.length,
            sameGoogle:!!clean?.providerToLink && match?.some(u=>u.providerData.some(p=>p.providerId==='google.com' && p.uid===clean.providerToLink.uid))}));
        }
        continue;
      }
      const {claims,providerToLink,...data} = item;
      const found = await auth.getUsers([{uid:data.uid},{email:data.email}]);
      if (found.users.length) {
        if (found.users.length === 1 && !found.users[0].disabled && found.users[0].uid===data.uid &&
            found.users[0].email?.toLowerCase()===data.email) summary.existing++;
        else {
          summary.manualReview++;summary.conflicts++;
          const other = found.users[0];
          console.log('Conflict review',JSON.stringify({count:found.users.length,enabled:!other.disabled,
            verified:other.emailVerified,sameEmail:other.email?.toLowerCase()===data.email,
            sameGoogle:!!providerToLink && other.providerData.some(p=>p.providerId==='google.com' && p.uid===providerToLink.uid),
            password:!!data.password,privileged:!!other.customClaims?.role,subscription:!!claims.tier && claims.tier!=='FREE'}));
        }
        continue;
      }
      summary.eligible++;
      if (data.password) summary.passwords++;
      if (providerToLink) summary.google++;
      pending.push({claims,providerToLink,data});
    }
    if (users.length<100) break;
  }
  if (apply && pending.length && (pending.length!==31 || summary.roles!==1 || summary.conflicts!==1 || summary.manualReview!==2))
    throw Error('Unexpected account counts');
  if (apply) for (const {data,claims,providerToLink} of pending) {
      await auth.createUser({...data,disabled:true});
      if (providerToLink) await auth.updateUser(data.uid,{providerToLink});
      if (Object.keys(claims).length) await auth.setCustomUserClaims(data.uid,claims);
      await auth.updateUser(data.uid,{disabled:false});
      summary.created++;
    }
  console.log('Identity counts', JSON.stringify(summary));
}
module.exports = { candidate };
if (require.main === module) main().catch(e=>{console.error(e.code || 'Check production Clerk and Firebase access');process.exitCode=1});
