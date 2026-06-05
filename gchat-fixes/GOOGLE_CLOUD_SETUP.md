# Google Cloud Setup Guide for NanoClaw Google Chat

This guide walks through every Google Cloud and Google Workspace step needed to connect NanoClaw to Google Chat. Follow in order — each section depends on the previous one.

---

## What you'll need when you're done

- A GCP project with Google Chat API enabled
- A service account with a JSON key
- A Google Chat bot configured with your webhook URL
- (Optional) Domain-Wide Delegation for inbound file attachments

Estimated time: 20–30 minutes the first time.

---

## Part 0: Tunnel Setup (Required First)

Google Chat sends events to your bot via an HTTPS webhook. Your NanoClaw instance runs locally, so you need a tunnel that gives it a stable public HTTPS URL.

**You need this before configuring the bot in GCP** — the webhook URL must exist when you fill in the Configuration tab.

### Environment context

This guide was written and tested on the following setup:

- **OS:** Windows 11 with WSL2 running Ubuntu 26.04
- **Network:** Standard home/office WiFi, no VPN, no proxy, no corporate firewall
- **Machine:** Desktop PC (not a server or VPS)
- **Interface:** Terminal only — no desktop GUI inside WSL

If you're running on a VPS, macOS, or behind a corporate proxy, some steps (especially the systemd service and package install) may differ.

---

### Recommended: zrok.io (free, stable URL)

zrok gives you a permanent named URL that survives restarts — the same URL every time your machine boots. This is what this guide uses and has been verified to work end-to-end.

#### Install

The official package repo may not support your Ubuntu version. Install the binary directly instead:

```bash
curl -sSL https://github.com/openziti/zrok/releases/download/v2.0.4/zrok_2.0.4_linux_amd64.tar.gz -o /tmp/zrok.tar.gz
tar -xzf /tmp/zrok.tar.gz -C /tmp zrok2
mkdir -p ~/bin && mv /tmp/zrok2 ~/bin/zrok
export PATH="$HOME/bin:$PATH"
# Make it permanent:
echo 'export PATH="$HOME/bin:$PATH"' >> ~/.bashrc
```

> **Why not `apt install zrok`?** The official package repo returns 404 on newer Ubuntu versions. The binary download above works on any Linux.

#### Enable your account

Create a free account at **zrok.io**, copy your enable token from the dashboard, then:

```bash
zrok enable <your-account-token>
```

If you see `"you already have an enabled environment"` — you're already set, skip this step.

#### Reserve a permanent name

This reserves a stable URL like `https://mybot.shares.zrok.io` permanently on the zrok.io servers:

```bash
zrok create name mybot --namespace-token public
```

#### Start the tunnel

```bash
zrok share public http://localhost:3000 -n public:mybot --headless
```

Output should show: `{"frontend_endpoints":["mybot.shares.zrok.io"],...}`

Your stable webhook URL is: **`https://mybot.shares.zrok.io`**

#### Run as a systemd service (auto-start on WSL boot)

```ini
# ~/.config/systemd/user/zrok-gchat.service
[Unit]
Description=zrok tunnel for Google Chat webhook
After=network.target

[Service]
Type=simple
ExecStart=/home/YOUR_USERNAME/bin/zrok share public http://localhost:3000 -n public:mybot --headless
Restart=always
RestartSec=5
Environment=HOME=/home/YOUR_USERNAME
Environment=PATH=/home/YOUR_USERNAME/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable zrok-gchat.service
systemctl --user start zrok-gchat.service
systemctl --user status zrok-gchat.service  # should show "active (running)"
```

Set in `.env`:
```
GCHAT_FILES_URL=https://mybot.shares.zrok.io/files
```

---

### zrok v2 Gotchas — commands that don't work and why

zrok changed significantly between v1 and v2. Most documentation and AI suggestions reference v1 commands that no longer exist. Here's what you'll hit:

