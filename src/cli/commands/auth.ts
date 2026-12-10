import process from 'node:process'
import { isCancel, password } from '@clack/prompts'
import { cyan, dim, green, yellow } from '../../style.js'
import {
  defaultOAuthStore,
  describeOAuthSession,
  loginWithOAuth,
  signOutOAuth,
} from '../../oauth/index.js'
import {
  createPasswordSession,
  defaultPasswordSessionStore,
  deletePasswordSession,
} from '../../password/index.js'

export interface LoginOptions {
  appPassword?: boolean
}

export async function loginCommand(handle: string, options: LoginOptions = {}): Promise<void> {
  if (options.appPassword) {
    await loginWithAppPassword(handle)
    return
  }

  const session = await loginWithOAuth(handle)
  // The most recent sign-in wins: drop any app-password session.
  const passwordStore = defaultPasswordSessionStore()
  const previous = await passwordStore.get().catch(() => undefined)
  if (previous) await deletePasswordSession(previous)
  await passwordStore.clear()

  console.log(green(`Signed in as ${session.did}`))
  console.log(dim('OAuth tokens are stored outside this repo with 0600 permissions.'))
}

/**
 * The fallback for when OAuth can't be used. The app password is read from a
 * hidden prompt (or ATPROTO_APP_PASSWORD when there is no terminal), sent once
 * to the PDS, and never stored: only the session tokens are kept.
 */
async function loginWithAppPassword(handle: string): Promise<void> {
  console.error(
    yellow(
      'App passwords are a fallback. OAuth (`atstore login <handle>`) is recommended: it gives atstore narrower, revocable access.',
    ),
  )

  const appPassword = await readAppPassword()
  const session = await createPasswordSession(handle, appPassword)
  await defaultPasswordSessionStore().set(session)
  // The most recent sign-in wins: revoke and remove any stored OAuth session,
  // only once the app-password sign-in has succeeded.
  if (await defaultOAuthStore().getCurrentDid()) await signOutOAuth()

  console.log(
    green(`Signed in as ${session.handle ?? session.did} (${session.did}) with an app password`),
  )
  console.log(dim(`PDS: ${session.pds}`))
  console.log(
    dim('Session tokens are stored outside this repo with 0600 permissions; the password is not.'),
  )
}

async function readAppPassword(): Promise<string> {
  if (!process.stdin.isTTY) {
    const fromEnv = process.env.ATPROTO_APP_PASSWORD
    if (fromEnv) return fromEnv
    throw new Error(
      'No terminal to prompt in. Set ATPROTO_APP_PASSWORD to sign in non-interactively.',
    )
  }

  const value = await password({
    message: 'App password (create one in your account settings)',
    validate: (input) => (input?.trim() ? undefined : 'Enter an app password'),
  })
  if (isCancel(value)) throw new Error('Sign-in cancelled.')
  return value.trim()
}

export async function logoutCommand(): Promise<void> {
  let signedOut = false

  if (await defaultOAuthStore().getCurrentDid()) {
    const { did, revoked } = await signOutOAuth()
    console.log(green(`Signed out ${did}`))
    if (!revoked)
      console.log(dim('Local session removed; the server could not be reached to revoke it.'))
    signedOut = true
  }

  const passwordStore = defaultPasswordSessionStore()
  const stored = await passwordStore.get().catch(() => undefined)
  if (stored) {
    const revoked = await deletePasswordSession(stored)
    console.log(green(`Signed out ${stored.handle ?? stored.did} (app password)`))
    if (!revoked)
      console.log(dim('Local session removed; the server could not be reached to end it.'))
    signedOut = true
  }
  // Also clears a file too damaged to read.
  await passwordStore.clear()

  if (!signedOut) throw new Error('No session is stored.')
}

export async function whoamiCommand(): Promise<void> {
  if (await defaultOAuthStore().getCurrentDid()) {
    const info = await describeOAuthSession()
    console.log(cyan(info.did))
    console.log(`method:  OAuth`)
    console.log(`issuer:  ${info.issuer}`)
    console.log(`audience: ${info.audience}`)
    console.log(`scope:   ${info.scope}`)
    if (info.expiresAt) console.log(`expires: ${info.expiresAt.toISOString()}`)
    return
  }

  const stored = await defaultPasswordSessionStore().get()
  if (stored) {
    console.log(cyan(stored.did))
    console.log(`method:  app password (fallback)`)
    if (stored.handle) console.log(`handle:  ${stored.handle}`)
    console.log(`pds:     ${stored.pds}`)
    return
  }

  throw new Error('No session is stored. Run `atstore login <handle>` first.')
}
