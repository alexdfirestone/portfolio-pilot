import { after } from 'next/server'
import { hostedRequest } from '../../../src/hosted'
import { configured, identity } from '../../../src/clerk'

export const maxDuration = 300
function handle(request: Request) {
  return hostedRequest(request, async () => (configured() ? identity() : null), after)
}
export { handle as GET, handle as POST }
