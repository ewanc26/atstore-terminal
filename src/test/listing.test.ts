import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyListingChanges,
  blobRefFor,
  findOwnListing,
  parseLinkArgument,
  parseListingUri,
  updateListing,
  type ListingImage,
  type ListingRecord,
} from '../listing/index.js'
import type { AuthorizedPdsSession } from '../review/index.js'

const did = 'did:plc:test'
const uri = `at://${did}/fyi.atstore.listing.detail/abc`
const now = new Date('2026-12-10T12:00:00.000Z')

const record: ListingRecord = {
  $type: 'fyi.atstore.listing.detail',
  name: 'Opal',
  externalUrl: 'https://opal.example',
  icon: { $type: 'blob', ref: { $link: 'bafk' }, mimeType: 'image/png', size: 1 },
  links: [
    { url: 'https://github.com/you/pkgs/issues', type: 'support' },
    { url: 'https://github.com/you/pkgs/blob/main/opal', type: 'source' },
    { url: 'https://you.example/support', type: 'donate' },
  ],
  updatedAt: '2026-05-10T16:42:38.925Z',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

test('changes the URL and keeps every other field', () => {
  const { record: next, changes } = applyListingChanges(
    record,
    { externalUrl: 'https://example.com/opal' },
    now,
  )
  assert.deepEqual(changes, [
    { field: 'externalUrl', from: 'https://opal.example', to: 'https://example.com/opal' },
  ])
  assert.equal(next.externalUrl, 'https://example.com/opal')
  assert.deepEqual(next.icon, record.icon)
  assert.deepEqual(next.links, record.links)
  assert.equal(next.updatedAt, now.toISOString())
})

test('replaces a link of the same type in place and appends a new type', () => {
  const { record: next } = applyListingChanges(
    record,
    {
      links: [
        { type: 'source', url: 'https://github.com/you/pkgs/tree/main/opal' },
        { type: 'docs', url: 'https://docs.example/opal' },
      ],
    },
    now,
  )
  assert.deepEqual(next.links, [
    { url: 'https://github.com/you/pkgs/issues', type: 'support' },
    { url: 'https://github.com/you/pkgs/tree/main/opal', type: 'source' },
    { url: 'https://you.example/support', type: 'donate' },
    { url: 'https://docs.example/opal', type: 'docs' },
  ])
})

test('removes links by type', () => {
  const { record: next, changes } = applyListingChanges(record, { unlink: ['donate'] }, now)
  assert.equal(next.links?.length, 2)
  assert.deepEqual(changes, [{ field: 'link:donate', from: 'https://you.example/support' }])
})

test('reports no changes, and leaves updatedAt, when the record already matches', () => {
  const { record: next, changes } = applyListingChanges(
    record,
    {
      externalUrl: 'https://opal.example',
      links: [{ type: 'support', url: 'https://github.com/you/pkgs/issues' }],
    },
    now,
  )
  assert.deepEqual(changes, [])
  assert.equal(next.updatedAt, record.updatedAt)
})

test('parses --link values and rejects bad ones', () => {
  assert.deepEqual(parseLinkArgument('docs=https://docs.example/a=b'), {
    type: 'docs',
    url: 'https://docs.example/a=b',
  })
  assert.throws(() => parseLinkArgument('https://docs.example'), /type=url/)
  assert.throws(() => parseLinkArgument('docs=javascript:alert(1)'), /type=url/)
})

test('only accepts listing record URIs', () => {
  assert.deepEqual(parseListingUri(uri), { did, rkey: 'abc' })
  assert.throws(() => parseListingUri(`at://${did}/fyi.atstore.listing.review/abc`), /listing/)
})

test('updateListing writes with swapRecord and keeps unedited fields', async () => {
  const calls: { pathname: string; body?: unknown }[] = []
  const session: AuthorizedPdsSession & { did: string } = {
    did,
    fetchHandler: async (pathname, init) => {
      calls.push({ pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (pathname.startsWith('/xrpc/com.atproto.repo.getRecord')) {
        return jsonResponse({ uri, cid: 'old-cid', value: record })
      }
      return jsonResponse({ uri, cid: 'new-cid' })
    },
  }

  const result = await updateListing({
    auth: { kind: 'oauth', session },
    uri,
    changes: { externalUrl: 'https://example.com/opal' },
    now,
  })

  assert.equal(result.cid, 'new-cid')
  assert.equal(calls.length, 2)
  const put = calls[1]!.body as { swapRecord: string; rkey: string; record: ListingRecord }
  assert.match(calls[1]!.pathname, /com\.atproto\.repo\.putRecord/)
  assert.equal(put.swapRecord, 'old-cid')
  assert.equal(put.rkey, 'abc')
  assert.equal(put.record.externalUrl, 'https://example.com/opal')
  assert.deepEqual(put.record.icon, record.icon)
})

test('updateListing does not write when nothing changes', async () => {
  const paths: string[] = []
  const session: AuthorizedPdsSession & { did: string } = {
    did,
    fetchHandler: async (pathname) => {
      paths.push(pathname)
      return jsonResponse({ uri, cid: 'old-cid', value: record })
    },
  }
  const result = await updateListing({
    auth: { kind: 'oauth', session },
    uri,
    changes: { externalUrl: record.externalUrl },
  })
  assert.deepEqual(result.changes, [])
  assert.equal(paths.length, 1)
})

test('updateListing refuses listings in someone else’s repo', async () => {
  const session: AuthorizedPdsSession & { did: string } = {
    did: 'did:plc:someone-else',
    fetchHandler: async () => jsonResponse({}),
  }
  await assert.rejects(
    () => updateListing({ auth: { kind: 'oauth', session }, uri, changes: { tagline: 'x' } }),
    /signed in as did:plc:someone-else/,
  )
})

const image = (text: string): ListingImage => ({
  path: `${text}.png`,
  mimeType: 'image/png',
  bytes: new TextEncoder().encode(text),
})

test('blob refs use the same CID a PDS would', () => {
  // CIDv1, raw codec, SHA-256 of "hello world"
  assert.deepEqual(blobRefFor(image('hello world')), {
    $type: 'blob',
    ref: { $link: 'bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e' },
    mimeType: 'image/png',
    size: 11,
  })
})

test('replaces images and ignores ones already on the record', () => {
  const current = { ...record, icon: blobRefFor(image('same')) }
  const { record: next, changes } = applyListingChanges(
    current,
    { icon: image('same'), heroImage: image('new') },
    now,
  )
  assert.deepEqual(changes, [
    { field: 'heroImage', from: undefined, to: 'new.png (image/png, 3 bytes)' },
  ])
  assert.deepEqual(next.icon, current.icon)
  assert.deepEqual(next.heroImage, blobRefFor(image('new')))
})

test('updateListing uploads only changed images, before writing the record', async () => {
  const paths: string[] = []
  let put: { record: ListingRecord } | undefined
  const hero = { $type: 'blob', ref: { $link: 'from-pds' }, mimeType: 'image/png', size: 3 }
  const session: AuthorizedPdsSession & { did: string } = {
    did,
    fetchHandler: async (pathname, init) => {
      paths.push(pathname.replace(/\?.*/, '').replace('/xrpc/com.atproto.repo.', ''))
      if (pathname.includes('getRecord')) {
        const value = { ...record, icon: blobRefFor(image('same')) }
        return jsonResponse({ uri, cid: 'old-cid', value })
      }
      if (pathname.includes('uploadBlob')) {
        assert.equal(new Headers(init?.headers).get('content-type'), 'image/png')
        return jsonResponse({ blob: hero })
      }
      put = JSON.parse(String(init?.body)) as { record: ListingRecord }
      return jsonResponse({ uri, cid: 'new-cid' })
    },
  }

  await updateListing({
    auth: { kind: 'oauth', session },
    uri,
    changes: { icon: image('same'), heroImage: image('new') },
  })
  assert.deepEqual(paths, ['getRecord', 'uploadBlob', 'putRecord'])
  assert.deepEqual(put?.record.heroImage, hero)
  assert.deepEqual(put?.record.links, record.links)
})

test('finds your own listing by exact slug, name or URL', () => {
  const own = (rkey: string, value: ListingRecord) => ({
    uri: `at://${did}/x/${rkey}`,
    cid: rkey,
    value,
  })
  const records = [
    own('1', { slug: 'atstore', name: 'ATStore', externalUrl: 'https://atstore.example' }),
    own('2', { slug: 'atstore-terminal', name: 'atstore-terminal' }),
    own('3', { slug: 'twin-a', name: 'Twin' }),
    own('4', { slug: 'twin-b', name: 'Twin' }),
  ]
  assert.equal(findOwnListing(records, 'ATSTORE-terminal')?.cid, '2')
  assert.equal(findOwnListing(records, 'https://atstore.example/')?.cid, '1')
  assert.equal(findOwnListing(records, 'store'), undefined)
  assert.equal(findOwnListing(records, 'twin-b')?.cid, '4')
  assert.throws(() => findOwnListing(records, 'Twin'), /Several of your listings/)
})
