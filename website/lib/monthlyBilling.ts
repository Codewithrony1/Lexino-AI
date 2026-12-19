import type { MonthlyBilling } from '@prisma/client';
import { prisma } from './prisma';
import { PLANS } from './plans';
import { getRazorpayKeyId, getRazorpayKeySecret } from './razorpay';
import { evaluateSubscription } from './subscription';

const terminal = ['cancelled', 'completed', 'expired'];
export const cycles = 60;
export function billingConfigured() {
  return Boolean(prisma && (process.env.RAZORPAY_AUTOPAY==='true' ||
    process.env.RAZORPAY_STUDENT_PLAN_ID || process.env.RAZORPAY_PRO_PLAN_ID));
}

export async function hasOpenBilling(userId:string) {
  if (!billingConfigured()) return false;
  const row=await prisma.monthlyBilling.findUnique({where:{userId}});
  return !!row && !canReplace(row);
}

export function monthlyPlan(id: string) {
  const mode = process.env.RAZORPAY_PLAN_MODE;
  if ((mode !== 'test' && mode !== 'live') || !getRazorpayKeyId().startsWith(`rzp_${mode}_`)) return null;
  const providerId = id === 'student' ? process.env.RAZORPAY_STUDENT_PLAN_ID :
    id === 'pro' ? process.env.RAZORPAY_PRO_PLAN_ID : undefined;
  if (process.env.RAZORPAY_AUTOPAY !== 'true' || !providerId || !/^plan_[a-zA-Z0-9]+$/.test(providerId) ||
      !process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || !getRazorpayKeySecret() || !getRazorpayKeyId() || !prisma) return null;
  return {providerId, plan: PLANS[id]};
}

async function razor(path:string, body?:object) {
  const token = Buffer.from(getRazorpayKeyId()+':'+getRazorpayKeySecret()).toString('base64');
  const res = await fetch('https://api.razorpay.com/v1/'+path, {
    method:body?'POST':'GET', headers:{Authorization:'Basic '+token,'Content-Type':'application/json'},
    body:body?JSON.stringify(body):undefined, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(8000)
  });
  if (!res.ok) throw Error('Razorpay request failed: '+res.status);
  return res.json();
}

export function canReplace(row:MonthlyBilling) {
  return terminal.includes(row.state) && (!row.paidUntil || row.paidUntil.getTime()<=Date.now());
}

export async function startMonthly(userId:string,email:string,id:string,note:string) {
  const config=monthlyPlan(id);
  if (!config) return null;
  const {plan,providerId}=config;
  const remote=await razor('plans/'+providerId);
  if (remote.id!==providerId || remote.period!=='monthly' || remote.interval!==1 ||
      remote.item?.amount!==plan.amountInPaise || remote.item.currency!=='INR') throw Error('Plan configuration mismatch');
  return prisma.$transaction(async tx=>{
    // Serialize multiple tabs before creating a mandate. Reuse an unfinished checkout.
    await tx.user.upsert({where:{id:userId},create:{id:userId,email},update:{}});
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    const user=await tx.user.findUniqueOrThrow({where:{id:userId}});
    if (evaluateSubscription(user).isActive) return null;
    const old=await tx.monthlyBilling.findUnique({where:{userId}});
    if (old && !canReplace(old)) {
      if (old.state==='created' && old.planId===id && old.providerPlanId===providerId && old.checkoutUntil.getTime()>Date.now()) return old;
      return null;
    }
    const expireBy=Math.floor(Date.now()/1000)+1800;
    const sub=await razor('subscriptions',{plan_id:providerId,total_count:cycles,quantity:1,
      customer_notify:true,expire_by:expireBy,notes:{billing:'lexino_monthly'}});
    if (!/^sub_[a-zA-Z0-9]+$/.test(sub.id) || sub.plan_id!==providerId) throw Error('Invalid subscription');
    const data={subscriptionId:sub.id,providerPlanId:providerId,planId:id,amount:plan.amountInPaise,
      state:'created',checkoutUntil:new Date(expireBy*1000),studentNote:plan.requiresStudentId?note:null,paidUntil:null};
    return tx.monthlyBilling.upsert({where:{userId},create:{userId,...data},update:data});
  },{timeout:16000});
}

