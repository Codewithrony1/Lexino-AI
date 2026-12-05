import type { Metadata } from 'next';
import { auth, currentUser } from '@clerk/nextjs/server';
import { redirect } from 'next/navigation';
import { ChatUserButtonMount } from '@/components/chat/ChatUserButtonMount';
import { ClientScriptLoader } from '@/components/shared/ClientScriptLoader';
import { prisma } from '@/lib/prisma';
import { STATIC_CHAT_HTML } from '@/lib/staticChatHtml';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Workspace & AI Chatbot Dashboard',
  description: 'Your intelligent thinking space on Lexino AI. Prepare for exams, code, and automate tasks.',
  robots: {
    index: false,
    follow: false,
  },
};

function getLegacyChatBody() {
  return STATIC_CHAT_HTML;
}

export default async function ChatPage() {
  let authResult: any = null;
  try {
    authResult = await auth();
  } catch {
    authResult = null;
  }
  
  if (!authResult?.userId) {
    redirect('/login?redirect_url=/chat');
  }
  
  let userData = {
    id: '',
    name: 'User',
    email: '',
    imageUrl: '',
    tier: 'FREE',
    subscriptionStatus: 'inactive' as string,
    subscriptionExpiresAt: null as string | null,
    preferences: {} as Record<string, any>,
    limit: 50,
    cooldownUntil: null as string | null,
    messageCountToday: 0
  };
  
  try {
    const user = await currentUser();
    if (user) {
      const email = user.emailAddresses[0]?.emailAddress || '';
      const name = `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.username || 'User';
      const avatarUrl = user.imageUrl;
      
      let dbUser: any = null;
      let effectiveTier = (user.publicMetadata?.tier as string) || 'FREE';
      let subscriptionExpiresAtStr: string | null = (user.publicMetadata?.subscriptionExpiresAt as string) || null;
      let subscriptionStatus = (user.publicMetadata?.subscriptionStatus as string) || (effectiveTier !== 'FREE' ? 'active' : 'inactive');

      if (process.env.DATABASE_URL) {
        try {
          const { syncCanonicalUser } = await import('@/lib/userAccount');
          dbUser = await syncCanonicalUser({
            id: user.id,
            email,
            name,
            avatarUrl,
            tier: effectiveTier,
            subscriptionStatus,
            subscriptionExpiresAt: subscriptionExpiresAtStr,
          });

          if (dbUser) {
            const { evaluateSubscription } = await import('@/lib/subscription');
            const subInfo = evaluateSubscription(dbUser);
            effectiveTier = subInfo.tier;
            subscriptionStatus = subInfo.status;
            subscriptionExpiresAtStr = subInfo.expiresAt ? subInfo.expiresAt.toISOString() : null;

            if (subInfo.isExpired && dbUser.tier !== 'FREE') {
              try {
                await prisma.user.update({
                  where: { id: user.id },
                  data: {
                    tier: 'FREE',
                    subscriptionStatus: 'expired',
                  },
                });
              } catch (_) {}
            }
          }
        } catch (err) {
          console.error('Error auto-syncing canonical user on page load:', err);
        }
      }
      
      userData = {
        id: user.id,
        name,
        email,
        imageUrl: avatarUrl,
        tier: effectiveTier,
        subscriptionStatus,
        subscriptionExpiresAt: subscriptionExpiresAtStr,
        preferences: (dbUser?.preferences as Record<string, any>) || {},
        limit: effectiveTier === 'PRO' ? 1500 : (effectiveTier === 'STUDENT' ? 300 : 50),
        cooldownUntil: dbUser?.cooldownUntil ? dbUser.cooldownUntil.toISOString() : null,
        messageCountToday: dbUser?.messageCountToday || 0,
      };
    }
  } catch (err) {
    console.error('Error loading currentUser in ChatPage:', err);
  }

  const chatMarkup = getLegacyChatBody();

  return (
    <>
      <link rel="stylesheet" href="/style.css" />
      <style>{`
        #lexino-chat .chat-header {
          background: var(--bg-primary);
          border-bottom: 1px solid var(--border-color);
          box-shadow: none;
        }

        #lexino-chat .empty-state h2 {
          font: 650 clamp(2.75rem, 7vw, 4.75rem)/1.05 system-ui, sans-serif;
          letter-spacing: -0.05em;
          color: var(--text-primary);
          background: none;
          -webkit-text-fill-color: currentColor;
          text-shadow: none;
        }

        #lexino-chat {
          --wordmark-accent: #71dfb5;
          --sidebar-radius: 28px;
        }
        body[data-theme="light"] #lexino-chat { --wordmark-accent: #08664c; }

        #lexino-chat :is(.header-logo, .empty-state h2:has(.logo-x)) {
          font-family: system-ui, sans-serif;
          font-weight: 750;
          letter-spacing: -0.055em;
          line-height: 1.15;
          white-space: nowrap;
          color: var(--text-primary);
          -webkit-text-fill-color: currentColor;
          background: none;
          animation: none;
          filter: none;
          text-shadow: none;
        }
        #lexino-chat .header-logo {
          font-size: clamp(1.125rem, 2vw, 1.55rem);
        }
        #lexino-chat .empty-state h2:has(.logo-x) {
          font-size: clamp(2.6rem, 6vw, 4.25rem);
        }
        #lexino-chat .logo-x,
        #lexino-chat .logo-sup {
          color: var(--wordmark-accent) !important;
          -webkit-text-fill-color: currentColor !important;
          background: none;
        }
        #lexino-chat .logo-x {
          margin-inline: 0.02em;
          transform: skewX(-6deg);
        }
        #lexino-chat .logo-sup {
          display: inline-block;
          top: auto;
          vertical-align: 0.37em;
          margin-inline-start: 0.38em;
          padding: 0.2em 0.4em;
          font-size: max(0.38em, 10px);
          font-weight: 700;
          line-height: 1;
          letter-spacing: 0.035em;
          border: 1px solid currentColor;
          border-radius: 0.55em;
        }

        #lexino-chat .sidebar {
          border: 1px solid var(--border-color);
          border-radius: var(--sidebar-radius);
          background-clip: padding-box;
        }
        #lexino-chat .collapsed-rail { border-radius: inherit; }
        #lexino-chat .sidebar-header { border-radius: var(--sidebar-radius) var(--sidebar-radius) 0 0; }
        #lexino-chat .sidebar-footer { border-radius: 0 0 var(--sidebar-radius) var(--sidebar-radius); }

        @media (min-width: 769px) {
          #lexino-chat .sidebar { margin: 8px 0 8px 8px; }
        }
        @media (max-width: 768px) {
          #lexino-chat .sidebar { border-radius: 0 var(--sidebar-radius) var(--sidebar-radius) 0; }
          #lexino-chat .header-center { padding-left: 0 !important; gap: 8px !important; }
        }

        #lexino-chat :is(.new-chat-btn, .search-input, .model-selector-btn, .temp-chat-btn, .theme-filter-btn) {
          border-radius: 999px;
        }
        #lexino-chat :is(.rail-btn, .composer-icon-btn, .composer-send-btn, .action-btn, .mobile-header-btn) {
          border-radius: 50%;
        }
        #lexino-chat :is(.settings-content, .model-menu, .chat-context-menu, .mobile-header-menu, .sidebar-account-menu, .hub-control-card) {
          border-radius: 1.25rem;
        }
        #lexino-chat .message.user .message-content {
          border-radius: 1.35rem 1.35rem 0.75rem 1.35rem !important;
        }
        #lexino-chat .input-wrapper .ai-composer { border-radius: 1.75rem; }

        #lexino-chat .suggestion-chips {
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          gap: 0.5rem;
        }

        #lexino-chat .chip,
        #lexino-chat .ai-composer {
          color: var(--text-primary);
          background: var(--bg-secondary);
          border: 1px solid var(--border-color);
          box-shadow: none;
        }

        #lexino-chat .chip { border-radius: 999px; }
        #lexino-chat .ai-composer button:focus-visible {
          outline: 2px solid var(--text-primary);
          outline-offset: 2px;
        }

        #lexino-chat .message-input { caret-color: currentColor; }
        #lexino-chat .message-content pre {
          max-width: 100%;
          overflow-x: auto;
        }
        #lexino-chat .message-content img { max-width: 100%; height: auto; }
        #lexino-chat .message-content table {
          display: block;
          max-width: 100%;
          overflow-x: auto;
        }
        @media (max-width: 480px) {
          #lexino-chat .composer-input-row { gap: 0.375rem; }
          #lexino-chat .message-input { font-size: max(16px, 1rem); }
          #lexino-chat .chip { max-width: 100%; white-space: normal; }
        }

        @media (pointer: coarse) {
          #lexino-chat .composer-icon-btn,
          #lexino-chat .composer-send-btn { min-height: 44px; min-width: 44px; }
        }
        #lexino-chat .input-wrapper { width: min(100%, 48rem); }
        #lexino-chat .ai-composer { border-radius: 1.5rem; }
        #lexino-chat .ai-composer:focus-within { border-color: var(--text-secondary); }

        @media (min-width: 1024px) and (min-height: 640px) {
          #lexino-chat .chat-container:has(#chatMessages > #emptyState:only-child:not(.timetable-lai-empty):not([hidden])) .chat-messages {
            flex: 0 1 auto;
            margin-top: auto;
            padding-bottom: 0.75rem;
          }

          #lexino-chat .chat-container:has(#chatMessages > #emptyState:only-child:not(.timetable-lai-empty):not([hidden])) .input-area {
            margin-bottom: auto;
          }
        }
      `}</style>
      <div id="lexino-chat" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: chatMarkup }} />
      <script
        id="clerk-user-data"
        type="application/json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(userData) }}
      />
      <div
        id="nextjs-user-data"
        style={{ display: 'none' }}
        data-user={JSON.stringify(userData)}
      />
      <ChatUserButtonMount />
      <ClientScriptLoader
        scripts={[
          'https://cdn.jsdelivr.net/npm/marked/marked.min.js',
          'https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.0.9/purify.min.js',
          '/api.js',
          '/script.js',
        ]}
      />
    </>
  );
}
