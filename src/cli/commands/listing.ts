import { ATStoreClient } from '../../client/index.js'
import {
  applyListingChanges,
  parseLinkArgument,
  readListing,
  updateListing,
  type ListingChanges,
} from '../../listing/index.js'
import { resolveReviewAuth } from '../../review/index.js'
import { printJson, printListingChanges } from '../output.js'
import { resolveListing } from '../resolve.js'

export interface ListingModel {
  target: string
  url?: string
  tagline?: string
  description?: string
  link?: string[]
  unlink?: string[]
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
  }
  const requested =
    changes.externalUrl !== undefined ||
    changes.tagline !== undefined ||
    changes.description !== undefined ||
    changes.links!.length > 0 ||
    changes.unlink!.length > 0
  if (!requested) {
    throw new Error('Nothing to change: pass --url, --tagline, --description, --link or --unlink.')
  }

  const uri = model.target.startsWith('at://')
    ? model.target
    : (await resolveListing(client, model.target)).uri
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
