import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { oauthConfigPath } from '../oauth/index.js'

/**
 * An app-password session. Only the tokens the PDS returned are kept: the app
 * password itself is never written anywhere.
 */
export interface StoredPasswordSession {
  version: 1
  did: string
  handle?: string
  pds: string
  accessJwt: string
  refreshJwt: string
}

/** Kept next to oauth.json, outside the repo. */
export function passwordSessionPath(): string {
  return path.join(path.dirname(oauthConfigPath()), 'app-password-session.json')
}

/** Written atomically with 0600 permissions on POSIX, like the OAuth store. */
export class PasswordSessionStore {
  readonly file: string

  constructor(file = passwordSessionPath()) {
    this.file = file
  }

  async get(): Promise<StoredPasswordSession | undefined> {
    let raw: string
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch (error) {
      if (isNotFound(error)) return undefined
      throw error
    }
    const parsed: unknown = JSON.parse(raw)
    if (!isStoredSession(parsed)) {
      throw new Error(`App-password session file ${this.file} is invalid. Run \`atstore logout\`.`)
    }
    return parsed
  }

  async set(session: StoredPasswordSession): Promise<void> {
    const directory = path.dirname(this.file)
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    const temp = path.join(directory, `.app-password.${randomUUID()}.tmp`)
    await fs.writeFile(temp, JSON.stringify(session, null, 2), { flag: 'wx', mode: 0o600 })
    await fs.rename(temp, this.file)
    await fs.chmod(this.file, 0o600).catch(() => undefined)
  }

  async clear(): Promise<void> {
    await fs.rm(this.file, { force: true })
  }
}

let singleton: PasswordSessionStore | undefined

export function defaultPasswordSessionStore(): PasswordSessionStore {
  singleton ??= new PasswordSessionStore()
  return singleton
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function isStoredSession(value: unknown): value is StoredPasswordSession {
  const data = value as Partial<StoredPasswordSession> | null
  return (
    typeof data === 'object' &&
    data !== null &&
    data.version === 1 &&
    typeof data.did === 'string' &&
    typeof data.pds === 'string' &&
    typeof data.accessJwt === 'string' &&
    typeof data.refreshJwt === 'string' &&
    (data.handle === undefined || typeof data.handle === 'string')
  )
}
