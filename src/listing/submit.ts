import fs from 'node:fs/promises'
import path from 'node:path'
import * as z from 'zod'
import { resolveAuth, type BlobRef, type ReviewAuth } from '../review/index.js'
import { listOwnListings } from './status.js'
import { LISTING_COLLECTION, type ListingRecord } from './update.js'

const ICON_MAX_BYTES = 2_000_000
const IMAGE_MAX_BYTES = 12_000_000

const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
}

const linkSchema = z.object({ type: z.string().min(1), url: z.url() })

/**
 * A listing to create, as written in a JSON file. Image fields are file paths
 * relative to that file; they're uploaded as blobs when the listing is posted.
 */
export const listingManifestSchema = z.strictObject({
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'use lower-case letters, digits and hyphens')
    .max(512)
    .optional(),
  name: z.string().min(1).max(640),
  tagline: z.string().min(1).max(300),
  description: z.string().max(20000).optional(),
  externalUrl: z.url().max(2048),
  icon: z.string().min(1),
  heroImage: z.string().min(1).optional(),
  screenshots: z.array(z.string().min(1)).max(20).optional(),
  categorySlug: z.array(z.string().min(1).max(256)).min(1).max(32),
  appTags: z.array(z.string().min(1).max(96)).max(64).optional(),
  links: z.array(linkSchema).max(12).optional(),
  productAccountDid: z.string().startsWith('did:').optional(),
})

export type ListingManifest = z.infer<typeof listingManifestSchema>

export interface ListingImage {
  path: string
  mimeType: string
  bytes: Uint8Array<ArrayBuffer>
}

export interface LoadedManifest {
  manifest: ListingManifest & { slug: string }
  icon: ListingImage
  heroImage?: ListingImage
  screenshots: ListingImage[]
}

export async function loadListingManifest(file: string): Promise<LoadedManifest> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch (error) {
    throw new Error(`Could not read ${file}: ${error instanceof Error ? error.message : error}`)
  }

  const result = listingManifestSchema.safeParse(parsed)
  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    )
    throw new Error(`${file} is not a valid listing:\n${issues.join('\n')}`)
  }

  const manifest = { ...result.data, slug: result.data.slug ?? slugify(result.data.name) }
  const directory = path.dirname(path.resolve(file))
  const load = (relative: string, maxBytes: number) =>
    readImage(path.resolve(directory, relative), maxBytes)

  return {
    manifest,
    icon: await load(manifest.icon, ICON_MAX_BYTES),
    heroImage: manifest.heroImage ? await load(manifest.heroImage, IMAGE_MAX_BYTES) : undefined,
    screenshots: await Promise.all(
      (manifest.screenshots ?? []).map((item) => load(item, IMAGE_MAX_BYTES)),
    ),
  }
}

async function readImage(file: string, maxBytes: number): Promise<ListingImage> {
  const mimeType = MIME_TYPES[path.extname(file).toLowerCase()]
  if (!mimeType) {
    throw new Error(`${file}: use a PNG, JPEG, WebP, GIF or SVG image.`)
  }
  const buffer = await fs.readFile(file)
  if (buffer.byteLength > maxBytes) {
    throw new Error(`${file} is ${buffer.byteLength} bytes; the limit is ${maxBytes}.`)
  }
  const bytes = new Uint8Array(new ArrayBuffer(buffer.byteLength))
  bytes.set(buffer)
  return { path: file, mimeType, bytes }
}

export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Build the record, with blob refs for the uploaded images. */
export function buildListingRecord(
  manifest: LoadedManifest['manifest'],
  did: string,
  blobs: { icon: unknown; heroImage?: unknown; screenshots: unknown[] },
  now: Date = new Date(),
): ListingRecord {
  const timestamp = now.toISOString()
  const record: ListingRecord = {
    $type: LISTING_COLLECTION,
    slug: manifest.slug,
    name: manifest.name,
    tagline: manifest.tagline,
    externalUrl: manifest.externalUrl,
    icon: blobs.icon,
    categorySlug: manifest.categorySlug,
    productAccountDid: manifest.productAccountDid ?? did,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  if (manifest.description) record.description = manifest.description
  if (blobs.heroImage) record.heroImage = blobs.heroImage
  if (blobs.screenshots.length) record.screenshots = blobs.screenshots
  if (manifest.appTags?.length) record.appTags = manifest.appTags
  if (manifest.links?.length) record.links = manifest.links
  return record
}

/** Find a listing in the repo with this slug or name, to avoid duplicates. */
export async function findExistingListing(
  did: string,
  manifest: LoadedManifest['manifest'],
  list: typeof listOwnListings = listOwnListings,
): Promise<string | undefined> {
  const { records } = await list(did)
  const name = manifest.name.trim().toLowerCase()
  return records.find(
    (record) =>
      record.value.slug === manifest.slug ||
      (typeof record.value.name === 'string' && record.value.name.trim().toLowerCase() === name),
  )?.uri
}

export interface SubmitListingResult {
  uri: string
  cid: string
  record: ListingRecord
}

/**
 * Upload the images and create the listing record in the signed-in account's
 * repo. Refuses when the repo already has a listing with the same slug or name.
 */
export async function submitListing(options: {
  auth: ReviewAuth
  loaded: LoadedManifest
  now?: Date
  list?: typeof listOwnListings
}): Promise<SubmitListingResult> {
  const { transport, did } = await resolveAuth(options.auth)
  const { manifest } = options.loaded

  const existing = await findExistingListing(did, manifest, options.list)
  if (existing) {
    throw new Error(
      `Your repo already has this listing (${existing}). Use \`atstore listing\` to change it.`,
    )
  }

  const upload = (image: ListingImage): Promise<BlobRef> =>
    transport.uploadBlob(image.bytes, image.mimeType)
  const icon = await upload(options.loaded.icon)
  const heroImage = options.loaded.heroImage ? await upload(options.loaded.heroImage) : undefined
  const screenshots: BlobRef[] = []
  for (const shot of options.loaded.screenshots) screenshots.push(await upload(shot))

  const record = buildListingRecord(manifest, did, { icon, heroImage, screenshots }, options.now)
  const created = await transport.post<{ uri: string; cid: string }>(
    'com.atproto.repo.createRecord',
    { repo: did, collection: LISTING_COLLECTION, validate: false, record },
  )
  if (!created.uri || !created.cid) {
    throw new Error('The PDS did not return a record URI and CID.')
  }
  return { uri: created.uri, cid: created.cid, record }
}
