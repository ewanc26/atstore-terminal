import { resolveTxt } from 'node:dns/promises'

const PLC_DIRECTORY = 'https://plc.directory'
const TIMEOUT_MS = 10_000

export interface ResolvedIdentity {
  did: string
  handle?: string
  pds: string
}

export interface IdentityDeps {
  fetch?: typeof fetch
  resolveTxt?: (hostname: string) => Promise<string[][]>
}

/**
 * Find an account's DID and PDS from a handle or DID, the way an AT Protocol
 * client would: DNS or the well-known file for the handle, then the DID
 * document for the PDS. Works for bsky.social and self-hosted servers alike.
 */
export async function resolveIdentity(
  identifier: string,
  deps: IdentityDeps = {},
): Promise<ResolvedIdentity> {
  const doFetch = deps.fetch ?? fetch
  const input = identifier.trim().replace(/^@/, '')
  const handle = input.startsWith('did:') ? undefined : input.toLowerCase()
  const did = handle ? await resolveHandle(handle, doFetch, deps.resolveTxt ?? resolveTxt) : input

  const document = await fetchJson(doFetch, didDocumentUrl(did))
  const pds = pdsFromDocument(document)
  if (!pds) throw new Error(`${did} has no PDS in its DID document.`)
  return { did, handle, pds }
}

async function resolveHandle(
  handle: string,
  doFetch: typeof fetch,
  txt: (hostname: string) => Promise<string[][]>,
): Promise<string> {
  try {
    for (const record of await txt(`_atproto.${handle}`)) {
      const value = record.join('')
      if (value.startsWith('did=did:')) return value.slice(4)
    }
  } catch {
    // No DNS record; try the well-known file.
  }

  try {
    const response = await doFetch(`https://${handle}/.well-known/atproto-did`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = (await response.text()).trim()
    if (response.ok && text.startsWith('did:')) return text
  } catch {
    // Fall through to the error below.
  }
  throw new Error(`Could not resolve the handle ${handle}.`)
}

export function didDocumentUrl(did: string): string {
  if (did.startsWith('did:plc:')) return `${PLC_DIRECTORY}/${did}`
  if (did.startsWith('did:web:')) {
    const host = decodeURIComponent(did.slice('did:web:'.length))
    if (host.includes(':') && !/^[^:]+:\d+$/.test(host)) {
      throw new Error(`did:web DIDs with paths are not supported: ${did}`)
    }
    return `https://${host}/.well-known/did.json`
  }
  throw new Error(`Unsupported DID method: ${did}`)
}

export function pdsFromDocument(document: unknown): string | undefined {
  const services = (document as { service?: unknown })?.service
  if (!Array.isArray(services)) return undefined
  for (const service of services as { id?: unknown; type?: unknown; serviceEndpoint?: unknown }[]) {
    if (
      typeof service.id === 'string' &&
      service.id.endsWith('#atproto_pds') &&
      service.type === 'AtprotoPersonalDataServer' &&
      typeof service.serviceEndpoint === 'string'
    ) {
      return service.serviceEndpoint.replace(/\/+$/, '')
    }
  }
  return undefined
}

async function fetchJson(doFetch: typeof fetch, url: string): Promise<unknown> {
  const response = await doFetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) throw new Error(`Could not fetch ${url} (HTTP ${response.status}).`)
  return response.json()
}
