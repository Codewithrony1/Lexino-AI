import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getFirebaseServerClient } from '@/lib/firebase';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    let totalFirebaseUsers = 0;
    let firebaseConnected = false;

    // 1. Fetch Real User Count from Firebase
    try {
      const firebase = getFirebaseServerClient();
      totalFirebaseUsers = await firebase.users.getCount();
      firebaseConnected = true;
    } catch (firebaseErr: any) {
      console.warn('⚠️ [Admin Stats] Firebase getCount warning:', firebaseErr.message);
    }

    let activeSubscriptions = 0;
    let expiredSubscriptions = 0;
    let studentUsers = 0;
    let proUsers = 0;
    let recentPayments: any[] = [];
    let recentAuditLogs: any[] = [];
    let dbConnected = false;

    // 2. Fetch Aggregated Metrics from Neon PostgreSQL
    if (process.env.DATABASE_URL && prisma) {
      try {
        const [
          activeCount,
          expiredCount,
          studentCount,
          proCount,
          payments,
          auditLogs,
        ] = await Promise.all([
          prisma.user.count({ where: { subscriptionStatus: 'active', tier: { not: 'FREE' } } }),
          prisma.user.count({ where: { subscriptionStatus: 'expired' } }),
          prisma.user.count({ where: { tier: 'STUDENT', subscriptionStatus: 'active' } }),
          prisma.user.count({ where: { tier: 'PRO', subscriptionStatus: 'active' } }),
          (prisma as any).payment
            ? (prisma as any).payment.findMany({
                take: 6,
                orderBy: { createdAt: 'desc' },
                include: { user: { select: { email: true, name: true } } },
              })
            : [],
          (prisma as any).adminAuditLog
            ? (prisma as any).adminAuditLog.findMany({
                take: 8,
                orderBy: { createdAt: 'desc' },
              })
            : [],
        ]);

        activeSubscriptions = activeCount;
        expiredSubscriptions = expiredCount;
        studentUsers = studentCount;
        proUsers = proCount;
        recentPayments = payments;
        recentAuditLogs = auditLogs;
        dbConnected = true;
      } catch (dbErr: any) {
        console.warn('⚠️ [Admin Stats] Neon DB stats warning:', dbErr.message);
      }
    }

    return NextResponse.json({
      success: true,
      totalUsers: totalFirebaseUsers,
      activeSubscriptions,
      expiredSubscriptions,
      studentUsers,
      proUsers,
      recentPayments,
      recentAuditLogs,
      dbConnected,
      firebaseConnected,
    });
  } catch (error: any) {
    console.error('❌ [Admin Stats] Unexpected failure in /api/stats:', error);
    return NextResponse.json({
      success: false,
      totalUsers: 0,
      activeSubscriptions: 0,
      expiredSubscriptions: 0,
      studentUsers: 0,
      proUsers: 0,
      recentPayments: [],
      recentAuditLogs: [],
      dbConnected: false,
      firebaseConnected: false,
      error: error.message || 'Failed to fetch statistics',
    });
  }
}
