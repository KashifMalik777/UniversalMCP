# UniversalMCP — 24/7 Deployment on AWS EC2

Goal: run the UniversalMCP server on a cloud VM so it's always on, and have
Claude connect to it over the internet (no need to keep your laptop running).

This is the full map. We'll do it together in chat, one phase at a time — don't
try to rush all of it alone. Each phase ends with a ✅ checkpoint.

---

## How this changes the architecture (read this first)

Right now Claude Desktop launches the server **locally** over "STDIO" using file
paths on your PC. That cannot point at a remote machine.

To run on EC2, the server switches to a **remote HTTPS transport** and Claude
connects to it as a **Custom Connector via a URL** (e.g.
`https://mcp.perplexionmedia.com/mcp`). Result:

- All code + secrets live on the server. **No PC file paths anymore.**
- Your laptop can be off.
- Because it's on the public internet, it MUST have HTTPS + a secret auth token.

The code change (adding the HTTPS transport + auth) is a step **I will do for
you** when we reach Phase 6 — it's not something you write by hand.

---

## Cost expectations (be clear-eyed)

- New AWS account = **Free Plan: ~6 months on $100–$200 credits**.
- A `t3.micro` (2 vCPU, 1 GB RAM) running 24/7 ≈ **$7.59/month** after credits.
- We'll set a **$1 budget alert** so you're never surprised.
- After ~6 months you either pay ~$7.59/mo or migrate. We'll revisit then.

---

## Recommended configuration

