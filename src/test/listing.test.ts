import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyListingChanges,
  parseLinkArgument,
  parseListingUri,
  updateListing,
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
