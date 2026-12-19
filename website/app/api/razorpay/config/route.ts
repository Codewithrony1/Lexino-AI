import { NextResponse } from 'next/server';
import { getRazorpayKeyId } from '../../../../lib/razorpay';
import { monthlyPlan, cycles } from '@/lib/monthlyBilling';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({
    keyId: getRazorpayKeyId(),
    monthly: {
      student: monthlyPlan('student')?.plan.amountInPaise,
      pro: monthlyPlan('pro')?.plan.amountInPaise,
      cycles,
    },
  });
}
