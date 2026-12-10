import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { FileOAuthStore } from '../oauth/index.js'
import {
  createPasswordSession,
  didDocumentUrl,
  isExpiredToken,
  pdsFromDocument,
  PasswordSessionStore,
  resolveIdentity,
  storedPasswordTransport,
  type StoredPasswordSession,
} from '../password/index.js'
import { AtprotoError, resolveReviewAuth } from '../review/index.js'

const did = 'did:plc:abc123'
const pds = 'https://pds.example'
const didDocument = {
  id: did,
  service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: `${pds}/` }],
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

async function tempStore(): Promise<{ store: PasswordSessionStore; cleanup: () => Promise<void> }> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'atstore-app-password-'))
  return {
    store: new PasswordSessionStore(path.join(directory, 'app-password-session.json')),
    cleanup: () => fs.rm(directory, { recursive: true, force: true }),
  }
}

function storedSession(overrides: Partial<StoredPasswordSession> = {}): StoredPasswordSession {
  return {
    version: 1,
    did,
    handle: 'you.example',
    pds,
    accessJwt: 'access-1',
    refreshJwt: 'refresh-1',
    ...overrides,
  }
}

test('identity resolves a handle through DNS and the PLC directory', async () => {
  const urls: string[] = []
  const identity = await resolveIdentity('@You.Example', {
    resolveTxt: async (hostname) => {
      assert.equal(hostname, '_atproto.you.example')
      return [['did=', did]]
    },
    fetch: (async (url: string) => {
      urls.push(url)
      return jsonResponse(didDocument)
    }) as typeof fetch,
  })

  assert.deepEqual(identity, { did, handle: 'you.example', pds })
  assert.deepEqual(urls, [`https://plc.directory/${did}`])
})

test('identity falls back to the well-known file when DNS has no record', async () => {
  const identity = await resolveIdentity('you.example', {
    resolveTxt: async () => {
      throw new Error('ENODATA')
    },
    fetch: (async (url: string) =>
      url === 'https://you.example/.well-known/atproto-did'
        ? new Response(`${did}\n`)
        : jsonResponse(didDocument)) as typeof fetch,
  })

  assert.equal(identity.did, did)
  assert.equal(identity.pds, pds)
})

test('identity reports a handle that resolves nowhere', async () => {
  await assert.rejects(
    () =>
      resolveIdentity('nobody.example', {
        resolveTxt: async () => [],
        fetch: (async () => new Response('not found', { status: 404 })) as typeof fetch,
      }),
    /Could not resolve the handle nobody\.example/,
  )
})

test('DID document helpers find the PDS for plc and web DIDs', () => {
  assert.equal(didDocumentUrl('did:web:example.com'), 'https://example.com/.well-known/did.json')
  assert.equal(
    didDocumentUrl('did:web:localhost%3A2583'),
    'https://localhost:2583/.well-known/did.json',
  )
  assert.throws(() => didDocumentUrl('did:key:z6Mk'), /Unsupported DID method/)
  assert.equal(pdsFromDocument(didDocument), pds)
  assert.equal(
    pdsFromDocument({ service: [{ id: '#other', type: 'X', serviceEndpoint: 'x' }] }),
    undefined,
  )
  assert.equal(pdsFromDocument(null), undefined)
})

test('app-password login signs in on the resolved PDS and keeps only tokens', async () => {
  const realFetch = globalThis.fetch
  const calls: { url: string; body: unknown }[] = []
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return jsonResponse({ did, handle: 'you.example', accessJwt: 'a', refreshJwt: 'r' })
  }) as typeof fetch

  try {
    const session = await createPasswordSession('you.example', 'placeholder-password', {
      resolveTxt: async () => [[`did=${did}`]],
      fetch: (async () => jsonResponse(didDocument)) as typeof fetch,
    })

    assert.deepEqual(session, storedSession({ accessJwt: 'a', refreshJwt: 'r' }))
    assert.ok(!JSON.stringify(session).includes('placeholder-password'))
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.url, `${pds}/xrpc/com.atproto.server.createSession`)
    assert.deepEqual(calls[0]?.body, {
      identifier: 'you.example',
      password: 'placeholder-password',
    })
  } finally {
    globalThis.fetch = realFetch
  }
})

