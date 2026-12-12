import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ATStoreClient, ATStoreError } from '../client/index.js'
import {
  buildListingRecord,
  checkListingStatuses,
  compareFields,
  findExistingListing,
  loadListingManifest,
  slugify,
  submitListing,
  type OwnListing,
} from '../listing/index.js'
import type { AuthorizedPdsSession } from '../review/index.js'

const did = 'did:plc:abc123'
const uri = (rkey: string) => `at://${did}/fyi.atstore.listing.detail/${rkey}`

function own(rkey: string, value: Record<string, unknown>): OwnListing {
  return { uri: uri(rkey), cid: `cid-${rkey}`, value }
}

function fakeClient(answer: (uri: string) => Record<string, unknown> | Error): ATStoreClient {
  return {
    getListing: async ({ uri }: { uri: string }) => {
      const result = answer(uri)
      if (result instanceof Error) throw result
      return { listing: result }
    },
  } as unknown as ATStoreClient
}

test('listing status sorts records into live, outdated, missing and error', async () => {
  const records = [
    own('a', { name: 'Alpha', tagline: 'Same', externalUrl: 'https://a.example/' }),
    own('b', { name: 'Beta', tagline: 'New tagline' }),
    own('c', { name: 'Gamma', tagline: 'Pending' }),
    own('d', { name: 'Delta' }),
  ]
  const client = fakeClient((target) => {
    if (target === uri('a'))
      return { name: 'Alpha', tagline: 'Same', externalUrl: 'https://a.example' }
    if (target === uri('b')) return { name: 'Beta', sourceTagline: 'Old tagline', tagline: 'x' }
    if (target === uri('c'))
      return new ATStoreError('ListingNotFound', { status: 404, code: 'ListingNotFound' })
    return new ATStoreError('Could not reach ATStore')
  })

  const statuses = await checkListingStatuses(client, records, 2)
  assert.deepEqual(
    statuses.map((status) => [status.name, status.state, status.differences]),
    [
      ['Alpha', 'live', []],
      ['Beta', 'outdated', ['tagline']],
      ['Gamma', 'missing', []],
      ['Delta', 'error', []],
    ],
  )
  assert.equal(statuses[3]?.error, 'Could not reach ATStore')
})

test('field comparison ignores whitespace, trailing slashes and missing fields', () => {
  assert.deepEqual(
    compareFields(
      { name: 'Opal', description: 'Line one\n\nline two', externalUrl: 'https://o.example/' },
      {
        name: 'Opal',
        tagline: 'only in directory',
        description: 'Line one line two',
        externalUrl: 'https://o.example',
      },
    ),
    [],
  )
  assert.deepEqual(
    compareFields(
      { name: 'Opal' },
      { name: 'Opal 2', tagline: undefined, description: undefined, externalUrl: undefined },
    ),
    ['name'],
  )
})

async function manifestDir(
  manifest: Record<string, unknown>,
  files: Record<string, number> = { 'icon.svg': 10 },
): Promise<{ file: string; cleanup: () => Promise<void> }> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'atstore-submit-'))
  for (const [name, size] of Object.entries(files)) {
    await fs.writeFile(path.join(directory, name), Buffer.alloc(size, 1))
  }
  const file = path.join(directory, 'listing.json')
  await fs.writeFile(file, JSON.stringify(manifest))
  return { file, cleanup: () => fs.rm(directory, { recursive: true, force: true }) }
}

const manifest = {
  name: 'Rock Tumbl',
  tagline: 'Tumblr to Standard.site',
  externalUrl: 'https://tools.example/rock-tumbl',
  icon: 'icon.svg',
  categorySlug: ['apps/leaflet/converter'],
  links: [{ type: 'source', url: 'https://github.com/example/repo' }],
}

test('manifests load images relative to the file and default the slug', async () => {
  const { file, cleanup } = await manifestDir(
    { ...manifest, heroImage: 'hero.png' },
    {
      'icon.svg': 10,
      'hero.png': 20,
    },
  )
  try {
    const loaded = await loadListingManifest(file)
    assert.equal(loaded.manifest.slug, 'rock-tumbl')
    assert.equal(loaded.icon.mimeType, 'image/svg+xml')
    assert.equal(loaded.icon.bytes.byteLength, 10)
    assert.equal(loaded.heroImage?.mimeType, 'image/png')
    assert.deepEqual(loaded.screenshots, [])
  } finally {
    await cleanup()
  }
})

