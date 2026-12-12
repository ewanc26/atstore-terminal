import { ATStoreClient } from '../../client/index.js'
import {
  checkListingStatuses,
  listOwnListings,
  loadListingManifest,
  findExistingListing,
  buildListingRecord,
  submitListing,
  type ListingStatus,
} from '../../listing/index.js'
import { defaultOAuthStore } from '../../oauth/index.js'
import { defaultPasswordSessionStore } from '../../password/index.js'
import { resolveReviewAuth } from '../../review/index.js'
import { bold, cyan, dim, green, yellow } from '../../style.js'
import { printJson } from '../output.js'

export const MANAGE_URL = 'https://atstore.fyi/products/manage'

/** The DID of the stored sign-in, if any, without touching the network. */
export async function signedInDid(): Promise<string | undefined> {
  const oauth = await defaultOAuthStore().getCurrentDid()
  if (oauth) return oauth
  const stored = await defaultPasswordSessionStore()
    .get()
    .catch(() => undefined)
  return stored?.did
}

/** `atstore listings [account]`: your listing records and their directory status. */
export async function listingsCommand(
  client: ATStoreClient,
  account: string | undefined,
  json: boolean,
): Promise<void> {
  const subject = account ?? (await signedInDid())
  if (!subject) {
    throw new Error('Pass a handle or DID, or run `atstore login <handle>` first.')
  }

  const { did, records } = await listOwnListings(subject)
  const statuses = await checkListingStatuses(client, records)

  if (json) {
    printJson({ did, listings: statuses })
    return
  }
  printListingStatuses(did, statuses)
}

const STATE_LABEL: Record<ListingStatus['state'], string> = {
  live: green('live'),
  outdated: yellow('outdated'),
  missing: yellow('not in directory'),
  error: yellow('error'),
}

export function printListingStatuses(did: string, statuses: ListingStatus[]): void {
  if (!statuses.length) {
    console.log(dim(`${did} has no fyi.atstore.listing.detail records.`))
    return
  }

  const width = Math.min(32, Math.max(...statuses.map((status) => status.name.length)))
  console.log(bold(`Listings in ${did}`))
  console.log()
  for (const status of statuses) {
    const detail =
      status.state === 'outdated'
        ? dim(` (directory shows older ${status.differences.join(', ')})`)
        : status.state === 'error'
          ? dim(` (${status.error})`)
          : ''
    console.log(`  ${status.name.padEnd(width)}  ${STATE_LABEL[status.state]}${detail}`)
    console.log(dim(`  ${''.padEnd(width)}  ${status.uri}`))
  }

  const count = (state: ListingStatus['state']) =>
    statuses.filter((status) => status.state === state).length
  console.log()
  console.log(
    `${count('live')} live, ${count('outdated')} outdated, ${count('missing')} not in directory` +
      (count('error') ? `, ${count('error')} unchecked` : ''),
  )
  if (count('missing')) {
    console.log(
      dim(
        `ATStore's directory shows verified listings only, so new records wait for review. Track them at ${MANAGE_URL}`,
      ),
    )
  }
  if (count('outdated')) {
    console.log(dim('Outdated listings usually catch up within a few minutes of an edit.'))
  }
}

/** `atstore submit <file>`: preview, or with --post create, a new listing. */
export async function submitCommand(file: string, post: boolean, json: boolean): Promise<void> {
  const loaded = await loadListingManifest(file)

  if (!post) {
    const did = await signedInDid()
    const existing = did ? await findExistingListing(did, loaded.manifest) : undefined
    const record = buildListingRecord(loaded.manifest, did ?? '(your DID)', {
      icon: describeImage(loaded.icon),
      heroImage: loaded.heroImage ? describeImage(loaded.heroImage) : undefined,
      screenshots: loaded.screenshots.map(describeImage),
    })
    if (json) {
      printJson({ record, existing, posted: false })
      return
    }
    console.log(bold('New listing (not yet posted)'))
    console.log(JSON.stringify(record, null, 2))
    console.log()
    if (existing) {
      console.log(yellow(`Your repo already has this listing: ${existing}`))
      console.log(dim('Use `atstore listing` to change it instead.'))
    } else {
      console.log(dim('Add --post to upload the images and create it on your PDS.'))
    }
    return
  }

  const auth = await resolveReviewAuth()
  const result = await submitListing({ auth, loaded })
  if (json) {
    printJson({ uri: result.uri, cid: result.cid, posted: true })
    return
  }
  console.log(green(`Created ${loaded.manifest.name} on your PDS.`))
  console.log(`  ${cyan(result.uri)}`)
  console.log(
    dim(
      `ATStore lists it once it has been reviewed. Check with \`atstore listings\`, or at ${MANAGE_URL}`,
    ),
  )
}

function describeImage(image: { path: string; mimeType: string; bytes: Uint8Array }): string {
  return `${image.path} (${image.mimeType}, ${image.bytes.byteLength} bytes)`
}
