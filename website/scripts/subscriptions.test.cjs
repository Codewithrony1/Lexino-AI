const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Run the actual services with isolated adapters. No real tokens or database.
function load(file, imports) {
  const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
  const js = ts.transpileModule(source, {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText;
  const out = {};
  new Function('exports','require','process',js)(out, name => {
    assert.ok(imports[name], name);
    return imports[name];
  }, {env:{DATABASE_URL:'test'}});
  return out;
}

for (const local of [true,false]) test((local?'local':'hosted')+' admin subscription lifecycle', async ()=>{
  const record = {id:'test-id',email:'test@example.invalid',tier:'FREE',subscriptionStatus:'inactive'};
  const claims = {role:'OWNER'};
  const audit = [];
  const directory = () => ({users:{
    getUser: async ()=>({emailVerified:true,emailAddresses:[{emailAddress:record.email}],publicMetadata:claims}),
    updateUserMetadata: async (id,data)=>{assert.equal(id,record.id);Object.assign(claims,data.publicMetadata)}
  }});
  const prisma = {
    $queryRaw:async()=>[{enabled:false}],
    user: {findUnique: async ()=>({...record}), update:async ({data})=>Object.assign(record,data),
      upsert:async ({update})=>Object.assign(record,update)},
    adminAuditLog:{create:async data=>audit.push(data)}
  };
  const imports = {
    './prisma':{prisma},'./firebase':{getFirebaseServerClient:directory},
    '@/lib/firebaseServer':{identityClient:directory},
    './ensureDbTables':{ensureDbTables:async()=>{}},
    './subscription':load('../lib/subscription.ts',{}),
    './adminSecurity':{logAdminAction:async (...args)=>audit.push(args)}
  };
  const service = load(local?'../../lexino-admin/lib/subscriptionService.ts':'../lib/subscriptionService.ts',imports);
  async function change(action,localAction,tier) {
    const result=await (local?service.applyAdminSubscription({targetUserId:record.id,action:localAction,tier}):
      service.applyCentralSubscription({userId:record.id,action,targetTier:tier,source:'admin'}));
    assert.equal(result.success,true);
    assert.equal(record.tier,tier);
    assert.equal(claims.tier,tier);
    assert.equal(claims.role,'OWNER');
    assert.equal(record.subscriptionStatus,tier==='FREE'?'inactive':'active');
  }
  await change('ACTIVATE','activateStudent','STUDENT');
  await change('DEACTIVATE','deactivateSubscription','FREE');
  await change('ACTIVATE','activateUnlimited','PRO');
  const expiry=record.subscriptionExpiresAt.getTime();
  await change('EXTEND','extendSubscription','PRO');
  assert.equal(record.subscriptionExpiresAt.getTime()-expiry,30*86400000);
  await change('DEACTIVATE','deactivateSubscription','FREE');
  assert.equal(claims.subscriptionExpiresAt,null);
  assert.equal(audit.length,5);
});
