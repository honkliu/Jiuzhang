# Deploying KanKan on a Linux server

This guide takes an empty Ubuntu VM to a working KanKan site. Do the steps in order and run every command as written. Each step ends with a check. Don't move on until the check passes.

It describes the same setup that runs on `talko` (the Azure VM `KanKan00`, `talko.eastasia.cloudapp.azure.com`). Differences between this guide and talko today are listed at the end.

## What you end up with

All five containers use **host networking**, so they reach each other through `127.0.0.1`. The only exception is MongoDB, which uses a port mapping.

| Container | Image | Listens on | Job |
|---|---|---|---|
| `kancaddy` | `caddy:2` | `:80`, `:443` (public) | HTTPS front door. Gets the Let's Encrypt certificate and forwards everything to `kanui`. |
| `kanui` | `caddy:2` | `127.0.0.1:3000` | Serves the built React app (`client/build`). Sends `/api`, `/hub*`, `/uploads`, `/downloads`, `/zodiac`, `/standing` to the API. |
| `kanapi` | `mcr.microsoft.com/dotnet/sdk:10.0` | `127.0.0.1:5000` | The ASP.NET API (`server/`), run with `dotnet run`. |
| `kanmongo` | `mongo:8.2` | `127.0.0.1:27017` | Database `KanKanDB`. Data in `/mnt/data/kankan/db`. |
| `kanturn` | `coturn/coturn:4.19.2` | `3478` TCP+UDP, UDP `49160-49200` (public) | STUN/TURN relay for video calls. |

```
browser ──HTTPS──► kancaddy :443 ──► kanui :3000 ──┬─► client/build (static files)
                                                   └─► kanapi :5000 ──► kanmongo :27017
                                                                   └──► ComfyUI / LLM (other servers)
browser ──UDP/TCP 3478──► kanturn (video call relay)
```

Image generation (ComfyUI) and the chat agent (LLM) run on **other** servers. You only need their URLs and credentials. Get them from the admin.

## Step 0. Before you start

You need:

- An Ubuntu 24.04 VM with at least 4 GB RAM (the client build uses about 4 GB) and 60 GB disk.
- A DNS name that points to the VM's public IP, e.g. `talko.eastasia.cloudapp.azure.com`. In Azure: VM → Overview → DNS name → Configure.
- SSH access as a user with `sudo`. In this guide the user is `bob`.
- From the admin:
  - the ComfyUI URL, username and password;
  - the LLM agent URL and API key;
  - optionally, the music folder (`/home/bob/data` on talko). It also holds `h3data` for the HoMM game.

### 0.1 Open the firewall (Azure Portal)

Go to VM → **Networking** → **Add inbound port rule**, and add:

| Name | Port | Protocol | Why |
|---|---|---|---|
| `ssh` | 22 | TCP | admin (usually exists already) |
| `http` | 80 | TCP | certificate check + redirect to HTTPS |
| `https` | 443 | TCP | the site |
| `turn-3478` | 3478 | Any | video calls (STUN/TURN) |
| `turn-relay` | 49160-49200 | UDP | video call media relay |

Do **not** open 5000 (API) or 27017 (MongoDB). They must only be reachable from the VM itself.

### 0.2 Set the shell variables

Every later step uses these variables. **Run this block again every time you open a new SSH session.** Change the first three lines to match your server.

```bash
export DOMAIN=talko.eastasia.cloudapp.azure.com
export MUSIC=/home/bob/data            # music folder (create an empty one if you have none)
export DATA=/mnt/data                  # all KanKan data and config lives here
export REPO=$DATA/Jiuzhang
export PUBLIC_IP=$(curl -s https://api.ipify.org)
export PRIVATE_IP=$(hostname -I | awk '{print $1}')
echo "$DOMAIN  public=$PUBLIC_IP  private=$PRIVATE_IP"
```

**Check:** the echo prints your domain and two IP addresses. Then run `getent hosts $DOMAIN`. It must print the same public IP.

## Step 1. Install Docker, git and Node.js 20

```bash
sudo apt-get update
sudo apt-get install -y git curl openssl
curl -fsSL https://get.docker.com | sudo sh
sudo systemctl enable --now docker
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
```

