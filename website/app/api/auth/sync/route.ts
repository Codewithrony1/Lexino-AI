import { NextResponse } from 'next/server';
import { auth, currentUser } from '@/lib/firebaseServer';
import { prisma } from '../../../../lib/prisma';

export async function POST() {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const user = await currentUser();
    if (!user) {
      return NextResponse.json({ error: 'User not found in Firebase' }, { status: 404 });
    }

    const email = user.emailAddresses[0]?.emailAddress || '';
    const name = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.username || 'User';
    const avatarUrl = user.imageUrl;

    const firebaseTier = (user.publicMetadata?.tier as string) || 'FREE';
    const firebaseStatus = (user.publicMetadata?.subscriptionStatus as string) || (firebaseTier !== 'FREE' ? 'active' : 'inactive');
    const firebaseExpiresAt = (user.publicMetadata?.subscriptionExpiresAt as string) || null;

    let dbUser: any = null;
    let effectiveSub: any = {
      tier: firebaseTier,
      isActive: firebaseTier !== 'FREE',
      isExpired: false,
      status: firebaseStatus,
      expiresAt: firebaseExpiresAt ? new Date(firebaseExpiresAt) : null,
    };

    if (process.env.DATABASE_URL) {
      try {
        const { syncCanonicalUser } = await import('@/lib/userAccount');
        dbUser = await syncCanonicalUser({
          id: userId,
          email,
          name,
          avatarUrl,
          tier: firebaseTier,
          subscriptionStatus: firebaseStatus,
          subscriptionExpiresAt: firebaseExpiresAt,
        });
      } catch (syncErr) {
        console.error('Error in syncCanonicalUser within auth/sync:', syncErr);
      }

      if (dbUser) {
        const { evaluateSubscription } = await import('@/lib/subscription');
        effectiveSub = evaluateSubscription(dbUser);

        if (effectiveSub.isExpired && dbUser.tier !== 'FREE') {
          try {
            await prisma.user.update({
              where: { id: userId },
              data: {
                tier: 'FREE',
                subscriptionStatus: 'expired',
              },
            });
            dbUser.tier = 'FREE';
            dbUser.subscriptionStatus = 'expired';
          } catch (_) {}
        }
      }
    } else {
      dbUser = {
        id: userId,
        email,
        name,
        avatarUrl,
        tier: firebaseTier,
        subscriptionStatus: firebaseStatus,
        subscriptionExpiresAt: firebaseExpiresAt ? new Date(firebaseExpiresAt) : null,
        cooldownUntil: null,
        messageCountToday: 0,
        lastMessageAt: null,
      };
    }

    const userTier = effectiveSub.tier;
    const quotaLimit = userTier === 'PRO' ? 1500 : (userTier === 'STUDENT' ? 300 : 50);

    return NextResponse.json({
      success: true,
      user: {
        id: userId,
        email,
        name,
        avatarUrl,
        tier: userTier,
        subscriptionStatus: effectiveSub.status,
        subscriptionExpiresAt: effectiveSub.expiresAt ? effectiveSub.expiresAt.toISOString() : null,
        preferences: dbUser?.preferences || {},
        limit: quotaLimit,
        messageCountToday: dbUser?.messageCountToday || 0,
        cooldownUntil: dbUser?.cooldownUntil ? dbUser.cooldownUntil.toISOString() : null,
      },
    });
  } catch (error) {
    console.error('Error syncing user:', error);
    return NextResponse.json({ error: 'Failed to sync user database-side' }, { status: 500 });
  }
}
