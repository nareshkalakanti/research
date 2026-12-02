---
name: Project safety rules
alwaysApply: true
---

# Safety rules for this project (read before every answer)

## Databases in data/*.db — read-only unless told otherwise
- The app (`next dev`, port 3000) keeps long-lived write connections open to the SQLite files in `data/`.
- A second writer on `data/governance.db` has corrupted it twice. Never open it for writing from scripts, the terminal or a REPL.
- Always open databases READ-ONLY:
  - Python: `sqlite3.connect("file:data/governance.db?mode=ro", uri=True)`
  - CLI: `sqlite3 -readonly data/governance.db`
  - Node (better-sqlite3): `new Database("data/governance.db", { readonly: true })`
- Never run INSERT, UPDATE, DELETE, DROP, ALTER, VACUUM or `.recover` on files in `data/` while the dev server runs. Changes go through the app's API or app code.
- In app code, write governance.db only via `getGovernanceWriteDb()` / `sharedGovernanceDb()` in `src/lib/governance-write.ts`.
- Never delete `*.db-wal` or `*.db-shm` files.
- Before any risky database work, copy the .db file and its -wal/-shm files somewhere safe first.

## Files and secrets
- Never print, copy or send the values in `.env.local` (API keys, session cookies). Mention variable names only.
- Do not delete files or folders unless the user asked for that exact deletion.
- Do not run `git push`, `git reset --hard`, `git clean`, `rm -rf` or force operations unless the user asked.

## How to work
- Build only what was asked. Propose extra changes instead of making them.
- This uses a new Next.js version with breaking changes: check `node_modules/next/dist/docs/` before writing Next.js code.
- Before changing code, read the file first. After changing it, say exactly which files changed.
- If unsure, ask instead of guessing.