test('manifests report every invalid field and unsupported images', async () => {
  const bad = await manifestDir({
    name: '',
    tagline: 'x',
    externalUrl: 'nope',
    icon: 'icon.svg',
    categorySlug: [],
    extra: 1,
  })
  try {
    await assert.rejects(
      () => loadListingManifest(bad.file),
      (error: Error) => {
        for (const field of ['name', 'externalUrl', 'categorySlug'])
          assert.match(error.message, new RegExp(field))
        assert.match(error.message, /extra/)
        return true
      },
    )
  } finally {
    await bad.cleanup()
  }

  const bmp = await manifestDir({ ...manifest, icon: 'icon.bmp' }, { 'icon.bmp': 4 })
  try {
    await assert.rejects(() => loadListingManifest(bmp.file), /PNG, JPEG, WebP, GIF or SVG/)
  } finally {
    await bmp.cleanup()
  }

  const big = await manifestDir(manifest, { 'icon.svg': 2_000_001 })
  try {
    await assert.rejects(() => loadListingManifest(big.file), /the limit is 2000000/)
  } finally {
    await big.cleanup()
  }
})

test('slugify makes URL-safe slugs', () => {
  assert.equal(slugify('Rock Tumbl'), 'rock-tumbl')
  assert.equal(slugify('  Café — Déjà Vu! '), 'cafe-deja-vu')
})

test('records carry the required fields and omit empty optional ones', () => {
  const record = buildListingRecord(
    { ...manifest, slug: 'rock-tumbl' },
    did,
    { icon: { ref: 'icon' }, screenshots: [] },
    new Date('2026-12-10T00:00:00.000Z'),
  )
  assert.deepEqual(record, {
    $type: 'fyi.atstore.listing.detail',
    slug: 'rock-tumbl',
    name: 'Rock Tumbl',
    tagline: 'Tumblr to Standard.site',
    externalUrl: 'https://tools.example/rock-tumbl',
    icon: { ref: 'icon' },
    categorySlug: ['apps/leaflet/converter'],
    productAccountDid: did,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    links: [{ type: 'source', url: 'https://github.com/example/repo' }],
  })
})

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
}

test('submitting uploads images, then creates the record', async () => {
  const { file, cleanup } = await manifestDir(manifest)
  const calls: { path: string; type: string | null; body: unknown }[] = []
  const session: AuthorizedPdsSession = {
    did,
    fetchHandler: async (pathname, init) => {
      const type = new Headers(init?.headers).get('content-type')
      calls.push({
        path: pathname,
        type,
        body: type === 'application/json' ? JSON.parse(String(init?.body)) : init?.body,
      })
      if (pathname.endsWith('uploadBlob')) {
        return jsonResponse({
          blob: { $type: 'blob', ref: { $link: 'bafyicon' }, mimeType: type, size: 10 },
        })
      }
      return jsonResponse({ uri: uri('new'), cid: 'cid-new' })
    },
  }

  try {
    const loaded = await loadListingManifest(file)
    const result = await submitListing({
      auth: { kind: 'oauth', session },
      loaded,
      list: async () => ({
        did,
        pds: 'https://pds.example',
        records: [own('x', { slug: 'other', name: 'Other' })],
      }),
      now: new Date('2026-12-10T00:00:00.000Z'),
    })

    assert.equal(result.uri, uri('new'))
    assert.deepEqual(
      calls.map((call) => [call.path, call.type]),
      [
        ['/xrpc/com.atproto.repo.uploadBlob', 'image/svg+xml'],
        ['/xrpc/com.atproto.repo.createRecord', 'application/json'],
      ],
    )
    const body = calls[1]?.body as { repo: string; collection: string; record: { icon: unknown } }
    assert.equal(body.repo, did)
    assert.equal(body.collection, 'fyi.atstore.listing.detail')
    assert.deepEqual(body.record.icon, {
      $type: 'blob',
      ref: { $link: 'bafyicon' },
      mimeType: 'image/svg+xml',
      size: 10,
    })
  } finally {
    await cleanup()
  }
})

test('submitting refuses a slug or name that already exists, before uploading', async () => {
  const { file, cleanup } = await manifestDir(manifest)
  let fetched = 0
  const session: AuthorizedPdsSession = {
    did,
    fetchHandler: async () => {
      fetched += 1
      return jsonResponse({})
    },
  }
  try {
    const loaded = await loadListingManifest(file)
    await assert.rejects(
      () =>
        submitListing({
          auth: { kind: 'oauth', session },
          loaded,
          list: async () => ({
            did,
            pds: 'x',
            records: [own('old', { slug: 'tumbl', name: 'rock tumbl' })],
          }),
        }),
      /already has this listing \(at:\/\/did:plc:abc123\/fyi\.atstore\.listing\.detail\/old\)/,
    )
    assert.equal(fetched, 0)
    assert.equal(
      await findExistingListing(did, loaded.manifest, async () => ({ did, pds: 'x', records: [] })),
      undefined,
    )
  } finally {
    await cleanup()
  }
})
