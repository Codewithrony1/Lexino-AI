import { billingConfigured } from '@/lib/monthlyBilling';
import type { Metadata } from 'next';
import { UserProfile } from '@/components/auth/AccountControls';
import { MonthlyControls } from '@/components/auth/MonthlyControls';
import { canReplace } from '@/lib/monthlyBilling';
import { auth, currentUser } from '@/lib/firebaseServer';
import { redirect } from 'next/navigation';
import styles from './account.module.css';
import { prisma } from '@/lib/prisma';
import { evaluateSubscription } from '@/lib/subscription';
import { PLANS } from '@/lib/plans';
import { ensureDbTables } from '@/lib/ensureDbTables';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Account & Subscription Settings — Lexino AI',
  description: 'Manage your Lexino AI subscription tier, daily query quotas, security preferences, and profile details.',
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AccountPage() {
  let authResult: any = null;
  try {
    authResult = await auth();
  } catch {
    authResult = null;
  }
  
  if (!authResult?.userId) {
    redirect('/login?redirect_url=/account');
  }

  const userId = authResult.userId;
  const monthly = billingConfigured()
    ? await prisma.monthlyBilling.findUnique({where:{userId}}) : null;
  let userEmail = '';
  let userName = 'User';
  let avatarUrl = '';

  try {
    const curUser = await currentUser();
    if (curUser) {
      userEmail = (curUser.emailAddresses[0]?.emailAddress || '').toLowerCase().trim();
      userName = `${curUser.firstName || ''} ${curUser.lastName || ''}`.trim() || curUser.username || 'User';
      avatarUrl = curUser.imageUrl || '';
    }
  } catch (_) {}

  let dbUser: any = null;
  if (process.env.DATABASE_URL) {
    try {
      await ensureDbTables();
      dbUser = await prisma.user.findUnique({
        where: { id: userId },
        include: {
          payments: {
            where: { status: 'paid' },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });

      if (!dbUser && userEmail) {
        dbUser = await prisma.user.findUnique({
          where: { email: userEmail },
          include: {
            payments: {
              where: { status: 'paid' },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        });
      }
    } catch (dbErr) {
      console.warn('⚠️ [Account Page] Database lookup warning:', dbErr);
    }
  }

  const subInfo = evaluateSubscription(dbUser);
  const activeTier = subInfo.tier;
  const isExpired = subInfo.isExpired;
  const status = subInfo.status; // 'active' | 'expired' | 'inactive'

  // Auto-expire in database if past expiration date
  if (isExpired && dbUser && dbUser.tier !== 'FREE' && process.env.DATABASE_URL) {
    try {
      await prisma.user.update({
        where: { id: dbUser.id },
        data: {
          tier: 'FREE',
          subscriptionStatus: 'expired',
        },
      });
    } catch (updateErr) {
      console.warn('⚠️ [Account Page] Auto-expiry sync note:', updateErr);
    }
  }


  const planKey = activeTier === 'PRO' ? 'pro' : (activeTier === 'STUDENT' ? 'student' : 'explorer');
  const planDetails = PLANS[planKey] || PLANS['explorer'];

  const dailyLimit = planDetails.queriesPerDay;
  const today = new Date().toISOString().slice(0,10);
  const queriesUsedToday = dbUser?.lastMessageAt?.toISOString().startsWith(today) ? dbUser.messageCountToday : 0;
  const queriesRemainingToday = Math.max(0, dailyLimit - queriesUsedToday);
  const usagePercent = Math.min(100, Math.round((queriesUsedToday / dailyLimit) * 100));

  const expiryFormatted = subInfo.expiresAt
    ? new Date(subInfo.expiresAt).toLocaleDateString('en-IN', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null;

  return (
    <main className={styles.hub}>
      <div className={styles.wrap}>
        <header className={styles.header}>
          <a href="/chat">← Back to chat</a>
          <h1>Account &amp; Subscription Hub</h1>
        </header>
        <div className={styles.grid}>
          <section className={styles.plan}>
            <h2>Current plan</h2>
            <div className={styles.row}>
              <strong>{planDetails.name}</strong>
              <span className={styles.badge}>{status === 'active' ? 'Active' : 'Free tier'}</span>
            </div>
            <p>{activeTier === 'FREE' ? (dbUser?.subscriptionStatus === 'expired' ? 'Your previous plan has expired.' : 'No expiry date') :
              expiryFormatted ? 'Valid until ' + expiryFormatted : 'No expiry date'}</p>
            {monthly && !canReplace(monthly)
              ? <MonthlyControls subscriptionId={monthly.subscriptionId} state={monthly.state} amount={monthly.amount}
                  paidUntil={monthly.paidUntil?.toISOString() ?? null}/>
              : <a className={styles.upgrade} href="/pricing">{activeTier==='FREE'?'Upgrade plan':'Change or renew plan'} <span aria-hidden="true">↗</span></a>}
          </section>
          <section className={styles.usage}>
            <h2>Daily usage</h2>
            <div className={styles.row}><strong>{queriesRemainingToday}</strong> queries left</div>
            <progress value={Math.min(queriesUsedToday,dailyLimit)} max={dailyLimit} aria-label="Queries used today"/>
            <p>{queriesUsedToday} of {dailyLimit} used · {usagePercent}%</p>
            <p>Resets daily at 00:00 UTC</p>
          </section>
          <section className={styles.details}>
            <h2>Profile details</h2>
            <UserProfile name={userName} email={userEmail} avatar={avatarUrl}/>
          </section>
        </div>
      </div>
    </main>
  );
}