test('app-password login rejects a PDS that signs in a different account', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    jsonResponse({ did: 'did:plc:someone-else', accessJwt: 'a', refreshJwt: 'r' })) as typeof fetch
  try {
    await assert.rejects(
      () =>
        createPasswordSession('you.example', 'placeholder-password', {
          resolveTxt: async () => [[`did=${did}`]],
          fetch: (async () => jsonResponse(didDocument)) as typeof fetch,
        }),
      /not did:plc:abc123/,
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

test('session store round-trips with 0600 permissions and clears', async () => {
  const { store, cleanup } = await tempStore()
  try {
    assert.equal(await store.get(), undefined)
    await store.set(storedSession())
    assert.deepEqual(await store.get(), storedSession())
    if (process.platform !== 'win32') {
      const mode = (await fs.stat(store.file)).mode & 0o777
      assert.equal(mode, 0o600)
    }
    await store.clear()
    assert.equal(await store.get(), undefined)
  } finally {
    await cleanup()
  }
})

test('session store rejects a malformed file', async () => {
  const { store, cleanup } = await tempStore()
  try {
    await fs.writeFile(store.file, JSON.stringify({ version: 1, did }))
    await assert.rejects(() => store.get(), /atstore logout/)
  } finally {
    await cleanup()
  }
})

test('stored-session transport refreshes an expired token once and retries', async () => {
  const { store, cleanup } = await tempStore()
  const realFetch = globalThis.fetch
  const seen: { nsid: string; auth: string | null }[] = []
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const auth = new Headers(init?.headers).get('authorization')
    const nsid = url.pathname.replace('/xrpc/', '')
    seen.push({ nsid, auth })
    if (nsid === 'com.atproto.server.refreshSession') {
      assert.equal(init?.body, undefined)
      return jsonResponse({ did, accessJwt: 'access-2', refreshJwt: 'refresh-2' })
    }
    if (auth === 'Bearer access-1') {
      return jsonResponse({ error: 'ExpiredToken', message: 'Token has expired' }, 400)
    }
    return jsonResponse({ ok: true })
  }) as typeof fetch

  try {
    const transport = storedPasswordTransport(storedSession(), store)
    assert.deepEqual(await transport.get('com.atproto.repo.getRecord', { repo: did }), { ok: true })
    assert.deepEqual(await transport.post('com.atproto.repo.putRecord', {}), { ok: true })

    assert.deepEqual(seen, [
      { nsid: 'com.atproto.repo.getRecord', auth: 'Bearer access-1' },
      { nsid: 'com.atproto.server.refreshSession', auth: 'Bearer refresh-1' },
      { nsid: 'com.atproto.repo.getRecord', auth: 'Bearer access-2' },
      { nsid: 'com.atproto.repo.putRecord', auth: 'Bearer access-2' },
    ])
    const saved = await store.get()
    assert.equal(saved?.accessJwt, 'access-2')
    assert.equal(saved?.refreshJwt, 'refresh-2')
  } finally {
    globalThis.fetch = realFetch
    await cleanup()
  }
})

test('an expired refresh token asks for a new sign-in', async () => {
  const { store, cleanup } = await tempStore()
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    jsonResponse({ error: 'ExpiredToken', message: 'Token has expired' }, 400)) as typeof fetch
  try {
    const transport = storedPasswordTransport(storedSession(), store)
    await assert.rejects(
      () => transport.get('com.atproto.repo.getRecord', { repo: did }),
      /atstore login you\.example --app-password/,
    )
  } finally {
    globalThis.fetch = realFetch
    await cleanup()
  }
})

test('only token errors count as expired', () => {
  assert.equal(isExpiredToken(new AtprotoError('x', 400, 'ExpiredToken')), true)
  assert.equal(isExpiredToken(new AtprotoError('x', 401, 'InvalidToken')), true)
  assert.equal(isExpiredToken(new AtprotoError('x', 400, 'InvalidRequest')), false)
  assert.equal(isExpiredToken(new Error('x')), false)
})

function fakeOAuthStore(currentDid?: string): FileOAuthStore {
  return { getCurrentDid: async () => currentDid } as unknown as FileOAuthStore
}

test('review auth uses a stored app-password session before environment variables', async () => {
  const { store, cleanup } = await tempStore()
  try {
    await store.set(storedSession())
    const auth = await resolveReviewAuth({
      env: { ATPROTO_IDENTIFIER: 'other.example', ATPROTO_APP_PASSWORD: 'placeholder' },
      store: fakeOAuthStore(),
      passwordStore: store,
    })
    assert.equal(auth.kind, 'app-password-session')
    if (auth.kind === 'app-password-session') assert.equal(auth.session.did, did)
  } finally {
    await cleanup()
  }
})

test('review auth still prefers OAuth over a stored app-password session', async () => {
  const { store, cleanup } = await tempStore()
  try {
    await store.set(storedSession())
    const auth = await resolveReviewAuth({
      store: fakeOAuthStore(did),
      passwordStore: store,
      restore: async () => ({ did, fetchHandler: async () => jsonResponse({}) }),
    })
    assert.equal(auth.kind, 'oauth')
  } finally {
    await cleanup()
  }
})
