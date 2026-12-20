const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const crypto = require('node:crypto');

// Isolated adapter tests. No network, production keys, or persistent records.
function setup() {
  const time=Math.floor(Date.now()/1000);
  const env={RAZORPAY_AUTOPAY:'true',RAZORPAY_STUDENT_PLAN_ID:'plan_student',RAZORPAY_WEBHOOK_SECRET:'test'};
  const state={env, payments:[],invoices:[],created:0,user:{id:'u'},status:'active',time};
  const invoice={subscription_id:'sub_A',status:'paid',currency:'INR',amount_paid:4900,payment_id:'pay_A',
    order_id:'order_A',billing_start:time-100,billing_end:time+2400000};
  state.invoice=invoice;
  const db={
    $transaction:fn=>fn(db),$queryRaw:async()=>[],
    user:{upsert:async()=>{}, findUniqueOrThrow:async()=>state.user,
      update:async({data})=>Object.assign(state.user,data)},
    monthlyBilling:{
      findUnique:async()=>state.row,findUniqueOrThrow:async()=>state.row,
      upsert:async({create})=>state.row=create,update:async({data})=>state.row={...state.row,...data}
    },
    payment:{create:async({data})=>state.payments.push(data),
      findFirst:async({where})=>state.payments.find(p=>p.paymentId===where.paymentId)}
  };
  const fetch=async(url,options)=>{
    const endpoint=url.split('/v1/')[1];
    let result;
    if(endpoint==='plans/plan_student') result={id:'plan_student',period:'monthly',interval:1,item:{amount:state.price??4900,currency:'INR'}};
    else if(endpoint==='subscriptions'){
      state.created++;
      state.request=JSON.parse(options.body);
      result={id:'sub_A',plan_id:'plan_student'};
    } else if(endpoint==='subscriptions/sub_A') result={id:'sub_A',plan_id:'plan_student',status:state.status,paid_count:state.invoices.length};
    else if(endpoint==='subscriptions/sub_A/cancel') result={status:'cancelled'};
    else if(endpoint==='invoices?subscription_id=sub_A&count=100') result={items:state.invoices};
    else throw Error('Unexpected call');
    return {ok:true,json:async()=>result};
  };
  env.RAZORPAY_PLAN_MODE='test';
  state.keyId='rzp_test_mock';
  const imports={'./prisma':{prisma:db},'./razorpay':{getRazorpayKeyId:()=>state.keyId,getRazorpayKeySecret:()=> 'secret'}};
  const load=file=>{
    const src=fs.readFileSync(path.join(__dirname,'..',file+'.ts'),'utf8');
    const js=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const out={};
    new Function('exports','require','process','fetch',js)(out,n=>imports[n]??require(n),{env},fetch);
    return out;
  };
  imports['./plans']=load('lib/plans');
  imports['./subscription']=load('lib/subscription');
  const billing=load('lib/monthlyBilling');
  state.plan=billing.monthlyPlan;
  Object.assign(imports,{'@/lib/monthlyBilling':billing,'@/lib/prisma':imports['./prisma'],'@/lib/razorpay':imports['./razorpay'],
    '@/lib/plans':imports['./plans'],'@/lib/rateLimit':{checkRateLimit:()=>({success:true})},
    '@/lib/authOrigin':{sameOrigin:()=>true},'@/lib/firebaseServer':{auth:async()=>({userId:'u'})}});
  const handler=load('app/api/razorpay/monthly/route').POST;
  state.post=body=>handler({json:async()=>body});
  state.start=()=>billing.startMonthly('u','test@example.invalid','student','Test');
  state.sync=(id,cancel)=>billing.reconcileMonthly(state.row,id,cancel);
  return state;
}

test('monthly checkout requires matching plan and key modes',()=>{
  const s=setup();
  s.env.RAZORPAY_PLAN_MODE='live';
  assert.equal(s.plan('student'),null);
  s.keyId='rzp_live_mock';
  assert.equal(s.plan('student').providerId,'plan_student');
  s.env.RAZORPAY_PLAN_MODE='test';
  assert.equal(s.plan('student'),null);
  delete s.env.RAZORPAY_PLAN_MODE;
  assert.equal(s.plan('student'),null);
});
test('requires consent, validates price and reuses pending checkout',async()=>{
  const s=setup();
  assert.equal((await s.post({action:'start',planId:'student',amount:4900,cycles:60})).status,400);
  s.price=5000;
  await assert.rejects(s.start(),/mismatch/);
  s.price=4900;
  await s.start(); await s.start();
  assert.equal(s.created,1);
  assert.equal(s.request.total_count,60);
  assert.equal(s.user.tier,undefined);
});
test('verified first payment and duplicate notifications grant exactly one billed period',async()=>{
  const s=setup();await s.start();
  const body={action:'confirm',subscriptionId:'sub_A',paymentId:'pay_A',signature:'0'.repeat(64)};
  assert.equal((await s.post(body)).status,403);
  s.invoices.push(s.invoice);
  body.signature=crypto.createHmac('sha256','secret').update('pay_A|sub_A').digest('hex');
  assert.equal((await s.post(body)).status,200);
  await s.sync('pay_A');
  assert.equal(s.user.tier,'STUDENT');
  assert.equal(+s.user.subscriptionExpiresAt,s.invoice.billing_end*1000);
  assert.equal(s.payments.length,1);
});
test('account refresh activates a delayed invoice even without the checkout callback',async()=>{
  const s=setup();await s.start();
  const body={action:'refresh',subscriptionId:'sub_A'};
  assert.equal((await s.post(body)).status,200);
  assert.equal(s.user.tier,undefined);
  s.invoices.push(s.invoice);
  assert.equal((await s.post({...body,subscriptionId:'sub_B'})).status,409);
  assert.equal(s.user.tier,undefined);
  assert.equal((await s.post(body)).status,200);
  assert.equal(s.user.tier,'STUDENT');
  await s.sync('pay_A');
  assert.equal(s.payments.length,1);
});
test('wrong currency, unpaid, wrong subscription or amount never unlock access',async()=>{
  const s=setup();await s.start();
  for(const change of [{currency:'USD'},{status:'issued'},{subscription_id:'sub_B'},{amount_paid:100}]){
    s.invoices=[{...s.invoice,...change}];
    await assert.rejects(s.sync('pay_A'),/pending/);
  }
  assert.equal(s.payments.length,0);
});
test('failed renewal preserves paid access, later charge restores it and cancellation stops renewal',async()=>{
  const s=setup();await s.start();
  s.invoices=[{...s.invoice,billing_start:s.time-2600000,billing_end:s.time-100}];
  await s.sync('pay_A');
  s.status='pending';await s.sync();
  assert.equal(s.user.tier,undefined);
  s.status='active';s.invoices.push({...s.invoice,payment_id:'pay_B',order_id:'order_B'});
  await s.sync('pay_B');await s.sync('pay_A');
  await s.sync(undefined,true);
  assert.equal(s.row.state,'cancelled');
  assert.equal(+s.user.subscriptionExpiresAt,s.invoice.billing_end*1000);
  assert.equal(s.payments.length,2);
});
