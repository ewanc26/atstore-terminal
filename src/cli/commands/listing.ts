import { ATStoreClient } from '../../client/index.js'
import {
  applyListingChanges,
  findOwnListing,
  ICON_MAX_BYTES,
  IMAGE_MAX_BYTES,
  listOwnListings,
  parseLinkArgument,
  readImage,
  readListing,
  updateListing,
  type ListingChanges,
} from '../../listing/index.js'
import { resolveReviewAuth } from '../../review/index.js'
import { printJson, printListingChanges } from '../output.js'
import { resolveListing } from '../resolve.js'
import { signedInDid } from './listings.js'

export interface ListingModel {
  target: string
  url?: string
  tagline?: string
  description?: string
  link?: string[]
  unlink?: string[]
  icon?: string
  hero?: string
  post: boolean
}

export async function listingCommand(
  client: ATStoreClient,
  model: ListingModel,
  json: boolean,
): Promise<void> {
  const changes: ListingChanges = {
    externalUrl: model.url,
    tagline: model.tagline,
    description: model.description,
    links: (model.link ?? []).map(parseLinkArgument),
    unlink: model.unlink ?? [],
    icon: model.icon ? await readImage(model.icon, ICON_MAX_BYTES) : undefined,
    heroImage: model.hero ? await readImage(model.hero, IMAGE_MAX_BYTES) : undefined,
  }
  const requested =
    changes.externalUrl !== undefined ||
    changes.tagline !== undefined ||
    changes.description !== undefined ||
    changes.links!.length > 0 ||
    changes.unlink!.length > 0 ||
    changes.icon !== undefined ||
    changes.heroImage !== undefined
  if (!requested) {
    throw new Error(
      'Nothing to change: pass --url, --tagline, --description, --link, --unlink, --icon or --hero.',
    )
  }

  const uri = await resolveOwnListing(client, model.target)
  const auth = await resolveReviewAuth()

  if (!model.post) {
    const current = await readListing(auth, uri)
    const { changes: preview } = applyListingChanges(current.value, changes)
    if (json) printJson({ uri, changes: preview, posted: false })
    else printListingChanges(uri, preview, false)
    return
  }

  const result = await updateListing({ auth, uri, changes })
  if (json) printJson({ ...result, posted: result.changes.length > 0 })
  else printListingChanges(result.uri, result.changes, true)
}

/** Look in your own repo first: the directory leaves out listings awaiting review. */
async function resolveOwnListing(client: ATStoreClient, target: string): Promise<string> {
  if (target.startsWith('at://')) return target
  const did = await signedInDid()
  const own = did ? findOwnListing((await listOwnListings(did)).records, target) : undefined
  return own?.uri ?? (await resolveListing(client, target)).uri
}
