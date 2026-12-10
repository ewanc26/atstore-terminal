import { AtprotoError } from '../review/error.js'
import { getJson, postJson, uploadBlob, type BlobRef, type PdsTransport } from '../review/pds.js'
import { resolveIdentity, type IdentityDeps } from './identity.js'
import type { PasswordSessionStore, StoredPasswordSession } from './store.js'

interface SessionResponse {
  did: string
  handle?: string
  accessJwt: string
  refreshJwt: string
}

/**
 * Sign in with an app password on the account's own PDS. The password is sent
 * once, to `createSession`, and then forgotten; only the tokens are returned.
 */
export async function createPasswordSession(
  identifier: string,
  appPassword: string,
  deps: IdentityDeps = {},
): Promise<StoredPasswordSession> {
  const identity = await resolveIdentity(identifier, deps)
  const session = await postJson<SessionResponse>(
    identity.pds,
    'com.atproto.server.createSession',
    { identifier: identity.handle ?? identity.did, password: appPassword },
  )
  if (!session.accessJwt || !session.refreshJwt || !session.did) {
    throw new Error('The PDS session response did not include tokens and a DID.')
  }
  if (session.did !== identity.did) {
    throw new Error(`The PDS signed in ${session.did}, not ${identity.did}.`)
  }
  return {
    version: 1,
    did: session.did,
    handle: session.handle ?? identity.handle,
    pds: identity.pds,
    accessJwt: session.accessJwt,
    refreshJwt: session.refreshJwt,
  }
}

/** Swap the refresh token for new tokens and save them. */
export async function refreshPasswordSession(
  session: StoredPasswordSession,
  store: PasswordSessionStore,
): Promise<StoredPasswordSession> {
  let fresh: SessionResponse
  try {
    fresh = await postJson<SessionResponse>(
      session.pds,
      'com.atproto.server.refreshSession',
      undefined,
      session.refreshJwt,
    )
  } catch (error) {
    if (!isExpiredToken(error)) throw error
    throw new Error(
      `The app-password session has expired. Run \`atstore login ${session.handle ?? session.did} --app-password\` again.`,
    )
  }
  if (!fresh.accessJwt || !fresh.refreshJwt) {
    throw new Error('The PDS did not return new tokens. Run `atstore login` again.')
  }
  const next: StoredPasswordSession = {
    ...session,
    handle: fresh.handle ?? session.handle,
    accessJwt: fresh.accessJwt,
    refreshJwt: fresh.refreshJwt,
  }
  await store.set(next)
  return next
}

/** Best-effort server-side sign-out; the caller removes the local file either way. */
export async function deletePasswordSession(session: StoredPasswordSession): Promise<boolean> {
  try {
    await postJson(session.pds, 'com.atproto.server.deleteSession', undefined, session.refreshJwt)
    return true
  } catch {
    return false
  }
}

/**
 * A transport for a stored app-password session. When the access token has
 * expired it refreshes once, saves the new tokens and retries the request.
 */
export function storedPasswordTransport(
  initial: StoredPasswordSession,
  store: PasswordSessionStore,
  request: {
    post: <T>(pds: string, nsid: string, body: unknown, token: string) => Promise<T>
    get: <T>(pds: string, nsid: string, params: Record<string, string>, token: string) => Promise<T>
    upload: (
      pds: string,
      bytes: Uint8Array<ArrayBuffer>,
      mimeType: string,
      token: string,
    ) => Promise<BlobRef>
  } = { post: postJson, get: getJson, upload: uploadBlob },
): PdsTransport {
  let session = initial

  const withRefresh = async <T>(call: (pds: string, token: string) => Promise<T>): Promise<T> => {
    try {
      return await call(session.pds, session.accessJwt)
    } catch (error) {
      if (!isExpiredToken(error)) throw error
      session = await refreshPasswordSession(session, store)
      return call(session.pds, session.accessJwt)
    }
  }

  return {
    post: <T>(nsid: string, body: unknown) =>
      withRefresh<T>((pds, token) => request.post<T>(pds, nsid, body, token)),
    get: <T>(nsid: string, params: Record<string, string>) =>
      withRefresh<T>((pds, token) => request.get<T>(pds, nsid, params, token)),
    uploadBlob: (bytes: Uint8Array<ArrayBuffer>, mimeType: string) =>
      withRefresh((pds, token) => request.upload(pds, bytes, mimeType, token)),
  }
}

export function isExpiredToken(error: unknown): boolean {
  return (
    error instanceof AtprotoError &&
    (error.code === 'ExpiredToken' || (error.status === 401 && error.code !== 'AuthMissing'))
  )
}
