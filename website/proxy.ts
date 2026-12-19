import { sessionName, verifySession, identityClient } from '@/lib/firebaseServer';
import { NextResponse, type NextRequest } from 'next/server';

const createRouteMatcher = (patterns: string[]) => (req: NextRequest) =>
  patterns.some(pattern => req.nextUrl.pathname.startsWith(pattern.replace('(.*)', '')));

const isConsoleRoute = createRouteMatcher(['/console(.*)', '/lexino-owner-panel-x7a91(.*)']);
const isApiRoute = createRouteMatcher(['/api/(.*)', '/api/v1/(.*)']);
const isProtectedRoute = createRouteMatcher([
  '/chat(.*)',
  '/account(.*)',
  '/settings(.*)',
  '/projects(.*)',
  '/files(.*)',
]);

const cspDirectives = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://*.razorpay.com https://lexinoai.firebaseapp.com https://*.googleapis.com https://apis.google.com https://*.lexinoai.in https://lexinoai.in https://va.vercel-scripts.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob:",
  "connect-src 'self' https://api.razorpay.com https://*.razorpay.com https://checkout.razorpay.com https://lexinoai.firebaseapp.com https://*.googleapis.com https://apis.google.com https://*.lexinoai.in https://lexinoai.in https://va.vercel-scripts.com https://vitals.vercel-insights.com",
  "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://*.razorpay.com https://lexinoai.firebaseapp.com https://*.googleapis.com https://apis.google.com https://accounts.google.com https://*.lexinoai.in https://lexinoai.in",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://api.razorpay.com https://checkout.razorpay.com https://lexinoai.firebaseapp.com https://*.googleapis.com https://apis.google.com https://*.lexinoai.in https://lexinoai.in",
];

const cspHeader = cspDirectives.join('; ');

function applySecurityHeaders(res: NextResponse, reqId: string) {
  res.headers.set('Content-Security-Policy', cspHeader);
  res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('X-Frame-Options', 'SAMEORIGIN');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.headers.set('X-DNS-Prefetch-Control', 'on');
  res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com")');
  res.headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.headers.set('Cross-Origin-Resource-Policy', 'same-site');
  res.headers.set('x-request-id', reqId);
  return res;
}