**Check:** `sudo docker run --rm hello-world` prints "Hello from Docker!". `node -v` prints `v20.x`.

## Step 2. Get the code and create the folders

```bash
sudo mkdir -p $DATA $MUSIC
sudo chown $USER:$USER $DATA
git clone https://github.com/honkliu/Jiuzhang.git $REPO
mkdir -p $DATA/kankan/db $DATA/kanui $DATA/caddy/data $DATA/caddy/config
sudo mkdir -p $DATA/coturn
```

**Check:** `ls $REPO/KanKan` shows `client` and `server`.

## Step 3. Write down the passwords and settings

You'll type these values into the commands and files below. Decide them now and keep them somewhere safe, such as a password manager. Never commit them to git.

| Placeholder | What it is | Where it comes from |
|---|---|---|
| `<MONGO_ROOT_PW>` | MongoDB admin password | make one up, e.g. run `openssl rand -hex 16` |
| `<MONGO_APP_PW>` | password the API uses for MongoDB | make one up (`openssl rand -hex 16`) |
| `<JWT_SECRET>` | key that signs login tokens (32+ characters) | make one up (`openssl rand -hex 32`) |
| `<TURN_SECRET>` | shared secret between the API and coturn | make one up (`openssl rand -hex 32`) |
| `<ADMIN_EMAIL>` | the first account you will register; it becomes admin | you |
| `<COMFY_URL>`, `<COMFY_USER>`, `<COMFY_PW>` | image generation server, e.g. `http://<host>:30000` | the admin |
| `<AGENT_URL>`, `<AGENT_KEY>` | LLM chat agent, e.g. `http://<host>:8001/v1` | the admin |

Use only letters and digits in the passwords you make up (the `openssl` output is fine). Other characters can break the MongoDB connection string.

In every command below, replace each `<...>` (including the `<` and `>`) with your value.

> If you lose `<MONGO_ROOT_PW>`, you lose admin access to the database.

## Step 4. MongoDB (`kanmongo`)

Start the database. The data goes to `$DATA/kankan/db`, and the port is only open on `127.0.0.1`.

```bash
sudo docker run -d --name kanmongo --restart unless-stopped \
  -p 127.0.0.1:27017:27017 \
  -v $DATA/kankan/db:/data/db \
  -e MONGO_INITDB_ROOT_USERNAME=root \
  -e MONGO_INITDB_ROOT_PASSWORD='<MONGO_ROOT_PW>' \
  mongo:8.2
sleep 10
```

Create the user the API logs in with. It can only read and write `KanKanDB`. Open the database shell as admin:

```bash
sudo docker exec -it kanmongo mongosh -u root -p '<MONGO_ROOT_PW>' --authenticationDatabase admin
```

At the `test>` prompt, type:

```javascript
db.getSiblingDB('KanKanDB').createUser({user: 'kankan', pwd: '<MONGO_APP_PW>', roles: [{role: 'readWrite', db: 'KanKanDB'}]})
exit
```

**Check:** this prints `{ ok: 1 }`:

```bash
sudo docker exec kanmongo mongosh 'mongodb://kankan:<MONGO_APP_PW>@localhost:27017/KanKanDB?authSource=KanKanDB' --quiet --eval 'db.runCommand({ping:1})'
```

> **Moving an existing database:** copy the old `/mnt/data/kankan/db` folder here *before* starting the container, while the old MongoDB is stopped. Keep the old root password: `MONGO_INITDB_*` only applies to an empty folder. Use the same MongoDB major version (talko runs 8.2).

## Step 5. API settings (`appsettings.Production.json`)

The API runs in the `Production` environment. It reads `server/appsettings.json` (in git) first, then `server/appsettings.Production.json`, whose values win. The Production file is in `.gitignore`, so server secrets never end up in git and `git pull` never conflicts with them.

Create the file. The domain and music path are filled in from Step 0.2; the `<...>` placeholders stay for now.

