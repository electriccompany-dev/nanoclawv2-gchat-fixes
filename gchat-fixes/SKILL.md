# Google Chat Fixes

Applies a set of battle-tested fixes to a NanoClaw v2 Google Chat installation that has already had `/add-gchat` run. These fixes enable:

1. **Inbound file attachments** — images, PDFs, and any file a user sends to the bot are now delivered to the agent's workspace
2. **Outbound file sharing** — the bot can send screenshots and files back to the user as inline image cards via a local file server through your tunnel

Without these fixes, Google Chat file attachments silently fail in both directions.

---

## What was broken and why

### Bug 1: Inbound attachments silently dropped (NanoClaw core)

**Root cause:** Google Chat message IDs look like `spaces/XXX/messages/YYY` — they contain forward slashes. NanoClaw's path safety check (`isSafeAttachmentName`) correctly rejects any name with slashes to prevent directory traversal attacks. But it was applied to the message ID used as a *staging directory name*, so every attachment from Google Chat was silently dropped before the agent ever saw it.

**Fix:** `src/session-manager.ts` — sanitize the message ID (replace `/`, `\`, `:` with `_`) before using it as a directory name, rather than rejecting the entire message.

### Bug 2: `media.download` returns 400 (adapter)

**Root cause:** The `@chat-adapter/gchat` adapter calls Google's `media.download` API without the required `?alt=media` query parameter. Google returns a 400 Bad Request with the message `"Invalid value for query parameter 'alt'. It must be set to \"media\""`.

**Fix:** `patches/@chat-adapter__gchat@4.27.0.patch` — adds `alt: "media"` to the `media.download` call.

### Bug 3: Impersonated auth client requests unauthorized scopes (adapter)

**Root cause:** When Domain-Wide Delegation (DWD) is configured, the impersonated auth client requests `chat.spaces`, `chat.spaces.create`, and `chat.messages` scopes. Google Admin Console DWD authorization requires ALL requested scopes to be explicitly allowed. If only `chat.messages` is authorized in the Admin Console, the token request fails with `unauthorized_client`.

**Fix:** `patches/@chat-adapter__gchat@4.27.0.patch` — impersonated auth client now only requests `chat.messages`.

### Bug 4: Outbound file upload blocked by Google (adapter + NanoClaw core)

**Root cause:** Google Chat's `media.upload` API explicitly rejects service account authentication. There is no scope or config that enables it — it requires user OAuth or DWD. This is by design (Google ties uploaded files to a user account for storage quota and audit purposes).

**Fix:** Instead of uploading files to Google's servers, NanoClaw hosts them locally via the webhook server at `/files/:filename` and sends a Google Chat card with the image URL. The card renders inline in the chat. The URL is served through your existing tunnel (ngrok, zrok, Cloudflare, etc.).

---

## Prerequisites

> **New to Google Cloud setup?** See `GOOGLE_CLOUD_SETUP.md` in this skill folder — it's a full walkthrough covering tunnel setup (zrok/ngrok), GCP project, service account, bot configuration, and Domain-Wide Delegation, including common gotchas and a troubleshooting table.

Before running this skill:

1. **`/add-gchat` already installed** — credentials in `.env`, adapter in `src/channels/index.ts`
2. **A public HTTPS tunnel running** — ngrok, zrok, Cloudflare Tunnel, etc. pointing to port 3000
3. **Domain-Wide Delegation configured** in Google Admin Console:
   - GCP Console → Service Account → Advanced Settings → Enable Domain-Wide Delegation → copy Client ID
   - Google Admin Console → Security → API Controls → Domain-Wide Delegation → Add new:
     - Client ID: (your service account client ID)
     - Scope: `https://www.googleapis.com/auth/chat.messages`
4. **`.env` variables set:**
   ```
   GCHAT_IMPERSONATE_USER=you@yourdomain.com
   GCHAT_FILES_URL=https://your-tunnel-url/files
   ```

---

## What could still be missing after applying this skill

- **DWD not set up** — inbound attachments will still fail with `unauthorized_client`. The Admin Console step above is required.
- **Wrong `GCHAT_IMPERSONATE_USER`** — must be an account in your Google Workspace domain (not a personal Gmail). The DWD scope only covers your org's domain.
- **Tunnel not running** — outbound file cards will show broken images. Make sure your tunnel auto-starts (systemd, launchd, etc.).
- **`GCHAT_FILES_URL` not set** — defaults to `https://your-tunnel-url/files`. Must be set to your actual tunnel URL in `.env`.
- **`@chat-adapter/gchat` version mismatch** — this patch targets `4.27.0`. If your installation has a different version, the adapter patch may not apply cleanly. Check `package.json` and re-patch manually if needed.
- **Gmail API not enabled in GCP** — if you also want Gmail MCP, the Gmail API must be enabled in your GCP project.

---

## Apply

Run each step in order. Stop if any step fails and fix it before continuing.

### Step 1: Patch `src/session-manager.ts`

```bash
git apply --check .claude/skills/gchat-fixes/session-manager.patch && \
git apply .claude/skills/gchat-fixes/session-manager.patch && \
echo "session-manager patch applied"
```

If `git apply --check` fails (patch doesn't apply cleanly), apply the change manually:
- Find `extractAttachmentFiles` in `src/session-manager.ts`
- Replace the `if (!isSafeAttachmentName(messageId)) { ... return contentStr; }` block with the sanitization logic from `session-manager.patch`
- Change `messageId` to `safeMessageId` in the `path.join(...)` call below it

### Step 2: Patch `src/webhook-server.ts`

```bash
git apply --check .claude/skills/gchat-fixes/webhook-server.patch && \
git apply .claude/skills/gchat-fixes/webhook-server.patch && \
echo "webhook-server patch applied"
```

If it fails cleanly, apply manually:
- Add `import fs from 'fs';` and `import path from 'path';` at the top
- Add `registerSharedFilesDir` export and `sharedFilesDir` variable
- Add the `/files/:filename` route inside `ensureServer()` before the `/webhook/` route

### Step 3: Copy the fixed `gchat.ts`

```bash
cp .claude/skills/gchat-fixes/gchat.ts src/channels/gchat.ts
echo "gchat.ts copied"
```

Then set these in your `.env`:
```
GCHAT_IMPERSONATE_USER=you@yourdomain.com
GCHAT_FILES_URL=https://your-tunnel-url/files
```

### Step 4: Apply the adapter patch

```bash
cp .claude/skills/gchat-fixes/adapter.patch patches/@chat-adapter__gchat@4.27.0.patch
```

Add to `pnpm-workspace.yaml` under the top-level key (create if missing):
```yaml
patchedDependencies:
  '@chat-adapter/gchat@4.27.0': patches/@chat-adapter__gchat@4.27.0.patch
```

Then reinstall to apply the patch:
```bash
pnpm install
```

Verify the patch was applied:
```bash
grep -r 'alt.*media' node_modules/.pnpm/@chat-adapter+gchat@4.27.0*/node_modules/@chat-adapter/gchat/dist/index.js
```
You should see `{ resourceName, alt: "media" }`.

### Step 5: Create the shared files directory and allowlist

```bash
mkdir -p data/shared-files
```

Add `/home/YOUR_USERNAME` (or the NanoClaw home directory) to `~/.config/nanoclaw/mount-allowlist.json`:
```json
{
  "allowedRoots": [
    {
      "path": "/home/YOUR_USERNAME",
      "allowReadWrite": true,
      "description": "User home directory"
    }
  ],
  "blockedPatterns": [],
  "nonMainReadOnly": true
}
```

### Step 6: Build and restart

```bash
pnpm run build
# Linux:
systemctl --user restart "$(. setup/lib/install-slug.sh && systemd_unit)"
# macOS:
launchctl kickstart -k gui/$(id -u)/$(. setup/lib/install-slug.sh && launchd_label)
```

### Step 7: Verify

Send an image to your Google Chat bot. It should respond acknowledging it can see the file. Then ask it to take a screenshot — it should appear as an inline image card in the chat.

---

## Files in this skill

| File | Purpose |
|------|---------|
| `SKILL.md` | This file |
| `GOOGLE_CLOUD_SETUP.md` | Full Google Cloud + tunnel setup guide with gotchas |
| `session-manager.patch` | Fix for inbound attachment path safety (Bug 1) |
| `webhook-server.patch` | Adds `/files/:filename` static file endpoint (Bug 4) |
| `gchat.ts` | Fixed `src/channels/gchat.ts` with DWD and file serving config |
| `adapter.patch` | Patches `@chat-adapter/gchat@4.27.0` (Bugs 2, 3, 4) |