type Invoice = {subscription_id:string;status:string;currency:string;amount_paid:number;payment_id:string;
  order_id:string;billing_start:number;billing_end:number};

export function paidCycle(row:MonthlyBilling, invoices:Invoice[],paymentId?:string) {
  return invoices.filter(i=>i.subscription_id===row.subscriptionId && i.status==='paid' &&
    i.currency==='INR' && i.amount_paid===row.amount && /^pay_[a-zA-Z0-9]+$/.test(i.payment_id) &&
    /^order_[a-zA-Z0-9]+$/.test(i.order_id) && (!paymentId || i.payment_id===paymentId) &&
    Number.isSafeInteger(i.billing_start) && Number.isSafeInteger(i.billing_end) &&
    i.billing_end>i.billing_start && i.billing_start*1000<=Date.now() &&
    i.billing_end*1000>(row.paidUntil?.getTime()||0))
    .sort((a,b)=>b.billing_end-a.billing_end)[0];
}

// The same reconciliation handles checkout, webhooks and delayed payment confirmation.
export async function reconcileMonthly(row:MonthlyBilling, paymentId?:string, cancel=false) {
  const path='subscriptions/'+row.subscriptionId;
  let sub=await razor(path);
  if (sub.id!==row.subscriptionId || sub.plan_id!==row.providerPlanId) throw Error('Subscription mismatch');
  if (cancel && !terminal.includes(sub.status)) {
    // Stop collection immediately. Access remains tied to the paid invoice end.
    sub=await razor(path+'/cancel',{cancel_at_cycle_end:false});
    if (sub.status!=='cancelled') throw Error('Cancellation not confirmed');
  }
  const invoices:Invoice[] = sub.paid_count || paymentId
    ? (await razor('invoices?subscription_id='+row.subscriptionId+'&count=100')).items : [];
  const invoice=paidCycle(row,invoices,paymentId);
  if (paymentId && !invoice && !await prisma.payment.findFirst({where:{paymentId,userId:row.userId,status:'paid'}})
      && !invoices.some(i=>i.payment_id===paymentId && i.subscription_id===row.subscriptionId && i.billing_end*1000<=(row.paidUntil?.getTime()||0)))
    throw Error('Invoice pending');
  return prisma.$transaction(async tx=>{
    // Lock in the same order as checkout. A duplicate delivery cannot extend access twice.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${row.userId} FOR UPDATE`;
    const current=await tx.monthlyBilling.findUniqueOrThrow({where:{subscriptionId:row.subscriptionId}});
    const state=terminal.includes(current.state)?current.state:sub.status;
    let paidUntil=current.paidUntil;
    if (invoice && invoice.billing_end*1000>(paidUntil?.getTime()||0)) {
      paidUntil=new Date(invoice.billing_end*1000);
      const tier=PLANS[row.planId].tier;
      await tx.payment.create({data:{userId:row.userId,planId:row.planId,tier,amount:row.amount,
        currency:'INR',orderId:invoice.order_id,paymentId:invoice.payment_id,status:'paid',
        studentIdUploaded:row.studentNote,expiresAt:paidUntil}});
      if (paidUntil.getTime()>Date.now()) {
        await tx.user.update({where:{id:row.userId},data:{tier,subscriptionStatus:'active',
          subscriptionStartedAt:new Date(invoice.billing_start*1000),subscriptionExpiresAt:paidUntil}});
      }
    }
    return tx.monthlyBilling.update({where:{subscriptionId:row.subscriptionId},data:{state,paidUntil}});
  });
}