```bash
cat > $REPO/KanKan/server/appsettings.Production.json <<EOF
{
  "Urls": "http://127.0.0.1:5000",
  "AdminEmails": [ "<ADMIN_EMAIL>" ],
  "MongoDB": {
    "ConnectionString": "mongodb://kankan:<MONGO_APP_PW>@localhost:27017/?authSource=KanKanDB",
    "DatabaseName": "KanKanDB"
  },
  "Jwt": { "Secret": "<JWT_SECRET>" },
  "RoomCall": {
    "TurnUrls": [ "turn:$DOMAIN:3478?transport=udp", "turn:$DOMAIN:3478?transport=tcp" ],
    "TurnSecret": "<TURN_SECRET>"
  },
  "Music": { "RootPath": "$MUSIC" },
  "Homm": { "H3DataPath": "$MUSIC/h3data" },
  "ComfyUI": {
    "BaseUrl": "<COMFY_URL>",
    "Auth": { "Username": "<COMFY_USER>", "Password": "<COMFY_PW>" }
  },
  "Agent": { "BaseUrl": "<AGENT_URL>", "ApiKey": "<AGENT_KEY>" },
  "Cors": { "AllowedOrigins": [ "https://$DOMAIN" ] }
}
EOF
chmod 600 $REPO/KanKan/server/appsettings.Production.json
```

Now open it and replace every `<...>` with your values from Step 3. Save with Ctrl+O and Enter, then exit with Ctrl+X.

```bash
nano $REPO/KanKan/server/appsettings.Production.json
```

`AdminEmails` is only read on the very first start. After that, the admin list is stored in the database and edited in the app's admin page. For other settings, look at `server/appsettings.json` and the "Configuration" section of `README.md`, and add the same keys to this file.

**Check:** `grep -c '<' $REPO/KanKan/server/appsettings.Production.json` prints `0` (no placeholders left).
## Step 6. The API (`kanapi`)

Choose **one** of the two options. Option A is recommended.

### Option A (recommended): the container runs the API

The container's own command is `dotnet run`. Docker restarts it after a crash or a reboot, and `docker logs` shows the output.

```bash
sudo docker run -d --name kanapi --network host --restart unless-stopped \
  -v $REPO/KanKan/server:/server -v $MUSIC:$MUSIC -w /server \
  mcr.microsoft.com/dotnet/sdk:10.0 \
  dotnet run KanKan.API.csproj
```

The first start downloads packages and compiles, which takes 1–3 minutes. Watch it:

```bash
sudo docker logs -f kanapi        # wait for "KanKan API started!", then press Ctrl+C
```

- **Pros:** starts by itself after a reboot, with nothing else to set up.
- **Cons:** each restart recompiles first, so the API is down for about 30–60 s.

### Option B: idle container, API started by hand (how talko runs today)

The container only runs `bash`. You start `dotnet run` inside it yourself, with the log going to `server/app.out`.

```bash
sudo docker run -dit --name kanapi --network host \
  -v $REPO/KanKan/server:/server -v $MUSIC:$MUSIC -w /server \
  mcr.microsoft.com/dotnet/sdk:10.0 bash

sudo docker exec -d -w /server kanapi bash -c 'dotnet run KanKan.API.csproj > app.out 2>&1 < /dev/null'
tail -f $REPO/KanKan/server/app.out    # wait for "KanKan API started!", then press Ctrl+C
```

- **Pros:** you can compile a new version while the old one keeps running, so downtime is only a few seconds (see Step 11).
- **Cons:** **nothing restarts the API after a reboot.** To fix that, also do Step 10.2.

