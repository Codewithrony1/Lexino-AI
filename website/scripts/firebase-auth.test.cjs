const test = require('node:test');
const assert = require('node:assert/strict');
const {candidate} = require('./migrate-identities.cjs');
const sample = {id:'user_old', primary_email_address_id:'e', password_enabled:true,
  email_addresses:[{id:'e',email_address:'Test@example.com',verification:{status:'verified'}}],
  public_metadata:{tier:'PRO',extra:'ignored'}};
test('preserve UID and plan, whitelist claims',()=>{
  const u = candidate(sample);
  assert.equal(u.uid,sample.id);
  assert.equal(u.email,'test@example.com');
  assert.deepEqual(u.claims,{tier:'PRO'});
  assert.notEqual(u.password,candidate(sample).password);
});
test('require review for protected and unverified accounts',()=>{
  for (const change of [{locked:true},{banned:true},{two_factor_enabled:true},
    {public_metadata:{role:'OWNER'}},{email_addresses:[]},{password_enabled:false}])
    assert.equal(candidate({...sample,...change}),null);
});
test('preserve verified Google identity without adding password',()=>{
  const u = candidate({...sample,password_enabled:false,external_accounts:[
    {provider:'oauth_google',email_address:'test@example.com',verification:{status:'verified'},provider_user_id:'123'}]});
  assert.equal(u.providerToLink.uid,'123');
  assert.equal(u.password,undefined);
});
