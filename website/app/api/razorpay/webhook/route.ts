import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { PLANS } from '../../../../lib/plans';
import { verifyWebhookSignature } from '../../../../lib/razorpay';
import { reconcileMonthly } from '@/lib/monthlyBilling';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  console.log('⚡ [Razorpay Webhook] Received webhook POST event at', new Date().toISOString());

  try {
    const rawBody = await request.text();
    const signature = request.headers.get('x-razorpay-signature') || '';

    if (!signature) {
      console.error('❌ [Razorpay Webhook] Missing x-razorpay-signature header');
      return NextResponse.json({ error: 'Missing x-razorpay-signature header' }, { status: 400 });
    }

    const isValid = verifyWebhookSignature(rawBody, signature);
    if (!isValid) {
      console.error('❌ [Razorpay Webhook] Invalid webhook signature');
      return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 400 });
    }

    const event = JSON.parse(rawBody);
    const eventType = event.event;
    console.log(`🔔 [Razorpay Webhook] Verified event: ${eventType} (ID: ${event.id || 'n/a'})`);

    if (eventType.startsWith('subscription.')) {
      if(!process.env.RAZORPAY_WEBHOOK_SECRET?.trim()) return new Response(null,{status:503});
      const subscriptionId=event.payload?.subscription?.entity?.id;
      if (!subscriptionId) return new Response(null,{status:400});
      const row=await prisma.monthlyBilling.findUnique({where:{subscriptionId}});
      if (row) {
        const paymentId=eventType==='subscription.charged'?event.payload?.payment?.entity?.id:undefined;
        if (eventType==='subscription.charged' && !paymentId) return new Response(null,{status:503});
        await reconcileMonthly(row,paymentId);
      }
      return NextResponse.json({received:true});
    }
    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const paymentEntity = event.payload?.payment?.entity || {};
      const orderEntity = event.payload?.order?.entity || {};
      const orderId = paymentEntity.order_id || orderEntity.id;
      const paymentId = paymentEntity.id;

      if (!orderId || !paymentId) return NextResponse.json({received:true});
      // Recurring invoices generate payment.captured too. Only handle known one-time orders here.
      const order=await prisma.payment.findUnique({where:{orderId}});
      if (!order || order.status==='paid') return NextResponse.json({received:true});
      const plan=PLANS[order.planId];
      if (!plan || order.amount!==paymentEntity.amount || paymentEntity.currency!=='INR' ||
          paymentEntity.status!=='captured') return new Response(null,{status:400});
      const { activateSubscriptionForUser } = await import('@/lib/userAccount');
      const activated=await activateSubscriptionForUser({
        userId:order.userId, targetTier:plan.tier,planId:plan.id,orderId,paymentId,amount:order.amount,
      });
      if (!activated.user) return new Response(null,{status:503});
    } else if (eventType === 'payment.failed') {
      const paymentEntity = event.payload?.payment?.entity || {};
      const orderId = paymentEntity.order_id;
      if (process.env.DATABASE_URL && orderId) {
        try {
          if ((prisma as any)?.payment) {
            await (prisma as any).payment.updateMany({
              where: { orderId, status:'created' },
              data: { status: 'failed' },
            });
            console.log(`ℹ️ [Razorpay Webhook] Marked order ${orderId} as failed`);
          }
        } catch (dbErr) {
          console.error('❌ [Razorpay Webhook] Failed to record payment failure:', dbErr);
        }
      }
    }

    return NextResponse.json({ status: 'ok', received: true, processed: true });
  } catch (error: any) {
    console.error('❌ [Razorpay Webhook] Internal handler error:', error);
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}
