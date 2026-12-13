import { type NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/middleware';

// Next 16's "proxy" convention (formerly middleware.ts). Runs on every matched
// request to refresh the Supabase session cookie and gate unauthenticated users.
export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static, _next/image (build assets)
     * - favicon.ico and common image files
     * - /api/* (the poller guards itself with CRON_SECRET; no user session)
     * - sw.js, manifest.webmanifest, icon, apple-icon (public; fetched without a
     *   session by the browser for push/PWA)
     */
    '/((?!_next/static|_next/image|favicon.ico|api|sw\\.js|manifest\\.webmanifest|icon|apple-icon|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