| Setting        | Choice                                                   |
|----------------|----------------------------------------------------------|
| Instance type  | `t3.micro` (free-tier eligible; `t2.micro` also fine)    |
| OS (AMI)       | **Ubuntu Server 24.04 LTS** (64-bit x86)                 |
| Storage        | 30 GB gp3 (free-tier max)                                 |
| Region         | `ap-south-1` (Mumbai) — closest to you in India          |
| Public IP      | **Elastic IP** (so it never changes)                     |
| Ports open     | 22 (SSH, your IP only), 80 (HTTP), 443 (HTTPS)           |
| Process mgr    | `pm2` (keeps the server running + auto-start on reboot)  |
| HTTPS          | **Caddy** (automatic free SSL via Let's Encrypt)         |
| Subdomain      | `mcp.perplexionmedia.com` → Elastic IP (free DNS record) |

1 GB RAM is tight for compiling TypeScript, so we'll add a 2 GB swap file first.

---

## Phase 1 — Create the AWS account

1. Go to https://aws.amazon.com/ → **Create an AWS Account**.
2. Enter email, password, and an account name (e.g. "Perplexion").
3. Choose **Personal** account type.
4. Enter your address and a **debit/credit card** (a small refundable hold may apply).
5. Verify your phone number (SMS/call).
6. Choose the **Basic (free) support plan**.
7. Sign in to the **AWS Management Console**.

✅ Checkpoint: you can see the AWS Console dashboard.

---

## Phase 2 — Set a budget alert (do this before anything else)

1. Console search bar → **Billing and Cost Management** → **Budgets**.
2. **Create budget** → Template → **Zero spend budget** (or a $1 monthly cost budget).
3. Add your email for alerts → Create.

✅ Checkpoint: a budget exists that emails you if spend starts.

---

## Phase 3 — Launch the EC2 instance

1. Console search → **EC2** → make sure the region (top-right) is **Mumbai (ap-south-1)**.
2. **Instances** → **Launch instances**.
3. **Name:** `universalmcp-server`.
4. **AMI:** Ubuntu Server 24.04 LTS (look for "Free tier eligible").
5. **Instance type:** `t3.micro` (must say "Free tier eligible").
6. **Key pair:** Create new → name it `universalmcp-key`, type **RSA**, format
   **.pem** → download it. **Keep this file safe — it's your SSH login.**
7. **Network settings** → Allow: SSH (22), HTTP (80), HTTPS (443).
   - For SSH, set the source to **My IP** if offered (more secure).
8. **Storage:** 30 GiB gp3.
9. **Launch instance.**

✅ Checkpoint: instance shows **Running** with status checks passing.

---

## Phase 4 — Give it a permanent IP (Elastic IP)

1. EC2 → **Elastic IPs** → **Allocate Elastic IP address** → Allocate.
2. Select it → **Actions → Associate** → choose your instance → Associate.
3. Note this IP — it's your server's permanent address.

✅ Checkpoint: your instance has a fixed public IP.

---

## Phase 5 — Connect via SSH

Windows (PowerShell), from the folder where `universalmcp-key.pem` is:

```powershell
icacls universalmcp-key.pem /inheritance:r
icacls universalmcp-key.pem /grant:r "$($env:USERNAME):(R)"
ssh -i universalmcp-key.pem ubuntu@YOUR_ELASTIC_IP
```

Type `yes` at the fingerprint prompt.

✅ Checkpoint: your prompt looks like `ubuntu@ip-...:~$`.

---

## Phase 6 — Install everything on the server

Run these one block at a time (I'll be here to help if anything errors):

```bash
# System update
sudo apt update && sudo apt upgrade -y

# 2 GB swap (so TypeScript can compile on 1 GB RAM)
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs git

# pm2 process manager + Caddy web server
sudo npm install -g pm2
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

✅ Checkpoint: `node -v` shows v22, `pm2 -v` and `caddy version` both work.

---

## Phase 7 — Get the project onto the server + add the HTTPS transport

Two things happen here, and **I do the code part**:

1. **I add a remote HTTPS transport** (`src/remote/http.ts`) + a secret auth
   token to the project. (This is the code we prototyped and reverted earlier —
   I'll rebuild it cleanly when you're ready.)
2. You put the project on the server. Cleanest path: push to a **private GitHub
   repo** (the `.env` is already git-ignored, so no secrets leak), then on the
   server:

```bash
cd ~
git clone https://github.com/YOU/UniversalMCP.git
cd UniversalMCP
npm ci
npm run build
nano .env   # paste your env values (I'll give you the exact contents)
```

✅ Checkpoint: `npm run build` succeeds on the server.

---

## Phase 8 — Run it 24/7 with pm2

```bash
pm2 start dist/remote/http.js --name universalmcp
pm2 save
pm2 startup   # run the command it prints, to auto-start on reboot
pm2 logs universalmcp   # confirm it's listening
```

✅ Checkpoint: pm2 shows the app **online**.

---

## Phase 9 — Point your subdomain + turn on HTTPS

1. **GoDaddy DNS** for perplexionmedia.com → add an **A record**:
   - Name: `mcp`  → Value: your Elastic IP → Save.
2. On the server, configure Caddy (`sudo nano /etc/caddy/Caddyfile`):

```
mcp.perplexionmedia.com {
    reverse_proxy localhost:3000
}
```

3. `sudo systemctl reload caddy` — Caddy auto-fetches a free SSL certificate.

✅ Checkpoint: visiting `https://mcp.perplexionmedia.com` responds over HTTPS.

---

## Phase 10 — Connect Claude to the remote server

1. Claude → Settings → **Connectors** (or **Custom Connector**) → add a remote
   MCP server with URL `https://mcp.perplexionmedia.com/mcp` and the auth token.
2. Remove (or keep) the old local STDIO server — the remote one replaces it.
3. Test: ask Claude to `list_folders`. If it works, you're fully cloud-hosted.

✅ Checkpoint: Claude reads your mailbox with your laptop closed. 🎉

(The exact connector fields depend on the auth we build in Phase 7 — we'll do
this last step together.)

---

## Security checklist

- SSH limited to your IP; never share the `.pem` file.
- Port 3000 is **not** open to the world — only Caddy (443) is; it proxies internally.
- The MCP endpoint requires a secret token (built in Phase 7).
- `.env` lives only on the server, chmod 600, never committed to git.
- Budget alert active (Phase 2).

---

## Website hosting (bonus)

Your website can live on the same box. Add another block to the Caddyfile:

```
perplexionmedia.com, www.perplexionmedia.com {
    root * /var/www/site
    file_server
}
```

Put your site files in `/var/www/site` and point the domain's A record at the
same Elastic IP. One server, both jobs.

---

# ✅ DEPLOYED — live status & operations (completed)

The server is live and connected to Claude. Reference details:

- **Live MCP URL:** `https://mcp.perplexionmedia.com/mcp`
- **Auth:** a secret token (in `MCP_AUTH_TOKEN` in the server's `.env`) is passed
  as a `?token=...` query param in the connector URL. It can also be sent as an
  `Authorization: Bearer <token>` or `x-mcp-token` header.
- **Server:** AWS EC2 `t3.micro`, Ubuntu 24.04, region ap-south-1 (Mumbai).
- **Elastic IP:** `13.206.4.189`
- **Process manager:** pm2 (app name `universalmcp`), auto-starts on reboot via
  the `pm2-ubuntu` systemd service.
- **HTTPS:** Caddy (auto Let's Encrypt) reverse-proxies 443 → localhost:3000.
- **DNS:** Namecheap A record `mcp` → `13.206.4.189`.
- **Claude connector:** Settings → Connectors → "UniversalMCP Cloud".

## Everyday operations (SSH to the box)

```bash
ssh -i universalmcp-key.pem ubuntu@13.206.4.189

pm2 status                 # is it running?
pm2 logs universalmcp      # live logs
pm2 restart universalmcp   # restart
```

## Deploy a code update

On your PC: commit + push to GitHub. Then on the server:

```bash
cd ~/UniversalMCP && git pull && npm ci && npm run build && pm2 restart universalmcp
```

## Rotate the auth token (if ever leaked)

1. Generate a new token: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
2. Edit `~/UniversalMCP/.env` → set the new `MCP_AUTH_TOKEN`.
3. `pm2 restart universalmcp`
4. Update the URL in the Claude connector (Settings → Connectors) with the new token.

## Architecture recap

Two transports share the same tools and EmailService:
- `src/local/stdio.ts`  → local STDIO (Claude Desktop launches it directly).
- `src/remote/http.ts`  → remote Streamable HTTP + token auth (runs on EC2).
Both call `createMcpServer()` in `src/mcp/server.ts`, so all 10 tools stay
identical across local and cloud.
