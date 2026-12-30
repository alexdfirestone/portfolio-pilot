import { clerkMiddleware } from '@clerk/nextjs/server'
import { NextResponse, type NextRequest, type NextFetchEvent } from 'next/server'
import { usesClerk } from '../src/household/access'

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  if (!usesClerk() || request.nextUrl.pathname === '/api/household/cron') return NextResponse.next()
  if (
    !process.env.PILOT_WEB_ORIGIN ||
    !process.env.CLERK_SECRET_KEY ||
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
  )
    return new NextResponse('Household sign-in is not configured.', { status: 503 })
  return clerkMiddleware({ authorizedParties: [process.env.PILOT_WEB_ORIGIN] })(request, event)
}
export const config = { matcher: ['/household', '/accounts', '/api/household/:path*'] }
