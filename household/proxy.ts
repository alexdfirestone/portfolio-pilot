import { clerkMiddleware } from '@clerk/nextjs/server'
import { NextResponse, type NextRequest, type NextFetchEvent } from 'next/server'

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  const origin = process.env.HOUSEHOLD_ORIGIN
  if (request.nextUrl.pathname === '/api/household/cron') return NextResponse.next()
  if (!origin || !process.env.CLERK_SECRET_KEY || !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)
    return NextResponse.next()
  if (request.headers.get('host') !== new URL(origin).host)
    return NextResponse.redirect(new URL(request.nextUrl.pathname + request.nextUrl.search, origin))
  return clerkMiddleware({ authorizedParties: [origin] })(request, event)
}
export const config = { matcher: ['/', '/household', '/accounts', '/api/household/:path*'] }
