import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { BlobRef } from '../review/index.js'

export const ICON_MAX_BYTES = 2_000_000
export const IMAGE_MAX_BYTES = 12_000_000

const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
}

export interface ListingImage {
  path: string
  mimeType: string
  bytes: Uint8Array<ArrayBuffer>
}

export async function readImage(file: string, maxBytes: number): Promise<ListingImage> {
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

/**
 * The ref a PDS gives these bytes: a CIDv1 (raw codec, SHA-256), in base32.
 * Knowing it up front lets an unchanged image be spotted without uploading it.
 */
export function blobRefFor(image: ListingImage): BlobRef {
  const digest = createHash('sha256').update(image.bytes).digest()
  const cid = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), digest])
  return {
    $type: 'blob',
    ref: { $link: `b${base32(cid)}` },
    mimeType: image.mimeType,
    size: image.bytes.byteLength,
  }
}

/** The CID of a blob stored on a record, if it is one. */
export function blobCid(value: unknown): string | undefined {
  const link = (value as Partial<BlobRef> | undefined)?.ref?.$link
  return typeof link === 'string' ? link : undefined
}

export function describeBlob(value: unknown): string | undefined {
  if (!blobCid(value)) return undefined
  const { mimeType, size } = value as BlobRef
  return `${mimeType}, ${size} bytes`
}

function base32(bytes: Uint8Array): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  let out = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += alphabet[(buffer >> bits) & 31]
    }
    buffer &= (1 << bits) - 1
  }
  return bits ? out + alphabet[(buffer << (5 - bits)) & 31] : out
}
