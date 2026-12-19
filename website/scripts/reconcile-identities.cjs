// One-time reconciliation for the reviewed Lexino deployment. No email-only merges.
const { candidate } = require('./migrate-identities.cjs');
const { initializeApp, cert } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { PrismaClient } = require('@prisma/client');
const assert = require('node:assert/strict');

async function run() {
  const env = process.env;
  assert.equal(env.VERCEL_GIT_COMMIT_REF, 'codex/firebase-auth');
  assert.equal(env.VERCEL_ENV, 'preview');
  assert.equal(Buffer.from(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.split('_')[2],'base64').toString(),'clean-whippet-89.clerk.accounts.dev$');
  const key = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  assert.equal(key.project_id,'lexinoai');
  const auth = getAuth(initializeApp({credential:cert(key), projectId:'lexinoai'}));
  const db = new PrismaClient();
  const response = await fetch('https://api.clerk.com/v1/users?limit=100',{
    headers:{Authorization:'Bearer '+env.CLERK_SECRET_KEY},redirect:'error'
  });
  assert.ok(response.ok);
  const source = await response.json();
  assert.equal(source.length,33);
  const owners = source.filter(u=>u.public_metadata?.role==='OWNER');
  assert.equal(owners.length,1);
  const owner = candidate({...owners[0],public_metadata:{...owners[0].public_metadata,role:undefined}});
  assert.ok(owner?.providerToLink);
  const list = async () => (await auth.listUsers(1000)).users;
  const existing = await list();
  const matchesGoogle = (u,item) => u?.emailVerified && !u.disabled &&
    u.email.toLowerCase()===item.email && u.providerData.some(p=>p.providerId==='google.com' && p.uid===item.providerToLink?.uid);
  const conflicts = source.filter(s=>s.id!==owner.uid && !existing.some(u=>u.uid===s.id));
  assert.equal(conflicts.length,1);
  const duplicate = candidate(conflicts[0]);
  assert.ok(duplicate?.providerToLink && !duplicate.password);
  const match = existing.find(u=>matchesGoogle(u,duplicate));
  assert.ok(match && !match.customClaims?.role);
  assert.ok(!match.customClaims?.tier || match.customClaims.tier===duplicate.claims.tier);
  const oldOwner = existing.find(u=>u.uid===owner.uid || u.email?.toLowerCase()===owner.email);
  if (oldOwner) assert.ok(oldOwner.uid===owner.uid && matchesGoogle(oldOwner,owner) && oldOwner.customClaims?.role==='OWNER');
  assert.equal(await db.payment.count(),1);
  assert.equal(await db.user.count(),0);
  if (!process.argv.includes('--apply')) return;
  if (!oldOwner) {
    await auth.createUser({uid:owner.uid,email:owner.email,emailVerified:true,displayName:owner.displayName,disabled:true});
    await auth.updateUser(owner.uid,{providerToLink:owner.providerToLink});
    await auth.setCustomUserClaims(owner.uid,{...owner.claims,role:'OWNER'});
    await auth.updateUser(owner.uid,{disabled:false});
  }
  const users = await list();
  assert.ok(users.some(u=>matchesGoogle(u,owner) && u.uid===owner.uid && u.customClaims?.role==='OWNER'));
  const rows = users.filter(u=>u.emailVerified && u.email && !u.disabled).map(u=>{
    const claims = u.uid===match.uid ? duplicate.claims : u.customClaims || {};
    const expires = claims.subscriptionExpiresAt ? new Date(claims.subscriptionExpiresAt) : null;
    const tier = ['PRO','STUDENT'].includes(claims.tier) ? claims.tier : 'FREE';
    const expired = expires && expires.getTime()<=Date.now();
    const active = tier!=='FREE' && !expired && claims.subscriptionStatus==='active';
    return {id:u.uid,email:u.email.toLowerCase(),name:u.displayName||null,avatarUrl:u.photoURL||null,
      createdAt:new Date(u.metadata.creationTime),tier:active?tier:'FREE',
      subscriptionStatus:expired?'expired':active?'active':'inactive',subscriptionExpiresAt:expires,
      cooldownUntil:claims.cooldownUntil?new Date(claims.cooldownUntil):null};
  });
  assert.equal(rows.length,34);
  const row = rows.find(r=>r.id===match.uid);
  await auth.setCustomUserClaims(match.uid,{...match.customClaims,...duplicate.claims,tier:row.tier,subscriptionStatus:row.subscriptionStatus});
  await db.$transaction(async tx=>{
    await tx.user.createMany({data:rows});
    // Only move the reference when the verified Google identity matches both providers.
    await tx.payment.updateMany({where:{userId:duplicate.uid},data:{userId:match.uid}});
  });
  console.log('Reconciled verified accounts', await db.user.count());
  await db.$disconnect();
}
run().catch(err=>{console.error('Reconciliation stopped',err.code,err.stack?.match(/reconcile-identities.cjs:\d+/)?.[0]);process.exitCode=1});