### Check (both options)

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:5000/api/chat
```

It prints `401`, which means the API is up and asks for a login. `000` means it is not running yet or crashed. Read the log (`docker logs kanapi`, or `server/app.out` for Option B) and look for `fail:` or `Exception`. Common causes:

- a wrong MongoDB password (go back to Step 4/5);
- a JSON typo in `appsettings.Production.json`.

## Step 7. Build the web client

```bash
cd $REPO/KanKan/client
npm ci
NODE_OPTIONS=--max-old-space-size=4096 npm run build
```

This takes 1–2 minutes. No `.env` file is needed: the app calls the API on the same site (`/api`, `/hub`).

**Check:** `ls $REPO/KanKan/client/build/index.html` exists.

## Step 8. Internal web server (`kanui`)

**8.1 Write the config file:**

```bash
cat > $DATA/kanui/Caddyfile <<'EOF'
{
	admin off
	auto_https off
	persist_config off
}
http://:3000 {
	bind 127.0.0.1
	encode zstd gzip
	@backend path /api/* /hub* /uploads/* /downloads/* /zodiac/* /standing*
	handle @backend {
		reverse_proxy 127.0.0.1:5000
	}
	handle {
		root * /srv
		@assets path /assets/*
		header @assets Cache-Control "public, max-age=31536000, immutable"
		@pages not path /assets/*
		header @pages Cache-Control "no-cache"
		try_files {path} /index.html
		file_server
	}
}
EOF
```

**8.2 Start the `kanui` container:**

```bash
sudo docker run -d --name kanui --network host --restart unless-stopped \
  -v $DATA/kanui/Caddyfile:/etc/caddy/Caddyfile:ro \
  -v $REPO/KanKan/client/build:/srv:ro \
  caddy:2
```

**Check:**

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/            # 200
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/square      # 200 (page routes fall back to index.html)
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/api/chat    # 401
```

## Step 9. Public HTTPS server (`kancaddy`)

Caddy gets and renews the HTTPS certificate on its own. Before starting it, ports 80 and 443 must be open (Step 0.1), and `$DOMAIN` must point to this VM (Step 0.2 check).

**9.1 Write the config file:**

```bash
cat > $DATA/caddy/Caddyfile <<EOF
http://$DOMAIN {
    redir https://{host}{uri} 308
}

$DOMAIN {
    encode gzip zstd
    reverse_proxy 127.0.0.1:3000
}
EOF
cat $DATA/caddy/Caddyfile      # your real domain must appear, not "$DOMAIN"
```

**9.2 Start the `kancaddy` container:**

```bash
sudo docker run -d --name kancaddy --network host --restart unless-stopped \
  -v $DATA/caddy/Caddyfile:/etc/caddy/Caddyfile \
  -v $DATA/caddy/data:/data \
  -v $DATA/caddy/config:/config \
  caddy:2
```

`kanui` already sends API paths to the API, so `kancaddy` only needs to forward everything to it. Keep `$DATA/caddy/data`: it holds the certificate.

**Check:**
- `curl -s -o /dev/null -w "%{http_code}\n" https://$DOMAIN/` prints `200`. The first try may take about 30 s while the certificate is issued. If it fails, run `sudo docker logs kancaddy`.
- Open `https://$DOMAIN` in a browser and the login page appears.

**Create the first (admin) account.** Register with your `<ADMIN_EMAIL>`. KanKan doesn't send email: registration codes go to the admins inside the app, and there is no admin yet. So read this first code from the database:

```bash
sudo docker exec kanmongo mongosh 'mongodb://kankan:<MONGO_APP_PW>@localhost:27017/KanKanDB?authSource=KanKanDB' --quiet --eval 'db.EmailVerifications.find().toArray()'
```

Enter that code to finish registering. From then on, when someone registers, you get a notification in the app; their code is listed on the admin page under the invite codes. Pass it to them.

## Step 10. Video calls (`kanturn`) and starting on boot

### 10.1 coturn

```bash
sudo tee $DATA/coturn/turnserver.conf >/dev/null <<EOF
listening-ip=$PRIVATE_IP
relay-ip=$PRIVATE_IP
listening-port=3478
external-ip=$PUBLIC_IP/$PRIVATE_IP
min-port=49160
max-port=49200
realm=$DOMAIN
use-auth-secret
static-auth-secret=<TURN_SECRET>
fingerprint
no-tls
no-multicast-peers
no-tcp-relay
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
allowed-peer-ip=$PRIVATE_IP
user-quota=12
total-quota=200
log-file=stdout
simple-log
max-bps=250000
EOF
sudo chmod 600 $DATA/coturn/turnserver.conf
```

Open it and replace `<TURN_SECRET>` with the same value you put in `appsettings.Production.json` (`RoomCall:TurnSecret`). If they differ, video calls through the relay fail.

```bash
sudo nano $DATA/coturn/turnserver.conf
sudo grep -c '<' $DATA/coturn/turnserver.conf     # must print 0
```

Start coturn:

```bash
sudo docker run -d --name kanturn --network host --restart unless-stopped \
  -v $DATA/coturn/turnserver.conf:/etc/coturn/turnserver.conf:ro \
  coturn/coturn:4.19.2 -c /etc/coturn/turnserver.conf
```

The config also limits abuse:
- it never relays into private networks;
- 12 relays per user and 200 in total;
- 250 kB/s per session.

**Check:**
- `sudo ss -lunpt | grep 3478` shows `turnserver` on TCP and UDP.
- Test a call with `/square`, the guest call page; it needs no account.
  1. On a phone using mobile data (not Wi-Fi), open `https://$DOMAIN/square`. Enter a name, leave the room id empty, and start a room.
  2. Send the address bar link (`/square?room=...&token=...`) to a second device on a different network; opening it joins the call.
  3. Both sides should see and hear each other.

  Two phones on mobile data usually can't connect directly, so the call has to go through coturn. If it stays on "connecting", check the Azure firewall rules (Step 0.1) and that `<TURN_SECRET>` matches in both files.

**Optional: cap the total relay bandwidth (Azure bills outgoing traffic).** Copy `/mnt/data/coturn/turn-shape.sh` and `/etc/systemd/system/turn-shape.service` from talko. The script limits only coturn's outgoing packets, to `RATE=4mbit`. Then:

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now turn-shape
```

### 10.2 Starting on boot

- **Option A from Step 6:** nothing to do. All five containers have `--restart unless-stopped`.
- **Option B from Step 6:** the `kanapi` container comes back, but the API inside does not. Add a start-up service:

```bash
sudo tee /usr/local/bin/kankan-start-api.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
docker start kanapi
sleep 5
if ! docker exec kanapi pgrep -f 'net10.0/KanKan.API' >/dev/null; then
  docker exec -d -w /server kanapi bash -c 'dotnet run KanKan.API.csproj > app.out 2>&1 < /dev/null'
fi
EOF
sudo chmod +x /usr/local/bin/kankan-start-api.sh

sudo tee /etc/systemd/system/kankan-api.service >/dev/null <<'EOF'
[Unit]
Description=Start the KanKan API inside the kanapi container
After=docker.service network-online.target
Wants=network-online.target
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/bin/kankan-start-api.sh

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload && sudo systemctl enable kankan-api
```

**Check (both options):** run `sudo reboot`. Wait about 3 minutes, then confirm that `https://$DOMAIN` works and that you can log in.

## Step 11. Deploying a new version

First run Step 0.2, then:

```bash
cd $REPO && git pull --ff-only
```

**Web client changes** (`KanKan/client/...`). No restart is needed; users get the new version on their next page load.

```bash
cd $REPO/KanKan/client
npm ci                                   # only needed when package-lock.json changed
NODE_OPTIONS=--max-old-space-size=4096 npm run build
```

**API changes** (`KanKan/server/...`):

- **Option A:**
  ```bash
  sudo docker restart kanapi && sudo docker logs -f --since 1m kanapi
  ```
- **Option B:** compile first while the old API keeps running, then swap. It is down for only a few seconds.
  ```bash
  sudo docker exec -w /server kanapi dotnet build KanKan.API.csproj    # must end with "0 Error(s)"
  sudo docker exec kanapi pkill -f KanKan.API ; sleep 3
  mv $REPO/KanKan/server/app.out $REPO/KanKan/server/app.out.prev
  sudo docker exec -d -w /server kanapi bash -c 'dotnet run KanKan.API.csproj > app.out 2>&1 < /dev/null'
  ```

**Check:** run the check commands from Steps 6 and 9.

## Logs and everyday commands

| What | Command |
|---|---|
| All containers running? | `sudo docker ps` |
| API log | Option A: `sudo docker logs -f kanapi` · Option B: `tail -f $REPO/KanKan/server/app.out` |
| Web server / certificate | `sudo docker logs kancaddy` |
| TURN | `sudo docker logs kanturn` |
| Database shell | `sudo docker exec -it kanmongo mongosh -u root -p '<MONGO_ROOT_PW>' --authenticationDatabase admin` |
| Stop / start everything | `sudo docker stop kancaddy kanui kanapi kanturn kanmongo` / `sudo docker start kanmongo kanapi kanui kancaddy kanturn` (Option B: then also start the API, see Step 10.2) |

## Backups

Copy these off the VM regularly:

- **Database:**
  ```bash
  sudo docker exec kanmongo mongodump -u root -p '<MONGO_ROOT_PW>' --authenticationDatabase admin --archive --gzip > kankan-$(date +%F).archive.gz
  ```
  Restore with `mongorestore --archive --gzip` the same way.
- **Uploaded files:** `$REPO/KanKan/server/wwwroot/uploads`.
- **Config:** `server/appsettings.Production.json`, `$DATA/caddy`, `$DATA/coturn`, `$DATA/kanui`. Keep your password list from Step 3 as well.

## Differences on talko today (Dec 2026)

talko works, but it was set up by hand over time and differs from this guide:

- **Config:** server secrets are edited into the tracked `server/appsettings.json` instead of `appsettings.Production.json`, so that file always shows as modified in `git status`. Don't commit it.
- **API:**
  - `kanapi` uses Option B with restart policy `no`;
  - its old boot service `kankan-services.service` fails on every boot (it still targets the .NET 9 output and the old Vite-based UI);
  - so **after a reboot the API stays down** until someone starts it by hand;
  - it listens on `0.0.0.0:5000` instead of `127.0.0.1:5000`.
- **MongoDB:** `kanmongo` is `mongo:latest` (8.2.4) with restart policy `no`, and its port is published on all addresses (`0.0.0.0:27017`). Only the Azure firewall keeps it private.
- **`kancaddy`:** sends API paths straight to `:5000` and has an extra `http://<public IP>` site; it doesn't list `/standing*`, which still works because `kanui` handles it.
- **Disk:** `/mnt/data` is a normal folder on the OS disk. Its `/etc/fstab` entry points to a disk UUID that doesn't exist and is skipped (`nofail`).
- **Model servers (H200):** the H200 firewall blocks talko, so the H200 machines open reverse SSH tunnels to talko. Talko's `appsettings.json` uses these `127.0.0.1` ports instead of `72.146.43.227`:

  | talko port | H200 machine (SSH port) | service | setting |
  |---|---|---|---|
  | 8000 | machine1 (50000) → `127.0.0.1:4001` | LiteLLM gateway, incl. Hy-SimulMT | `RoomAgent:SimulMT:RealtimeUrl` = `ws://127.0.0.1:8000/v1/realtime` |
  | 8001 | machine2 (50001) → `127.0.0.1:8000` | Qwen chat model | `Agent:BaseUrl` = `http://127.0.0.1:8001/v1` |
  | 30000 | machine2 (50001) → `127.0.0.1:8080` | ComfyUI (basic auth) | `ComfyUI:BaseUrl` = `http://127.0.0.1:30000` |

  - Each H200 runs the systemd service `talko-tunnel` (`/etc/systemd/system/talko-tunnel.service`), which restarts the tunnel after drops and reboots. Check with `systemctl status talko-tunnel`.
  - Each uses its own key `~/.ssh/talko_tunnel`. In bob's `~/.ssh/authorized_keys` on talko, these keys are limited to forwarding: `restrict,port-forwarding,permitlisten=...`, with no shell and no other ports.
  - The tunnels skip machine1's Caddy on purpose: Caddy only answers requests for host `72.146.43.227`.
  - Check from talko: `curl -s http://127.0.0.1:8000/v1/models -H "Authorization: Bearer <key>"`.
  - Port 8000 is public over plain HTTP. Talko has `GatewayPorts clientspecified` in `/etc/ssh/sshd_config.d/gatewayports.conf`, machine1's key has `permitlisten="0.0.0.0:8000"`, and its tunnel uses `-R 0.0.0.0:8000:127.0.0.1:4001`. Talko's NSG must allow inbound TCP 8000. Ports 8001 and 30000 stay localhost-only.
  - The room agent sets `RoomAgent:BindAddress` to `172.16.0.4`. Browsers reach it through coturn, which allows that one private address (`allowed-peer-ip`).
