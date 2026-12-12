import { resolveAuth, type ReviewAuth } from '../review/index.js'
import { blobCid, blobRefFor, describeBlob, type ListingImage } from './images.js'

export const LISTING_COLLECTION = 'fyi.atstore.listing.detail'

/** A link as stored on a `fyi.atstore.listing.detail` record. */
export interface ListingRecordLink {
  url: string
  type?: string
  [key: string]: unknown
}

/** The fields this tool edits; everything else on the record is kept as is. */
export interface ListingRecord {
  $type?: string
  name?: string
  tagline?: string
  description?: string
  externalUrl?: string
  links?: ListingRecordLink[]
  updatedAt?: string
  [key: string]: unknown
}

export interface ListingChanges {
  externalUrl?: string
  tagline?: string
  description?: string
  /** Set the link of each type: replaces links of that type, or adds one. */
  links?: { type: string; url: string }[]
  /** Remove every link of these types. */
  unlink?: string[]
  /** Replace the icon or hero image. */
  icon?: ListingImage
  heroImage?: ListingImage
}

const IMAGE_FIELDS = ['icon', 'heroImage'] as const

export interface ListingChange {
  field: string
  from?: string
  to?: string
}

export interface ListingUpdate {
  record: ListingRecord
  changes: ListingChange[]
}

/**
 * Apply changes to a listing record without writing it. Returns the new
 * record and what changed; `changes` is empty when nothing would change.
 */
export function applyListingChanges(
  current: ListingRecord,
  edits: ListingChanges,
  now: Date = new Date(),
): ListingUpdate {
  const record: ListingRecord = { ...current }
  const changes: ListingChange[] = []

  for (const field of ['externalUrl', 'tagline', 'description'] as const) {
    const value = edits[field]
    if (value === undefined || value === current[field]) continue
    changes.push({ field, from: current[field], to: value })
    record[field] = value
  }

  for (const field of IMAGE_FIELDS) {
    const image = edits[field]
    if (!image) continue
    const blob = blobRefFor(image)
    if (blobCid(current[field]) === blob.ref.$link) continue
    changes.push({
      field,
      from: describeBlob(current[field]),
      to: `${image.path} (${describeBlob(blob)})`,
    })
    record[field] = blob
  }

  let links = [...(current.links ?? [])]
  for (const type of edits.unlink ?? []) {
    for (const link of links.filter((l) => l.type === type)) {
      changes.push({ field: `link:${type}`, from: link.url })
    }
    links = links.filter((l) => l.type !== type)
  }
  for (const { type, url } of edits.links ?? []) {
    const existing = links.filter((l) => l.type === type)
    if (existing.length === 1 && existing[0]?.url === url) continue
    const at = links.findIndex((l) => l.type === type)
    changes.push({
      field: `link:${type}`,
      from: existing.map((l) => l.url).join(', ') || undefined,
      to: url,
    })
    const others = links.filter((l) => l.type !== type)
    const position =
      at === -1 ? others.length : links.slice(0, at).filter((l) => l.type !== type).length
    others.splice(position, 0, { url, type })
    links = others
  }
  if (changes.some((c) => c.field.startsWith('link:'))) record.links = links

  if (changes.length) record.updatedAt = now.toISOString()
  return { record, changes }
}

/** Parse `type=url` as given to `--link`. */
export function parseLinkArgument(value: string): { type: string; url: string } {
  const at = value.indexOf('=')
  const type = value.slice(0, at).trim()
  const url = value.slice(at + 1).trim()
  if (at < 1 || !/^[a-z][a-z0-9-]*$/.test(type) || !isHttpUrl(url)) {
    throw new Error(
      `--link takes type=url, e.g. source=https://github.com/you/app; got ${JSON.stringify(value)}.`,
    )
  }
  return { type, url }
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

/** Split `at://did/collection/rkey`, requiring a listing record. */
export function parseListingUri(uri: string): { did: string; rkey: string } {
  const match = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri)
  if (!match || match[2] !== LISTING_COLLECTION) {
    throw new Error(`Not a listing record URI: ${uri}`)
  }
  return { did: match[1]!, rkey: match[3]! }
}

export interface UpdateListingResult {
  uri: string
  cid: string
  changes: ListingChange[]
}

/**
 * Read the listing from the signed-in account's PDS, apply the changes, upload
 * any new images, and write it back. `swapRecord` makes the write fail rather than overwrite an
 * edit made since the read. Only listings in your own repo can be updated.
 */
export async function updateListing(options: {
  auth: ReviewAuth
  uri: string
  changes: ListingChanges
  now?: Date
}): Promise<UpdateListingResult> {
  const { did, rkey } = parseListingUri(options.uri)
  const { transport, did: me } = await resolveAuth(options.auth)
  if (did !== me) {
    throw new Error(`That listing is in ${did}'s repo; you're signed in as ${me}.`)
  }

  const current = await transport.get<{ cid: string; value: ListingRecord }>(
    'com.atproto.repo.getRecord',
    { repo: did, collection: LISTING_COLLECTION, rkey },
  )
  const update = applyListingChanges(current.value, options.changes, options.now)
  if (!update.changes.length) return { uri: options.uri, cid: current.cid, changes: [] }

  // Only images that changed: a record can't reference a blob the PDS doesn't hold.
  for (const field of IMAGE_FIELDS) {
    const image = options.changes[field]
    if (!image || !update.changes.some((change) => change.field === field)) continue
    update.record[field] = await transport.uploadBlob(image.bytes, image.mimeType)
  }

  const written = await transport.post<{ uri: string; cid: string }>('com.atproto.repo.putRecord', {
    repo: did,
    collection: LISTING_COLLECTION,
    rkey,
    validate: false,
    swapRecord: current.cid,
    record: update.record,
  })
  if (!written.uri || !written.cid) {
    throw new Error('The PDS did not return a record URI and CID.')
  }
  return { uri: written.uri, cid: written.cid, changes: update.changes }
}

/** Read your own copy of a listing record, for a preview. */
export async function readListing(
  auth: ReviewAuth,
  uri: string,
): Promise<{ cid: string; value: ListingRecord }> {
  const { did, rkey } = parseListingUri(uri)
  const { transport } = await resolveAuth(auth)
  return transport.get('com.atproto.repo.getRecord', {
    repo: did,
    collection: LISTING_COLLECTION,
    rkey,
  })
}
