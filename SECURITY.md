# Security Policy

## Threat model & deployment expectations

Stevify is a self-hosted homelab utility designed to run on a **trusted private network (LAN or VPN)**.

- **No built-in authentication:** The review UI and `/api/*` endpoints do not have login or RBAC. **Do not expose port `5318` directly to the public internet.** If you need remote access, put Stevify behind a VPN (e.g., Tailscale/WireGuard) or an authenticating reverse proxy (e.g., Authelia, Authentik, Cloudflare Access, or HTTP Basic Auth over TLS).
- **Credentials & mounts:**
  - Keep `GEMINI_API_KEY` and `PLEX_TOKEN` in a host-only `.env` file (`chmod 600`), never committed to git and never passed as Docker build args.
  - If you prefer live token reading instead of `PLEX_TOKEN`, mount Plex's data directory **read-only** (`:ro`). Stevify reads `PlexOnlineToken` from `Preferences.xml` into memory and never persists it to SQLite, disk, or logs.
  - Because Gemini API calls incur real billing, Stevify starts with the batch queue **on hold** by default. Anyone who can reach the web UI can release the hold or trigger paid generations.
- **Data sent to third parties:** Uploaded reference photos and original audiobook covers are sent to Google's Gemini API for image generation (and stored up to 48 hours on Google's Files API for batch jobs).

## Built-in protections

- Strict filename and path containment checks on image and inbox routes (rejecting `..`, dotfiles, and malformed encodings).
- Request body size limits (`64 KB` for JSON actions, `25 MB` for base64 image uploads) and magic-byte image sniffing (`PNG`, `JPEG`, `WebP`) with `X-Content-Type-Options: nosniff`.
- Allowlisted SQL column names and parameterized prepared statements with `PRAGMA foreign_keys = ON`.
- `/api/state` projects only UI fields and omits internal filesystem paths.

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report it privately via:
- **GitHub Security Advisories:** `https://github.com/anthonynichols/stevify/security/advisories/new`
- **Email:** `hi@anthonynichols.me`

Include a clear description of the issue, steps to reproduce, and any suggested fix. Because this is a personal side project, fixes are best-effort, but valid reports will be acknowledged and addressed as promptly as possible.

### Out of scope

- Missing authentication on the web UI (by design; see deployment expectations above).
- Issues requiring local root/host filesystem write access to `$DATA_DIR` or `$PLEX_DIR`.
- Prompt injection via book titles or user-supplied reroll hints affecting generated image output.
