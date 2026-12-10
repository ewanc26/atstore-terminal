# AGENTS.md

## What this is

A standalone TypeScript CLI/TUI client for the public ATStore XRPC API, built with bomb.sh and Clack.

- Default branch: `main`
- Package manager: npm
- Node.js: >= 22

## Read first

- `README.md` — user-facing commands and environment variables
- `src/client/` — the XRPC client, request building and response normalisation
- `src/cli/` — command routing, handlers and output
- `src/tui/` — full-screen renderer, input parsing and session handling

## Working rules

- Use feature branches (`feat/`, `fix/`, `docs/`, `chore/`) and open pull requests.
- Format with `npm run format`; keep Prettier's single quotes and no semicolons.
- Commit as `type(scope): lower-case imperative summary`, e.g. `fix(client): merge root-level listing detail fields`.
- Squash PRs so the final commit subject ends with `(#N)` when a PR number exists.
- Never put credentials in argv, source, tests, or commits. App passwords are read from `ATPROTO_APP_PASSWORD` or a hidden TTY prompt (`atstore login --app-password`), never argv, and are never persisted: only the session tokens are stored, with 0600 permissions.
- Prefer the public XRPC methods listed by `fyi.atstore.server.describe`; do not scrape the website.

## Validation

Run before committing:

```sh
npm run format:check
npm run check
npm test
npm run build
```

`npm test` builds first and runs the compiled Node tests in `dist/test`.

## Allowed agents

Only **Claude** (Anthropic) and **Mistral** (Mistral AI) may be used as coding agents in this repository. This rule supersedes any earlier agent-attribution guidance in this file. This limit keeps the repository's contributor list clean: every agent credited in a commit trailer appears as a contributor. It governs commit metadata only, so outside contributors may use any tool, as long as their commits credit only the agents listed here.

- Agent-assisted commits must credit only one of those agents:
  - `Co-Authored-By: Claude <noreply@anthropic.com>`
  - `Co-Authored-By: Mistral Vibe <vibe@mistral.ai>`
- Allowed agent footers are `🤖 Generated with [Claude Code](https://claude.com/claude-code)` and `🤖 Generated with [Mistral Vibe](https://mistral.ai)`.
- Do not add `Co-Authored-By:` trailers, `Generated with` footers, author names, or committer identities for any other agent or AI tool.
- Do not credit another agent in commit metadata.
