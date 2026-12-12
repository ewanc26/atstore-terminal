import type { AuthorizedPdsSession } from './options.js'
import { AtprotoError } from './error.js'

const TIMEOUT_MS = 15_000
const UPLOAD_TIMEOUT_MS = 120_000

/** Minimal transport used by review publishing, implemented by both auth paths. */
export interface PdsTransport {
  post<T>(nsid: string, body: unknown): Promise<T>
  get<T>(nsid: string, params: Record<string, string>): Promise<T>
  /** `com.atproto.repo.uploadBlob`: send raw bytes, get back a blob ref. */
  uploadBlob(bytes: Uint8Array<ArrayBuffer>, mimeType: string): Promise<BlobRef>
}

/** A blob reference as stored in a record. */
export interface BlobRef {
  $type: 'blob'
  ref: { $link: string }
  mimeType: string
  size: number
}

export function pdsUrl(pds: string, nsid: string): string {
  return `${pds.replace(/\/+$/, '')}/xrpc/${nsid}`
}

export function passwordTransport(pds: string, token: string): PdsTransport {
  return {
    post: <T>(nsid: string, body: unknown) => postJson<T>(pds, nsid, body, token),
    get: <T>(nsid: string, params: Record<string, string>) => getJson<T>(pds, nsid, params, token),
    uploadBlob: (bytes: Uint8Array<ArrayBuffer>, mimeType: string) =>
      uploadBlob(pds, bytes, mimeType, token),
  }
}

/** OAuth access tokens require a fresh DPoP proof on every request. */
export function oauthTransport(session: AuthorizedPdsSession): PdsTransport {
  const send = async <T>(pathname: string, init: RequestInit): Promise<T> =>
    parseResponse<T>(await session.fetchHandler(pathname, init))

  return {
    post: <T>(nsid: string, body: unknown) =>
      send<T>(`/xrpc/${nsid}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    get: <T>(nsid: string, params: Record<string, string>) => {
      const query = new URLSearchParams(params)
      const suffix = query.size ? `?${query.toString()}` : ''
      return send<T>(`/xrpc/${nsid}${suffix}`, { headers: { accept: 'application/json' } })
    },
    uploadBlob: async (bytes: Uint8Array<ArrayBuffer>, mimeType: string) =>
      blobFrom(
        await send<{ blob?: BlobRef }>('/xrpc/com.atproto.repo.uploadBlob', {
          method: 'POST',
          headers: { 'content-type': mimeType },
          body: bytes,
        }),
      ),
  }
}

export async function uploadBlob(
  pds: string,
  bytes: Uint8Array<ArrayBuffer>,
  mimeType: string,
  token: string,
): Promise<BlobRef> {
  const response = await fetch(pdsUrl(pds, 'com.atproto.repo.uploadBlob'), {
    method: 'POST',
    headers: { 'content-type': mimeType, authorization: `Bearer ${token}` },
    body: bytes,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  })
  return blobFrom(await parseResponse<{ blob?: BlobRef }>(response))
}

function blobFrom(response: { blob?: BlobRef }): BlobRef {
  const blob = response.blob
  if (!blob?.ref?.$link) throw new Error('The PDS did not return a blob reference.')
  return blob
}

export async function postJson<T>(
  pds: string,
  nsid: string,
  body: unknown,
  token?: string,
): Promise<T> {
  const response = await fetch(pdsUrl(pds, nsid), {
    method: 'POST',
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  return parseResponse<T>(response)
}

export async function getJson<T>(
  pds: string,
  nsid: string,
  params: Record<string, string>,
  token?: string,
): Promise<T> {
  const url = new URL(pdsUrl(pds, nsid))
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)

  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  return parseResponse<T>(response)
}

async function parseResponse<T>(response: Response): Promise<T> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = undefined
  }

  if (!response.ok) {
    const record = isRecord(body) ? body : {}
    const code = typeof record.error === 'string' ? record.error : undefined
    const message =
      typeof record.message === 'string' ? record.message : `PDS returned ${response.status}`
    throw new AtprotoError(message, response.status, code)
  }

  return body as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
