#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { main } from './cli/dispatch.js'

// Compare real paths: `npm link` and other installs run this file through a
// symlink, and on macOS /tmp is itself a symlink to /private/tmp.
function isEntryPoint(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url
  } catch {
    return false
  }
}

if (isEntryPoint()) {
  process.exitCode = await main()
}
