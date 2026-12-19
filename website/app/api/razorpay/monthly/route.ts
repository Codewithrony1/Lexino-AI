import { NextRequest, NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { auth, currentUser } from '@/lib/firebaseServer';
import { sameOrigin } from '@/lib/authOrigin';
import { prisma } from '@/lib/prisma';
import { checkRateLimit } from '@/lib/rateLimit';
import { getRazorpayKeyId, getRazorpayKeySecret } from '@/lib/razorpay';
import { canReplace, cycles, monthlyPlan, reconcileMonthly, startMonthly } from '@/lib/monthlyBilling';
import { PLANS } from '@/lib/plans';

function fail(message:string,status=400) {
  return NextResponse.json({message},{status});
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return fail('Invalid request.',403);
  const {userId}=await auth();
  if (!userId) return fail('Sign in to manage your subscription.',401);
  if (!checkRateLimit('monthly:'+userId,20,60000).success) return fail('Please try again shortly.',429);
  if (!prisma) return fail('Billing is unavailable.',503);
  try {
    const body=await req.json();
    const {action,planId}=body;
    let row=await prisma.monthlyBilling.findUnique({where:{userId}});
    if (action==='start') {
      const config=monthlyPlan(planId);
      if (!config || body.amount!==config.plan.amountInPaise || body.cycles!==cycles || body.consent!==true)
        return fail('Please review the current monthly price before continuing.');
      const note=typeof body.studentIdNote==='string'?body.studentIdNote.trim().slice(0,200):'';
      if(config.plan.requiresStudentId && !note) return fail('Student details required.');
      const user=await currentUser();
      if (!user?.emailVerified) return fail('Verified email required.',403);
      if(row && row.state==='created' && row.checkoutUntil.getTime()<=Date.now()) await reconcileMonthly(row);
      const email=user.emailAddresses[0].emailAddress;
      const created=await startMonthly(userId,email,planId,note);
      if(!created) return fail('Check your existing plan or pending checkout in Account before starting another.',409);
      return NextResponse.json({key:getRazorpayKeyId(),subscriptionId:created.subscriptionId,email});
    }
    if(!row) return action==='status'?NextResponse.json(null):fail('No monthly subscription found.',404);
    if(action!=='status' && body.subscriptionId!==row.subscriptionId) return fail('Subscription changed. Refresh your account.',409);
    if(action==='confirm') {
      if(!/^pay_[a-zA-Z0-9]+$/.test(body.paymentId) || !/^[a-f0-9]{64}$/i.test(body.signature)) return fail('Invalid response.');
      const expected=createHmac('sha256',getRazorpayKeySecret()).update(body.paymentId+'|'+row.subscriptionId).digest();
      if(!timingSafeEqual(expected,Buffer.from(body.signature,'hex'))) return fail('Payment signature rejected.',403);
      row=await reconcileMonthly(row,body.paymentId);
    } else if(action==='cancel') {
      row=await reconcileMonthly(row,undefined,true);
    } else if(action==='refresh') {
      row=await reconcileMonthly(row);
    } else if(action!=='status') return fail('Invalid action.');
    if (canReplace(row) && action==='status') return NextResponse.json(null);
    return NextResponse.json({state:row.state,subscriptionId:row.subscriptionId,expiresAt:row.paidUntil,
      amount:row.amount,planName:PLANS[row.planId].name,tier:PLANS[row.planId].tier});
  } catch {
    return fail('Unable to confirm billing status. Check your account before paying again.',503);
  }
}