export default async function proxy(req: NextRequest) {
  const reqId = req.headers.get('x-request-id') || crypto.randomUUID();
  const url = req.nextUrl;
  const rawHost = req.headers.get('x-forwarded-host') || req.headers.get('host') || url.hostname;
  const host = rawHost.split(':')[0].toLowerCase();
  const isLexinoDomain = host === 'lexinoai.in' || host.endsWith('.lexinoai.in');


  // =========================================================================
  // 1. APEX DOMAIN: lexinoai.in -> 308 Permanent Redirect to www.lexinoai.in
  // =========================================================================
  if (host === 'lexinoai.in') {
    const destination = new URL(url.pathname + url.search, 'https://www.lexinoai.in');
    return NextResponse.redirect(destination, 308);
  }

  // =========================================================================
  // 2. DOCUMENTATION WEBSITE: docs.lexinoai.in (Public - Zero Login Required)
  // =========================================================================
  if (host === 'docs.lexinoai.in') {
    // Cross-surface redirects
    if (url.pathname.startsWith('/chat') || url.pathname.startsWith('/projects') || url.pathname.startsWith('/files')) {
      return NextResponse.redirect(new URL(url.pathname + url.search, 'https://chat.lexinoai.in'), 307);
    }
    if (url.pathname.startsWith('/login') || url.pathname.startsWith('/sign-in')) {
      return NextResponse.redirect(new URL('/login' + url.search, 'https://www.lexinoai.in'), 307);
    }
    if (url.pathname.startsWith('/signup') || url.pathname.startsWith('/sign-up')) {
      return NextResponse.redirect(new URL('/signup' + url.search, 'https://www.lexinoai.in'), 307);
    }

    // Root '/' on docs domain -> rewrites to '/docs'
    if (url.pathname === '/') {
      const rewriteRes = NextResponse.rewrite(new URL('/docs', req.url));
      return applySecurityHeaders(rewriteRes, reqId);
    }

    const docSlugs = [
      'getting-started',
      'quickstart',
      'chat',
      'projects',
      'files',
      'features',
      'authentication',
      'subscriptions',
      'api',
      'compression',
      'security',
      'faq',
    ];
    const cleanPath = url.pathname.replace(/^\/+/, '');
    if (docSlugs.includes(cleanPath)) {
      const rewriteRes = NextResponse.rewrite(new URL(`/docs/${cleanPath}`, req.url));
      return applySecurityHeaders(rewriteRes, reqId);
    }

    const response = NextResponse.next();
    return applySecurityHeaders(response, reqId);
  }

  // =========================================================================
  // 3. AUTHENTICATION SERVICE: accounts.lexinoai.in (Central Auth)
  // =========================================================================
  const authObj = await verifySession(req.cookies.get(sessionName)?.value);

  if (host === 'accounts.lexinoai.in') {
    // Root '/' on accounts domain:
    if (url.pathname === '/') {
      if (authObj.userId) {
        const rewriteRes = NextResponse.rewrite(new URL('/account', req.url));
        return applySecurityHeaders(rewriteRes, reqId);
      } else {
        const rewriteRes = NextResponse.rewrite(new URL('/login', req.url));
        return applySecurityHeaders(rewriteRes, reqId);
      }
    }

    // If marketing paths requested on accounts domain -> redirect to www.lexinoai.in
    if (url.pathname === '/pricing' || url.pathname === '/help' || url.pathname === '/terms' || url.pathname === '/privacy') {
      return NextResponse.redirect(new URL(url.pathname + url.search, 'https://www.lexinoai.in'), 307);
    }

    // If workspace paths requested on accounts domain -> redirect to chat.lexinoai.in
    if (url.pathname.startsWith('/chat') || url.pathname.startsWith('/projects') || url.pathname.startsWith('/files')) {
      return NextResponse.redirect(new URL(url.pathname + url.search, 'https://chat.lexinoai.in'), 307);
    }

    // If docs requested on accounts domain -> redirect to docs.lexinoai.in
    if (url.pathname.startsWith('/docs')) {
      return NextResponse.redirect(new URL(url.pathname + url.search, 'https://docs.lexinoai.in'), 307);
    }

    // Active session redirect for /login and /signup
    if ((url.pathname.startsWith('/login') || url.pathname.startsWith('/signup')) && authObj.userId) {
      const rawRedirect = url.searchParams.get('redirect_url') || url.searchParams.get('redirectUrl');
      const safeDest = rawRedirect && !rawRedirect.includes('/login') && !rawRedirect.includes('/signup')
        ? rawRedirect
        : 'https://chat.lexinoai.in';
      
      let targetUrl: URL;
      try {
        targetUrl = new URL(safeDest, 'https://chat.lexinoai.in');
        if (!['https://chat.lexinoai.in','https://www.lexinoai.in','https://lexinoai.in','https://accounts.lexinoai.in','https://docs.lexinoai.in'].includes(targetUrl.origin)) targetUrl = new URL('https://chat.lexinoai.in');
      } catch {
        targetUrl = new URL('https://chat.lexinoai.in');
      }
      return applySecurityHeaders(NextResponse.redirect(targetUrl, 307), reqId);
    }

    // Auth endpoints (/login, /signup, /sso-callback, /account, /api/auth) serve directly
    const response = NextResponse.next();
    return applySecurityHeaders(response, reqId);
  }

  // =========================================================================
  // 4. CHAT WEBSITE: chat.lexinoai.in (Dedicated AI Chat & Workspace)
  // =========================================================================
  if (host === 'chat.lexinoai.in') {
    // Direct /sign-in and /sign-up aliases to /login and /signup
    if (url.pathname.startsWith('/sign-in')) {
      const target = url.pathname.replace(/^\/sign-in/, '/login') + url.search;
      return NextResponse.redirect(new URL(target, req.url), 307);
    }
    if (url.pathname.startsWith('/sign-up')) {
      const target = url.pathname.replace(/^\/sign-up/, '/signup') + url.search;
      return NextResponse.redirect(new URL(target, req.url), 307);
    }

    // Active session forward: If already authenticated and visiting /login or /signup on chat domain
    if ((url.pathname.startsWith('/login') || url.pathname.startsWith('/signup')) && authObj.userId) {
      const rawRedirect = url.searchParams.get('redirect_url') || url.searchParams.get('redirectUrl');
      const safeDest = rawRedirect && !rawRedirect.includes('/login') && !rawRedirect.includes('/signup')
        ? rawRedirect
        : '/chat';
      let targetUrl: URL;
      try {
        targetUrl = new URL(safeDest, req.url);
      } catch {
        targetUrl = new URL('/chat', req.url);
      }
      return applySecurityHeaders(NextResponse.redirect(targetUrl, 307), reqId);
    }

    // If marketing paths requested on chat domain -> redirect to www.lexinoai.in
    if (url.pathname === '/pricing' || url.pathname === '/help' || url.pathname === '/terms' || url.pathname === '/privacy') {
      return NextResponse.redirect(new URL(url.pathname + url.search, 'https://www.lexinoai.in'), 307);
    }

    // If docs requested on chat domain -> redirect to docs.lexinoai.in
    if (url.pathname.startsWith('/docs')) {
      return NextResponse.redirect(new URL(url.pathname + url.search, 'https://docs.lexinoai.in'), 307);
    }

    // Role-gated admin console (/console/*): Strict 404 for unauthorized visitors
    if (isConsoleRoute(req)) {
      if (!authObj.userId) {
        const notFoundRes = NextResponse.rewrite(new URL('/_not-found', req.url), { status: 404 });
        notFoundRes.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
        notFoundRes.headers.set('Cache-Control', 'no-store, max-age=0');
        return applySecurityHeaders(notFoundRes, reqId);
      }

      try {
        const client = await identityClient();
        const user = await client.users.getUser(authObj.userId);
        const role = user.publicMetadata?.role;
        if (role !== 'OWNER' && role !== 'ADMIN') {
          const notFoundRes = NextResponse.rewrite(new URL('/_not-found', req.url), { status: 404 });
          notFoundRes.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
          notFoundRes.headers.set('Cache-Control', 'no-store, max-age=0');
          return applySecurityHeaders(notFoundRes, reqId);
        }
      } catch (err) {
        console.error('Error verifying admin role in middleware:', err);
        const notFoundRes = NextResponse.rewrite(new URL('/_not-found', req.url), { status: 404 });
        notFoundRes.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
        notFoundRes.headers.set('Cache-Control', 'no-store, max-age=0');
        return applySecurityHeaders(notFoundRes, reqId);
      }
    }

    // Enforce authentication on chat workspace routes
    const isWorkspacePath = url.pathname === '/' || isProtectedRoute(req);
    if (isWorkspacePath) {
      if (!authObj.userId) {
        const cleanSearch = new URLSearchParams(url.search);
        cleanSearch.delete('redirect_url');
        cleanSearch.delete('redirectUrl');
        const searchStr = cleanSearch.toString() ? `?${cleanSearch.toString()}` : '';
        const targetReturn = url.pathname === '/' ? '/chat' : `${url.pathname}${searchStr}`;
        const loginUrl = new URL(`/login?redirect_url=${encodeURIComponent(targetReturn)}`, req.url);
        return NextResponse.redirect(loginUrl, 307);
      }

      // When authenticated on root '/' of chat domain -> rewrite to '/chat'
      if (url.pathname === '/') {
        const rewriteRes = NextResponse.rewrite(new URL('/chat', req.url));
        return applySecurityHeaders(rewriteRes, reqId);
      }
    }

    const response = NextResponse.next();
    if (isApiRoute(req) || isConsoleRoute(req)) {
      response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
    return applySecurityHeaders(response, reqId);
  }

  // =========================================================================
  // 5. MAIN WEBSITE: www.lexinoai.in
  // =========================================================================
  if (host === 'www.lexinoai.in') {
    // If docs requested on www -> redirect to docs.lexinoai.in
    if (url.pathname.startsWith('/docs')) {
      const subpath = url.pathname.replace(/^\/docs/, '');
      return NextResponse.redirect(new URL(subpath ? `/docs${subpath}${url.search}` : `/docs${url.search}`, 'https://docs.lexinoai.in'), 307);
    }

    // If chat or workspace requested on www -> redirect to chat.lexinoai.in
    if (url.pathname.startsWith('/chat') || url.pathname.startsWith('/projects') || url.pathname.startsWith('/files') || url.pathname.startsWith('/console')) {
      return NextResponse.redirect(new URL(url.pathname + url.search, 'https://chat.lexinoai.in'), 307);
    }

    // Direct /sign-in and /sign-up aliases to /login and /signup
    if (url.pathname.startsWith('/sign-in')) {
      const target = url.pathname.replace(/^\/sign-in/, '/login') + url.search;
      return NextResponse.redirect(new URL(target, req.url), 307);
    }
    if (url.pathname.startsWith('/sign-up')) {
      const target = url.pathname.replace(/^\/sign-up/, '/signup') + url.search;
      return NextResponse.redirect(new URL(target, req.url), 307);
    }

    // Active session forward: If already authenticated and visiting /login or /signup
    if ((url.pathname.startsWith('/login') || url.pathname.startsWith('/signup')) && authObj.userId) {
      const rawRedirect = url.searchParams.get('redirect_url') || url.searchParams.get('redirectUrl');
      const safeDest = rawRedirect && !rawRedirect.includes('/login') && !rawRedirect.includes('/signup')
        ? rawRedirect
        : 'https://chat.lexinoai.in';
      let targetUrl: URL;
      try {
        targetUrl = new URL(safeDest, 'https://chat.lexinoai.in');
        if (!['https://chat.lexinoai.in','https://www.lexinoai.in','https://lexinoai.in','https://accounts.lexinoai.in','https://docs.lexinoai.in'].includes(targetUrl.origin)) targetUrl = new URL('https://chat.lexinoai.in');
      } catch {
        targetUrl = new URL('https://chat.lexinoai.in');
      }
      return applySecurityHeaders(NextResponse.redirect(targetUrl, 307), reqId);
    }

    // Marketing pages (/, /pricing, /help, /terms, /privacy) serve directly
    const response = NextResponse.next();
    return applySecurityHeaders(response, reqId);
  }

  // =========================================================================
  // 6. LOCAL DEVELOPMENT & PREVIEW FALLBACK (localhost, 127.0.0.1, *.vercel.app)
  // =========================================================================
  if (!isLexinoDomain) {
    if (isConsoleRoute(req)) {
      if (!authObj.userId) {
        const notFoundRes = NextResponse.rewrite(new URL('/_not-found', req.url), { status: 404 });
        return applySecurityHeaders(notFoundRes, reqId);
      }
      try {
        const client = await identityClient();
        const user = await client.users.getUser(authObj.userId);
        const role = user.publicMetadata?.role;
        if (role !== 'OWNER' && role !== 'ADMIN') {
          const notFoundRes = NextResponse.rewrite(new URL('/_not-found', req.url), { status: 404 });
          return applySecurityHeaders(notFoundRes, reqId);
        }
      } catch {
        const notFoundRes = NextResponse.rewrite(new URL('/_not-found', req.url), { status: 404 });
        return applySecurityHeaders(notFoundRes, reqId);
      }
    } else if (isProtectedRoute(req)) {
      if (!authObj.userId) {
        return NextResponse.redirect(new URL('/login', req.url));
      }
    }

    // Local dev: forward logged-in users from /login or /signup to /chat
    if ((url.pathname.startsWith('/login') || url.pathname.startsWith('/signup')) && authObj.userId) {
      const rawRedirect = url.searchParams.get('redirect_url') || url.searchParams.get('redirectUrl');
      const safeDest = rawRedirect && !rawRedirect.includes('/login') && !rawRedirect.includes('/signup')
        ? rawRedirect
        : '/chat';
      const target = new URL(safeDest, req.url);
      return NextResponse.redirect(target.origin === url.origin ? target : new URL('/chat',req.url), 307);
    }

    const response = NextResponse.next();
    if (isApiRoute(req) || isConsoleRoute(req)) {
      response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
    return applySecurityHeaders(response, reqId);
  }

  // Default fallback
  const response = NextResponse.next();
  return applySecurityHeaders(response, reqId);
}

export const config = {
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',

  ],
};
