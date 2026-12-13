<p align="center">
  <img src="assets/logo.svg" alt="atstore-terminal" width="160">
</p>

<p align="center">
  <a href="https://github.com/ewanc26/atstore-terminal/actions/workflows/ci.yml"><img src="https://github.com/ewanc26/atstore-terminal/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/ewanc26/atstore-terminal/releases/latest"><img src="https://img.shields.io/github/v/release/ewanc26/atstore-terminal?sort=semver" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/ewanc26/atstore-terminal?label=licence" alt="AGPL-3.0"></a>
  <a href="https://github.com/sponsors/ewanc26"><img src="https://img.shields.io/github/sponsors/ewanc26?logo=githubsponsors&logoColor=white&label=sponsors" alt="Sponsor"></a>
</p>

# atstore-terminal

A CLI and full-screen TUI for [at-store](https://atstore.fyi/en/about), the open directory of Atmosphere apps.

![atstore-terminal full-screen TUI showing the ATStore directory](assets/tui.png)

Listings are public records on their makers' PDSes: Lexicon Community `community.lexicon.app.entry` and `community.lexicon.app.profile` records, plus the original `fyi.atstore.listing.detail` records, which remain readable. This tool talks to the public [XRPC API](https://atstore.fyi/developers/atproto) — no account needed to browse — and can optionally publish a review to your own PDS.

Built with [bomb.sh](https://bomb.sh): `@bomb.sh/router` for typed command routing, `@bomb.sh/args` for the TUI command bar, `@bomb.sh/tty` for the full-screen renderer, and `@clack/prompts` for the guided prompts.

## Install

```sh
npm install
npm run build
npm link        # makes `atstore` available on your PATH
```

Requires Node.js 22 or newer. Set `ATSTORE_URL` to point at a different ATStore deployment (defaults to `https://atstore.fyi`).

## Usage

```sh
atstore                         # guided prompts (Clack)
atstore tui                     # full-screen browser
atstore tui "bluesky client"     # open with a query

atstore search "bluesky client" --sort rating --tag social
atstore list --data app.bsky --has open-source --limit 50
atstore show @mu.social --reviews
atstore reviews "Witchsky" --all
atstore tags --pages 4
atstore describe

atstore login you.bsky.social     # OAuth via your own PDS
atstore login you.bsky.social --app-password   # fallback if OAuth can't be used
atstore whoami                    # inspect the stored session
atstore listings                  # your listings and whether ATStore lists them
atstore logout                    # revoke and remove it

atstore --json search "mu" --limit 5   # machine-readable output
```

### Reviewing a listing

`atstore review` builds the `fyi.atstore.listing.review` record described in the [developer docs](https://atstore.fyi/developers/atproto). Without `--post` it prints the record as JSON so you can inspect or publish it yourself.

To publish it to your own PDS, sign in once with OAuth. This works with `bsky.social` and self-hosted PDSes because the handle's DID document is used to discover its authorisation server:

```sh
atstore login you.example
# your browser opens the PDS authorisation page, then redirects to a loopback port

atstore review @mu.social --rating 5 --text "Lovely client" --post
```

The CLI requests the app-password-equivalent `atproto transition:generic` scope, stores refresh tokens and DPoP keys in your OS config directory with `0600` permissions, and refreshes access tokens as needed. Set `ATSTORE_CONFIG_DIR` to keep that file somewhere else. No token is placed in argv or committed to the repo.

#### App passwords (fallback)

OAuth is recommended. If it can't be used (say your PDS doesn't support it, or there's no browser to finish it in), you can sign in with an [app password](https://bsky.app/settings/app-passwords) instead:

```sh
atstore login you.example --app-password
# prompts for the app password with hidden input
```

The CLI finds your PDS from your handle, exchanges the app password for session tokens once, and stores only those tokens (in `app-password-session.json`, next to the OAuth file, with `0600` permissions). The app password itself is never written to disk or accepted as an argument. Expired access tokens are refreshed automatically. `atstore whoami` shows which method is active, and `atstore logout` ends the session on the server and removes the file.

Whichever you signed in with last is used: an app-password sign-in replaces a stored OAuth session, and the other way around. Without a terminal to prompt in, `--app-password` reads `ATPROTO_APP_PASSWORD` from the environment.

You can also skip `login` and set environment variables for a single run:

```sh
export ATPROTO_IDENTIFIER=you.example
export ATPROTO_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
# optional: found from your handle when unset, falling back to https://bsky.social
export ATPROTO_PDS=https://your-pds.example

atstore review @mu.social --rating 5 --text "Lovely client" --post
```

`review --post` uses a stored OAuth session first, then a stored app-password session, then those environment variables. The tool creates the required `fyi.atstore.profile` record at rkey `self` if it does not exist.

### Updating your listings

`atstore listing` changes a listing in your own repo, using the same sign-in as reviews. Without `--post` it shows what would change; with `--post` it writes the record back to your PDS.

```sh
atstore listing "My App" --url https://example.com/app
atstore listing "My App" --link source=https://github.com/you/app --unlink donate --post
atstore listing "My App" --icon icon.png --hero hero.png --post
```

| Option                 | Change                                                                        |
| ---------------------- | ----------------------------------------------------------------------------- |
| `--url <url>`          | The listing's main URL (`externalUrl`)                                        |
| `--tagline <text>`     | The one-line summary                                                          |
| `--description <text>` | The full description                                                          |
| `--link type=url`      | Set the link of that type, replacing any already there (repeatable)           |
| `--unlink type`        | Remove every link of that type (repeatable)                                   |
| `--icon <file>`        | Replace the icon: square, up to 2 MB                                          |
| `--hero <file>`        | Replace the hero image: up to 12 MB; ATStore asks for 16:9, at least 1600×900 |

A name, slug or URL is matched against your own repo first, so listings that aren't in the directory yet can be updated too. Images may be PNG, JPEG, WebP, GIF or SVG, and one that's already on the listing isn't uploaded again.

Every other field, such as screenshots and categories, is kept as it is. The write uses `swapRecord`, so it fails rather than overwrite an edit made since it read the record. Listings in someone else's repo are refused; pass an `at://` URI when a name matches several listings.

Updating a **rejected** listing this way doesn't send it back for review: ATStore keeps it rejected until you save it in its own editor. The editor keeps the images you set here, so open the listing from https://atstore.fyi/products/manage and save it once.

### Checking listing status

`atstore listings` reads every `fyi.atstore.listing.detail` record in your repo and asks ATStore about each one. It uses the signed-in account, or any handle or DID you pass, and needs no sign-in for that.

```sh
atstore listings
atstore --json listings you.example
```

| Status             | Meaning                                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `live`             | In the directory and matching your record                                                                                                            |
| `outdated`         | In the directory, but still showing an older name, tagline, description or URL; this usually catches up within minutes of an edit                    |
| `not in directory` | ATStore shows verified listings only, so a new record waits here until it has been reviewed. Track the review at https://atstore.fyi/products/manage |
| `error`            | ATStore could not be reached                                                                                                                         |

### Submitting a new listing

`atstore submit` creates a listing in your repo from a JSON file. Image paths are relative to that file. Without `--post` it validates the file, reads the images and prints the record. With `--post` it uploads the images as blobs and creates the record. It refuses when your repo already has a listing with the same slug or name; use `atstore listing` to change one.

```json
{
  "name": "My App",
  "tagline": "One line about it",
  "description": "A longer description.",
  "externalUrl": "https://example.com/app",
  "icon": "icon.png",
  "heroImage": "hero.png",
  "screenshots": ["screen-1.png"],
  "categorySlug": ["apps/bluesky/tool"],
  "appTags": ["developer"],
  "links": [{ "type": "source", "url": "https://github.com/you/app" }]
}
```

```sh
atstore submit my-app/listing.json
atstore submit my-app/listing.json --post
```

`name`, `tagline`, `externalUrl`, `icon` and `categorySlug` are required. `slug` defaults to the name in lower case with hyphens, and `productAccountDid` defaults to your own DID. Images may be PNG, JPEG, WebP, GIF or SVG, up to 2 MB for the icon and 12 MB for the others.

## TUI keys

| Key                    | Action                                                         |
| ---------------------- | -------------------------------------------------------------- |
| `↑` / `↓` or `j` / `k` | Move through listings or scroll details                        |
| `enter`                | Open the selected listing                                      |
| `r`                    | Toggle reviews                                                 |
| `/` or `s`             | Search; flags work, e.g. `/bluesky --tag social --sort rating` |
| `o`                    | Open the listing in your browser                               |
| `esc`                  | Go back                                                        |
| `q` / `ctrl-c`         | Quit                                                           |

## API

The client uses these public endpoints:

| NSID                                   | Use                     |
| -------------------------------------- | ----------------------- |
| `fyi.atstore.server.describe`          | Capabilities and limits |
| `fyi.atstore.directory.searchListings` | Search and filters      |
| `fyi.atstore.directory.getListing`     | Listing detail          |
| `fyi.atstore.reviews.listForListing`   | Reviews                 |

The current deployment returns the listing card under `listing` and detail fields (URL, description, links, timestamps) at the response root. `ATStoreClient.getListing()` merges both the current and older response shapes.

## Development

```sh
npm run format:check
npm run check
npm test
npm run build
npm run dev -- search mu        # run TypeScript directly
```

Layout:

- `src/cli.ts` — thin executable entrypoint
- `src/cli/` — router, schemas, handlers, output and listing resolution
- `src/client/` — XRPC client, request building and response normalisation
- `src/directory/` — shared directory helpers such as tag counts
- `src/format/` — terminal width, tables and detail rendering
- `src/interactive/` — Clack guided flows
- `src/oauth/` — loopback OAuth login, secure token storage and session restore
- `src/password/` — app-password fallback: handle-to-PDS lookup, session tokens and refresh
- `src/review/` — review records, auth selection and PDS publishing
- `src/tui/` — `@bomb.sh/tty` frame, input parsing and session
- `src/types/` — API types grouped by domain
- `src/test/` — compiled Node tests

## Support

If you find this project useful, consider supporting its development:

[![Ko-fi](https://img.shields.io/badge/Ko--fi-F16061?style=for-the-badge&logo=ko-fi&logoColor=white)](https://ko-fi.com/ewancroft)
[![GitHub Sponsors](https://img.shields.io/badge/GitHub%20Sponsors-30363D?style=for-the-badge&logo=github&logoColor=white)](https://github.com/sponsors/ewanc26)
[![Liberapay](https://img.shields.io/badge/Liberapay-A60000?style=for-the-badge&logo=liberapay&logoColor=white)](https://liberapay.com/ewanc26/)

For bugs, open an issue with the command you ran, your Node version, and the full error. Please do not include app passwords or tokens.

## Trademark

ATStore and the at·store wordmark belong to the Atproto Community Collective. This is an independent client and is not affiliated with or endorsed by the directory.

## Licence

[GNU AGPL-3.0](LICENSE).

## Credits

ATStore is built by [Andrew Lisowski](https://github.com/hipstersmoothie) and maintained by the [AT Protocol Community](https://discourse.atprotocol.community).
