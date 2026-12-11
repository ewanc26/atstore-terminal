import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { oauthConfigPath } from '../oauth/store.js'

// An occasional one-line support hint, printed to stderr only for an interactive, non-JSON command. Shown no sooner than
// two weeks after the first run and at most once every 180 days. Set ATSTORE_NO_SUPPORT_NOTICE=1 to hide it for good.

export const FIRST_RUN_DELAY_MS = 14 * 24 * 60 * 60 * 1000
export const SHOW_INTERVAL_MS = 180 * 24 * 60 * 60 * 1000

export interface SupportState {
  firstSeenMs?: number
  lastShownMs?: number
}

/** Pure rule: whether the hint is due. */
export function isDue(state: SupportState, nowMs: number): boolean {
  if (state.firstSeenMs === undefined) return false
  if (nowMs - state.firstSeenMs < FIRST_RUN_DELAY_MS) return false
  return state.lastShownMs === undefined || nowMs - state.lastShownMs >= SHOW_INTERVAL_MS
}

/** Parses the saved state; anything malformed yields an empty state rather than an error. */
export function parseState(raw: string | undefined): SupportState {
  if (!raw) return {}
  try {
    const data: unknown = JSON.parse(raw)
    if (typeof data !== 'object' || data === null) return {}
    const d = data as Record<string, unknown>
    const ms = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
    const state: SupportState = {}
    const first = ms(d.firstSeenMs)
    const last = ms(d.lastShownMs)
    if (first !== undefined) state.firstSeenMs = first
    if (last !== undefined) state.lastShownMs = last
    return state
  } catch {
    return {}
  }
}

/** The state file sits beside the OAuth config, so ATSTORE_CONFIG_DIR moves it too. */
export function supportStatePath(): string {
  return path.join(path.dirname(oauthConfigPath()), 'support-notice.json')
}

/**
 * Records the first run, and writes the hint to `out` when it is due. Returns true if the hint was written. Never throws:
 * a broken state file or an unwritable folder just means no hint.
 */
export function maybeShowSupportHint(
  out: { write(s: string): unknown },
  options: { interactive: boolean; env?: NodeJS.ProcessEnv; nowMs?: number; statePath?: string },
): boolean {
  const env = options.env ?? process.env
  const now = options.nowMs ?? Date.now()
  const file = options.statePath ?? supportStatePath()
  try {
    const state = existsSync(file) ? parseState(readFileSync(file, 'utf8')) : {}
    state.firstSeenMs ??= now
    const show = options.interactive && !env.ATSTORE_NO_SUPPORT_NOTICE && isDue(state, now)
    if (show) {
      state.lastShownMs = now
      out.write(
        'atstore is free and open source. If you find it useful, the support links are in the README. ' +
          'Hide this with ATSTORE_NO_SUPPORT_NOTICE=1.\n',
      )
    }
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(state))
    return show
  } catch {
    return false
  }
}
