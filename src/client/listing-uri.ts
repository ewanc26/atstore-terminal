/**
 * Record collections a listing can live in. `fyi.atstore.listing.detail` is the
 * original record and stays readable; the community lexicons are the ones new
 * listings move to. A listing's `uri` is an AT URI in one of these collections.
 */
export const LISTING_COLLECTIONS = [
  'fyi.atstore.listing.detail',
  'community.lexicon.app.entry',
  'community.lexicon.app.profile',
] as const

export type ListingCollection = (typeof LISTING_COLLECTIONS)[number]

export interface ParsedListingUri {
  did: string
  collection: ListingCollection
  rkey: string
}

/** Parse `at://<did>/<collection>/<rkey>`; returns undefined for anything that is not a listing URI. */
export function parseListingUri(uri: string): ParsedListingUri | undefined {
  const match = /^at:\/\/(did:[^/]+)\/([^/]+)\/([^/]+)$/.exec(uri)
  if (!match) return undefined

  const [, did, collection, rkey] = match
  if (!isListingCollection(collection)) return undefined
  return { did, collection, rkey }
}

export function isListingUri(uri: string): boolean {
  return parseListingUri(uri) !== undefined
}

function isListingCollection(value: string): value is ListingCollection {
  return (LISTING_COLLECTIONS as readonly string[]).includes(value)
}
