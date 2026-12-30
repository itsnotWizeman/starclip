# StarClip 1.0 — sanitized standalone development source
This directory is the code-only development edition of the independent StarNet fork.
The pre-existing upstream tree and license are preserved. See public/station/UPSTREAM-NOTICE.md and UPSTREAM-LICENSE.txt for code provenance and original visual adapter. No proprietary upstream sprite/art assets are included.

## Run and verify
Node.js 24 or later. Install connector dependencies with `npm ci --prefix mcp`, then run `npm test` and `node --test mcp/*.test.mjs`. Use a fresh private local data directory and an administrator password verifier (scrypt record, 0600); launch `node server.mjs` with `STARCLIP_ADMIN_PASSWORD_FILE` pointing to that verifier. Provider mode is disabled unless explicitly configured. Server listens on loopback only. See source for configuration fields. Never commit or publish deployment data, keys, verifier, private portfolio URLs or customer records.

## Capabilities
Evidence-backed sales pipeline, bounded public web research, independent batch review and concurrent paid admission; structured website proposals become verified private HTML/CSS bundles, real completed text becomes a verified private text artifact. No email sending, deployment, logged-in browser control or unrestricted shell are authorized by the public-web lane. A private live-provider trial and real client/browser/hosting/QA review are still required.

## Release boundary
Public development source is sanitized: private outreach seed, owner-specific upgrade installer, infrastructure identifiers, private links, and business rate are excluded. The owner-only installation archive is deliberately not in this repository. The public code does not perform an in-place VPS upgrade. Existing private data remains on the owner server.
