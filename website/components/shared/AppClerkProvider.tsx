import { ClerkProvider } from '@clerk/nextjs';
import { headers } from 'next/headers';

/**
 * Clerk configuration for routes that require authentication.
 * Configured with direct paths to Lexino AI's custom 3D cyberpunk auth UI
 * (/login and /signup), with cross-subdomain sessions shared across *.lexinoai.in.
 */
export async function AppClerkProvider({ children }: { children: React.ReactNode }) {
  let isLexino = false;
  try {
    const h = await headers();
    const host = (h.get('x-forwarded-host') || h.get('host') || '').split(':')[0].toLowerCase();
    isLexino = host === 'lexinoai.in' || host.endsWith('.lexinoai.in');
  } catch {}

  return (
    <ClerkProvider
      publishableKey={process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY}
      domain={isLexino ? 'lexinoai.in' : undefined}
      signInUrl="/login"
      signUpUrl="/signup"
      signInFallbackRedirectUrl="/chat"
      signUpFallbackRedirectUrl="/chat"
      allowedRedirectOrigins={[
        'https://chat.lexinoai.in',
        'https://www.lexinoai.in',
        'https://docs.lexinoai.in',
      ]}
    >
      {children}
    </ClerkProvider>
  );
}
