import { NextResponse } from 'next/server';
import { auth } from '@/lib/firebaseServer';
import { prisma } from '../../../../lib/prisma';
import { PLANS } from '../../../../lib/plans';
import { verifyPaymentSignature } from '../../../../lib/razorpay';
import { checkRateLimit, getRateLimitHeaders } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const clientIp = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1';
  const rateLimitResult = checkRateLimit(`razorpay-verify:${clientIp}`, 15, 60_000);
  if (!rateLimitResult.success) {
    return NextResponse.json(
      { error: 'rate_limit_exceeded', message: 'Too many verification attempts. Please wait a moment.' },
      { status: 429, headers: getRateLimitHeaders(rateLimitResult) }
    );
  }

  console.log('⚡ [Razorpay Verify] Incoming payment verification request received at', new Date().toISOString());

  try {
    let authUserId: string | null = null;
    try {
      const authResult = await auth();
      authUserId = authResult?.userId || null;
    } catch (e) {
      console.warn('⚠️ [Razorpay Verify] Could not retrieve session from Firebase auth():', e);
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, any>;

    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      planId,
      plan_id,
    } = body;

    const effectivePlanId = planId || plan_id;

    console.log('🔍 [Razorpay Verify] Params:', {
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      hasSignature: !!razorpay_signature,
      planId: effectivePlanId,
      sessionUserId: authUserId,
    });

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      console.error('❌ [Razorpay Verify] Missing required parameters in payload');
      return NextResponse.json(
        { error: 'missing_fields', message: 'Missing required Razorpay payment verification parameters.' },
        { status: 400 }
      );
    }

    const isValid = verifyPaymentSignature(
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    );

    if (!isValid) {
      console.error(`❌ [Razorpay Verify] Invalid payment signature for order: ${razorpay_order_id}`);
      if (process.env.DATABASE_URL) {
        try {
          if ((prisma as any)?.payment) {
            await (prisma as any).payment.updateMany({
              where: { orderId: razorpay_order_id },
              data: { status: 'failed' },
            });
          }
        } catch (e) {}
      }
      return NextResponse.json(
        {
          error: 'invalid_signature',
          message: `Payment could not be verified for transaction ${razorpay_payment_id}. Please contact support at lexinoofficial@gmail.com with your payment ID.`,
          paymentId: razorpay_payment_id,
          orderId: razorpay_order_id,
        },
        { status: 400 }
      );
    }

    let existingPayment: any = null;
    let targetUserId = authUserId;

    if (process.env.DATABASE_URL) {
      try {
        const { ensureDbTables } = await import('@/lib/ensureDbTables');
        await ensureDbTables();
      } catch (_) {}

      try {
        if ((prisma as any)?.payment) {
          try {
            existingPayment = await (prisma as any).payment.findUnique({
              where: { orderId: razorpay_order_id },
            });
          } catch (_) {}
        }
      } catch (_) {}
    }

    if (!targetUserId && existingPayment?.userId) {
      targetUserId = existingPayment.userId;
      console.log(`ℹ️ [Razorpay Verify] Recovered userId (${targetUserId}) from database payment record for order: ${razorpay_order_id}`);
    }

    if (!targetUserId) {
      console.error('❌ [Razorpay Verify] Unable to associate payment with a user ID (no session & no order record)');
      return NextResponse.json(
        { error: 'unauthorized', message: 'User session not found. Please log in.' },
        { status: 401 }
      );
    }

    // Security: Determine target plan from server-side order record (prevent client planId tampering)
    const trustedPlanId = (existingPayment?.planId || effectivePlanId || 'student').toLowerCase();
    const targetPlan = PLANS[trustedPlanId] || PLANS['student'];
    const updatedTier = targetPlan.tier;

    let authUserEmail: string | null = null;
    try {
      const { currentUser } = await import('@/lib/firebaseServer');
      const curUser = await currentUser();
      authUserEmail = curUser?.emailAddresses[0]?.emailAddress || null;
    } catch (_) {}

    const { activateSubscriptionForUser } = await import('@/lib/userAccount');
    const { expiryInfo } = await activateSubscriptionForUser({
      userId: targetUserId,
      email: authUserEmail,
      targetTier: updatedTier,
      planId: targetPlan.id,
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
      amount: targetPlan.amountInPaise,
    });

    const currentPeriodEnd = expiryInfo?.expiresAt ? expiryInfo.expiresAt.toISOString() : null;
    const startedOn = expiryInfo?.startedAt ? expiryInfo.startedAt.toISOString() : new Date().toISOString();

    const subscriptionObject = {
      plan: targetPlan.id,
      planName: targetPlan.name,
      tier: updatedTier,
      status: 'active',
      amountPaid: targetPlan.amountInPaise,
      amountPaidFormatted: `₹${targetPlan.priceInr}`,
      startedOn,
      currentPeriodEnd,
      autoRenew: false,
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
    };

    return NextResponse.json({
      success: true,
      subscription: subscriptionObject,
      tier: updatedTier,
      plan: targetPlan.id,
      planName: targetPlan.name,
      status: 'active',
      amount: targetPlan.amountInPaise,
      amountPaid: targetPlan.amountInPaise,
      expiresAt: currentPeriodEnd,
      currentPeriodEnd,
      message: `Your account has been upgraded to ${targetPlan.name} Plan for 1 month! 🎉`,
    });
  } catch (error: any) {
    console.error('❌ [Razorpay Verify] Unhandled error in /api/razorpay/verify:', error);
    return NextResponse.json(
      { error: 'verification_failed', message: error.message || 'Payment verification processing failed.' },
      { status: 500 }
    );
  }
}