| What you might try | What happens | Why it fails | What to do instead |
|-------------------|-------------|-------------|-------------------|
| `zrok reserve public` | `Error: unknown command "reserve"` | `reserve` was removed in v2 | Use `zrok create name` + `zrok share public -n public:name` |
| `zrok create share --open --share-token mybot` | Creates a **private** share, not a public HTTP endpoint | `create share` in v2 only makes private (zrok-to-zrok) shares | Use `zrok create name` for the URL, then `zrok share public` to start it |
| `zrok share public ... --name-selection mybot` | `409 Conflict: error finding namespace with token 'mybot'` | `--name-selection` selects which zrok **frontend infrastructure** to use, not your share name | The correct flag format is `-n public:mybot` |
| `zrok share public ... --headless --subordinate` | `Error: if any flags in the group [headless subordinate] are set none of the others can be` | These two flags are mutually exclusive in v2 | Use `--headless` to run standalone, or `--subordinate` to attach to the agent daemon |
| `zrok agent start --headless` | `Error: unknown flag: --headless` | The agent doesn't have a `--headless` flag | Just run `zrok agent start` or background it with `nohup zrok agent start &` |
| `zrok share public` with agent (`--subordinate`) | Share gets a random token (e.g. `pk3c8ph2izap`) that changes every restart | The agent doesn't save subordinate shares to its registry — they're ephemeral | Create a reserved name first with `zrok create name`, then use `-n public:myname` |
| `apt install zrok` | `Unable to locate package zrok` | Package repo doesn't cover newer Ubuntu releases | Download binary directly from GitHub releases |

#### The key insight for stable URLs in zrok v2

In v2, a stable public URL requires **two separate steps** that are easy to confuse:

1. **Reserve the name** (one time, persists forever on zrok servers):
   ```bash
   zrok create name mybot --namespace-token public
   ```

2. **Start the tunnel using that name** (every time NanoClaw runs):
   ```bash
   zrok share public http://localhost:3000 -n public:mybot --headless
   ```

The name is permanent. The tunnel process must be running for traffic to flow. The systemd service in the section above handles step 2 automatically on boot.

---

### Alternative: ngrok (free tier, URL changes on restart)

ngrok is simpler to set up but the free tier gives you a random URL every restart — you'd have to update the GCP Console webhook URL each time. Use ngrok if you just want to test, use zrok for production.

1. Create a free account at **ngrok.com** and install the CLI
2. Authenticate: `ngrok config add-authtoken <your-token>`
3. Start the tunnel: `ngrok http 3000`
4. Copy the `https://` URL shown — paste this as your webhook URL in GCP

> **Note:** With free ngrok, you must update the webhook URL in GCP Console every time your machine restarts. ngrok paid plans offer stable URLs.

---

## Part 1: GCP Project

### 1.1 Create or select a project

Go to **console.cloud.google.com**.

- Top-left dropdown → **New Project** if you don't have one yet
- Name it anything (e.g. `NanoClaw`)
- Note your **Project ID** — you'll need it

> **Tip:** If your Google account is part of a Google Workspace org (e.g. yourcompany.com), create the project under that org. This enables the "Internal" option later and avoids verification requirements.

---

## Part 2: Enable Google Chat API

1. **APIs & Services → Library**
2. Search: `Google Chat API`
3. Click it → **Enable**

---

## Part 3: Service Account

The service account is how NanoClaw authenticates to Google as a bot — it's a non-human identity that can send/receive messages.

### 3.1 Create the service account

1. **IAM & Admin → Service Accounts**
2. **+ Create Service Account**
3. Name: `nanoclawbot` (or anything you like)
4. Description: `NanoClaw Google Chat bot`
5. Click **Create and Continue**
6. Skip the role assignment steps (click **Continue** → **Done**)

### 3.2 Download the JSON key

1. Click on your new service account
2. **Keys** tab → **Add Key → Create new key**
3. Format: **JSON**
4. Download the file — keep it safe, this is your bot's credentials

The JSON file looks like:
```json
{
  "type": "service_account",
  "project_id": "your-project",
  "private_key_id": "...",
  "private_key": "-----BEGIN RSA PRIVATE KEY-----\n...",
  "client_email": "nanoclawbot@your-project.iam.gserviceaccount.com",
  "client_id": "...",
  ...
}
```

Copy the entire JSON content. In NanoClaw's `.env`, set:
```
GCHAT_CREDENTIALS={"type":"service_account",...}
```
(paste the JSON on a single line as the value)

---

## Part 4: Configure the Google Chat Bot

This is where you give your bot a name, avatar, and tell Google where to send messages.

### 4.1 Go to the Configuration tab

1. **APIs & Services → Google Chat API**
2. Click the **Configuration** tab

### 4.2 App Information

| Field | Value |
|-------|-------|
| App name | `My Bot` (or your preferred name) |
| Avatar URL | Any public HTTPS image URL (PNG, square, 256×256+). Leave blank for a default icon. |
| Description | Optional. Shown in the bot's About tab. |

> **Note:** "Build this Chat app as a Workspace add-on" — leave checked if you only want users in your org to use it. Unchecking makes it a public app and requires Marketplace listing. **You can't reverse this**, so leave it checked.

### 4.3 Interactive features

