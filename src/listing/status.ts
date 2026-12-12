import { ATStoreClient, ATStoreError } from '../client/index.js'
import { resolveIdentity } from '../password/identity.js'
import { getJson } from '../review/pds.js'
import { LISTING_COLLECTION, type ListingRecord } from './update.js'

export interface OwnListing {
  uri: string
  cid: string
  value: ListingRecord
}

/**
 * Every `fyi.atstore.listing.detail` record in an account's repo. Records are
 * public, so this needs no sign-in: the PDS is found from the handle or DID.
 */
export async function listOwnListings(
  account: string,
  read: { pds?: string; did?: string } = {},
): Promise<{ did: string; pds: string; records: OwnListing[] }> {
  const identity =
    read.pds && read.did ? { did: read.did, pds: read.pds } : await resolveIdentity(account)
  const records: OwnListing[] = []
  let cursor: string | undefined

  for (let page = 0; page < 50; page += 1) {
    const params: Record<string, string> = {
      repo: identity.did,
      collection: LISTING_COLLECTION,
      limit: '100',
    }
    if (cursor) params.cursor = cursor
    const response = await getJson<{ records?: OwnListing[]; cursor?: string }>(
      identity.pds,
      'com.atproto.repo.listRecords',
      params,
    )
    records.push(...(response.records ?? []))
    if (!response.cursor || !response.records?.length) break
    cursor = response.cursor
  }

  return { did: identity.did, pds: identity.pds, records }
}

/**
 * Find one listing in a repo by slug, name or URL. Unlike the directory search
 * this matches exactly, and finds listings ATStore has not approved.
 */
export function findOwnListing(records: OwnListing[], target: string): OwnListing | undefined {
  const needle = normalise(target)?.toLowerCase()
  for (const field of ['slug', 'name', 'externalUrl'] as const) {
    const matches = records.filter(
      (record) => normalise(stringField(record.value[field]))?.toLowerCase() === needle,
    )
    if (matches.length > 1) {
      throw new Error(
        `Several of your listings match ${JSON.stringify(target)}; pass one of these URIs:\n` +
          matches.map((match) => `  ${match.uri}`).join('\n'),
      )
    }
    if (matches[0]) return matches[0]
  }
  return undefined
}

/**
 * - `live`: in the directory, matching the record.
 * - `outdated`: in the directory, but showing older text than the record.
 * - `missing`: not in the directory. ATStore lists only verified listings, so
 *   a new record usually waits here until it has been reviewed.
 * - `error`: the directory could not be asked.
 */
export type ListingState = 'live' | 'outdated' | 'missing' | 'error'

export interface ListingStatus {
  uri: string
  name: string
  slug?: string
  state: ListingState
  /** Fields where the directory differs from the record (for `outdated`). */
  differences: string[]
  updatedAt?: string
  error?: string
}

export async function checkListingStatus(
  client: ATStoreClient,
  listing: OwnListing,
): Promise<ListingStatus> {
  const base = {
    uri: listing.uri,
    name: stringField(listing.value.name) ?? listing.uri.split('/').pop() ?? listing.uri,
    slug: stringField(listing.value.slug),
    updatedAt: stringField(listing.value.updatedAt),
    differences: [] as string[],
  }

  try {
    const { listing: live } = await client.getListing({ uri: listing.uri })
    const differences = compareFields(listing.value, {
      name: live.name,
      tagline: live.sourceTagline ?? live.tagline,
      description: live.sourceFullDescription ?? live.description,
      externalUrl: live.externalUrl,
    })
    return { ...base, state: differences.length ? 'outdated' : 'live', differences }
  } catch (error) {
    if (isNotFound(error)) return { ...base, state: 'missing' }
    return {
      ...base,
      state: 'error',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Check listings a few at a time, keeping the input order. */
export async function checkListingStatuses(
  client: ATStoreClient,
  listings: OwnListing[],
  concurrency = 4,
): Promise<ListingStatus[]> {
  const results: ListingStatus[] = new Array(listings.length)
  let next = 0
  const worker = async () => {
    while (next < listings.length) {
      const index = next++
      results[index] = await checkListingStatus(client, listings[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, listings.length) }, worker))
  return results
}

export function compareFields(
  record: ListingRecord,
  live: Record<'name' | 'tagline' | 'description' | 'externalUrl', string | undefined>,
): string[] {
  const differences: string[] = []
  for (const field of ['name', 'tagline', 'description', 'externalUrl'] as const) {
    const mine = normalise(stringField(record[field]))
    const theirs = normalise(live[field])
    // Only compare what both sides have: the directory leaves some fields out.
    if (mine !== undefined && theirs !== undefined && mine !== theirs) differences.push(field)
  }
  return differences
}

function normalise(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return value.trim().replace(/\s+/g, ' ').replace(/\/+$/, '')
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function isNotFound(error: unknown): boolean {
  return (
    error instanceof ATStoreError &&
    (error.code === 'ListingNotFound' || error.code === 'NotFound' || error.status === 404)
  )
}
