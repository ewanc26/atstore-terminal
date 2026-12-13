import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  FIRST_RUN_DELAY_MS,
  SHOW_INTERVAL_MS,
  isDue,
  maybeShowSupportHint,
  parseState,
} from '../support/notice.js'

const DAY = 24 * 60 * 60 * 1000
const T0 = 1_000_000_000_000

test('no hint before the first run is recorded, and none in the first two weeks', () => {
  assert.equal(isDue({}, T0 + 1000 * DAY), false)
  assert.equal(isDue({ firstSeenMs: T0 }, T0 + FIRST_RUN_DELAY_MS - 1), false)
  assert.equal(isDue({ firstSeenMs: T0 }, T0 + FIRST_RUN_DELAY_MS), true)
})

test('at most once every 180 days', () => {
  const shown = T0 + FIRST_RUN_DELAY_MS
  assert.equal(isDue({ firstSeenMs: T0, lastShownMs: shown }, shown + SHOW_INTERVAL_MS - 1), false)
  assert.equal(isDue({ firstSeenMs: T0, lastShownMs: shown }, shown + SHOW_INTERVAL_MS), true)
})

test('damaged state is ignored rather than thrown', () => {
  assert.deepEqual(parseState('not json'), {})
  assert.deepEqual(parseState('[1,2]'), {})
  assert.deepEqual(parseState('{"firstSeenMs":"soon","lastShownMs":-4}'), {})
})

test('writes nothing when not interactive, and records the first run', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'atstore-support-'))
  try {
    const file = path.join(dir, 'support-notice.json')
    let out = ''
    const sink = { write: (s: string) => ((out += s), true) }
    assert.equal(
      maybeShowSupportHint(sink, { interactive: false, nowMs: T0, statePath: file }),
      false,
    )
    assert.equal(out, '')
    assert.equal(parseState(readFileSync(file, 'utf8')).firstSeenMs, T0)
    assert.equal(
      maybeShowSupportHint(sink, {
        interactive: true,
        nowMs: T0 + FIRST_RUN_DELAY_MS,
        statePath: file,
      }),
      true,
    )
    assert.match(out, /README/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the environment variable hides it for good', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'atstore-support-'))
  try {
    const file = path.join(dir, 'support-notice.json')
    writeFileSync(file, JSON.stringify({ firstSeenMs: T0 }))
    const shown = maybeShowSupportHint(
      { write: () => true },
      {
        interactive: true,
        env: { ATSTORE_NO_SUPPORT_NOTICE: '1' },
        nowMs: T0 + 400 * DAY,
        statePath: file,
      },
    )
    assert.equal(shown, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
