import type { Member, Product } from '../../src/household/plaid'
import { request } from '../api'

type Selection = { name: string; mask?: string | null; type: string; subtype?: string | null }
type Flow = {
  token: string
  product: Product
  excludeNew?: boolean
  includeActivity?: boolean
  id?: string
  member: Member
}
type Handler = { open(): void; destroy(): void }
type Link = {
  create(options: {
    token: string
    receivedRedirectUri?: string
    onSuccess: (
      token: string,
      metadata: { institution?: { name: string; institution_id: string }; accounts?: Selection[] },
    ) => void
    onExit: (error: unknown) => void
  }): Handler
}

const storageKey = 'household-plaid-flow'
async function script() {
  const browser = window as Window & { Plaid?: Link }
  if (!browser.Plaid)
    await new Promise<void>((resolve, reject) => {
      const sdk = document.createElement('script')
      sdk.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js'
      sdk.onload = () => resolve()
      sdk.onerror = () => reject(Error('Could not load Plaid.'))
      document.head.append(sdk)
    })
  if (!browser.Plaid) throw Error('Could not load Plaid.')
  return browser.Plaid
}

export async function link(
  member: Member,
  start?: { product: Product; excludeNew?: boolean; includeActivity?: boolean; id?: string },
) {
  const sdk = await script()
  let flow: Flow
  if (start) {
    const { link_token } = await request<{ link_token: string }>(
      'household/' + (start.id ? 'repair' : 'link'),
      start,
    )
    flow = { ...start, member, token: link_token }
    sessionStorage.setItem(storageKey, JSON.stringify(flow))
  } else {
    flow = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
    if (!flow || flow.member !== member)
      throw Error('Return to the original browser to finish linking.')
  }
  const redirect = start ? undefined : location.href
  if (redirect) history.replaceState(null, '', '/accounts')
  try {
    const result = await new Promise<{
      publicToken: string
      institution: string
      institutionId?: string
      selected?: Selection[]
    } | null>((resolve, reject) => {
      const handler = sdk.create({
        token: flow.token,
        receivedRedirectUri: redirect,
        onSuccess(publicToken, metadata) {
          resolve({
            publicToken,
            institution: metadata.institution?.name || 'Institution',
            institutionId: metadata.institution?.institution_id,
            selected: metadata.accounts?.map(({ name, mask, type, subtype }) => ({
              name,
              mask,
              type,
              subtype,
            })),
          })
          handler.destroy()
        },
        onExit(error) {
          if (error) reject(Error('Connection interrupted.'))
          else resolve(null)
          handler.destroy()
        },
      })
      handler.open()
    })
    if (!result) return
    if (flow.id) await request('household/sync', { id: flow.id })
    else
      await request('household/exchange', {
        ...result,
        product: flow.product,
        excludeNew: flow.excludeNew,
        includeActivity: flow.includeActivity,
      })
  } finally {
    sessionStorage.removeItem(storageKey)
  }
}