- **Enable Interactive features**: ON
- **Join spaces and group conversations**: check this if you want the bot to work in group spaces (not just DMs)

### 4.4 Connection settings

- Select **HTTP endpoint URL**
- Under **Triggers**: select **Use a common HTTP endpoint URL for all triggers**
- Paste your webhook URL:
  ```
  https://your-tunnel-url/webhook/gchat
  ```
  Replace `your-tunnel-url` with your zrok/ngrok URL from Part 0 (must be HTTPS)

### 4.5 Visibility

- Check **Make this Chat app available to specific people and groups**
- Add your email address (and anyone else who should be able to use the bot)
- Note: changes can take up to 24 hours to propagate

### 4.6 Save

Click **Save** at the bottom. You should see "Configuration saved" confirmation.

---

## Part 5: Domain-Wide Delegation (for inbound file attachments)

DWD lets the service account impersonate you specifically for reading Google Chat attachments. Without this, files you send to the bot are silently dropped.

**Why it's needed:** Google Chat attachments are owned by the user who uploaded them. The service account can't download them without acting as that user. DWD grants this permission for the `chat.messages` scope only — nothing else.

### 5.1 Enable DWD on the service account (GCP)

1. **IAM & Admin → Service Accounts → click your service account**
2. **Advanced settings** (expand the section)
3. Under **Domain-wide Delegation**, note the **Client ID** (a long number like `123456789012345678901`)
4. DWD is already enabled if a Client ID is shown. If not, check the "Enable Google Workspace Domain-wide Delegation" checkbox and save.

### 5.2 Authorize the scope (Google Admin Console)

This step requires Google Workspace admin access.

1. Go to **admin.google.com**
2. **Security → Access and data control → API controls**
3. Click **Manage Domain Wide Delegation**
4. Click **Add new**
5. Fill in:
   - **Client ID**: paste the number from step 5.1
   - **OAuth scopes**: `https://www.googleapis.com/auth/chat.messages`
6. Click **Authorize**

> **Important:** Only add the scope `chat.messages`. Adding extra scopes that aren't also authorized here will cause `unauthorized_client` errors.

### 5.3 Set the env var in NanoClaw

In your `.env` file:
```
GCHAT_IMPERSONATE_USER=you@yourdomain.com
```

Must be a real user in your Google Workspace org — not a service account email, and not a personal Gmail.

> **Propagation:** DWD changes can take 5–15 minutes to take effect. If you get `unauthorized_client` errors right after setting this up, wait and retry.

---

## Part 6: Verify everything works

### Checklist

- [ ] Tunnel running with stable HTTPS URL
- [ ] Google Chat API enabled in GCP
- [ ] Service account created + JSON key downloaded
- [ ] `GCHAT_CREDENTIALS` set in `.env`
- [ ] Chat bot configured in GCP Console (name, endpoint URL, visibility)
- [ ] NanoClaw running
- [ ] `/add-gchat` skill run in Claude Code
- [ ] `/init-first-agent` run — you received a welcome DM from the bot
- [ ] `gchat-fixes` skill applied
- [ ] (DWD) Client ID authorized in Google Admin Console with `chat.messages` scope
- [ ] (DWD) `GCHAT_IMPERSONATE_USER` set in `.env`

### Test sequence

1. Send a text message to the bot → it should respond
2. Send an image → bot should describe what it sees
3. Ask the bot to take a screenshot → image card should appear inline in chat

### Tip: keep your agent workspace tidy

When the bot takes screenshots they save to its workspace folder by default, which can clutter the root over time. Consider adding this to your agent group's `CLAUDE.local.md` so it saves them to a dedicated subfolder:

```markdown
## Screenshots
Always save screenshots to `/workspace/agent/screenshots/`. Never save them directly to the workspace root.
```

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| Bot doesn't respond at all | Tunnel down or wrong endpoint URL | Check tunnel is running; verify URL in GCP Console |
| `401 Unauthorized` on startup | Bad credentials | Re-check `GCHAT_CREDENTIALS` in `.env` (must be the full JSON, single line) |
| `unauthorized_client` on file download | DWD not propagated or wrong scope | Wait 15 min; check Admin Console has exactly `chat.messages` |
| Files not arriving in agent workspace | `gchat-fixes` skill not applied | Apply `session-manager.patch` |
| Outbound images show broken card | Tunnel URL wrong or tunnel down | Check `GCHAT_FILES_URL` in `.env`; verify tunnel |
| Bot visible to wrong people | Visibility not set | GCP Console → Chat API → Configuration → Visibility → add emails |
