# GrizzWorks in a container

The whole business OS in one small image: zero runtime dependencies, a
non-root process, a health check, and the books in a volume. Two audiences:

- **You** — publish a **private** image, hand access to paying customers.
- **Docker-capable customers** — pull it, run it, open the browser.

---

## Where these files go

Drag the **contents of this folder** into the folder that contains
`server.js` (the repo root, or a `dashboard/` folder in a monorepo):

```
<app folder>/
├── Dockerfile            ← from here
├── .dockerignore         ← from here
├── docker-compose.yml    ← from here
├── .github/workflows/grizzworks.yml   ← from here (must sit at the REPO ROOT)
└── server.js, lib/, shared/, public/, …   (already there)
```

**Monorepo note:** GitHub only reads workflows from the **repo root**
`.github/workflows/`. If the app lives in `dashboard/`, drag this folder's
contents into `dashboard/`, then move `.github/` up to the repo root and
uncomment the two `monorepo:` lines in the workflow (`context: ./dashboard`,
`file: ./dashboard/Dockerfile`).

---

## Run it locally (no registry involved)

```bash
docker compose up -d --build
# open http://localhost:4321  — wall TV: http://localhost:4321/display
```

The app seeds the sample business on first run. Data lives in the
`grizzworks-data` volume; `docker compose down` keeps it, `docker compose down -v`
wipes it.

---

## Publish it privately to GHCR

### Option A — GitHub Actions (recommended, no Docker needed locally)

1. Commit the files above and push.
2. Tag a release and push the tag:
   ```bash
   git tag grizzworks-v2.1.1
   git push origin grizzworks-v2.1.1
   ```
3. Actions builds `linux/amd64` + `linux/arm64` and pushes
   `ghcr.io/<owner>/grizzworks:2.1.1` and `:latest`.

If the repository is **private**, the package is created **private**. Verify at
`https://github.com/users/<owner>/packages/container/grizzworks/settings` →
**Danger Zone → Change visibility → Private** if needed.

### Option B — manual push (Docker Desktop + PAT with `write:packages`)

```powershell
powershell -File container\build-and-push.ps1 -Version 2.1.1 -Owner cec406
```

---

## Give a customer access (private image)

1. Package settings → **Manage access** → invite the customer's GitHub
   username (or their org) with the **Read** role.
2. Send them these three lines:
   ```bash
   echo "<THEIR_PAT>" | docker login ghcr.io -u <their-github-user> --password-stdin
   docker run -d --name grizzworks -p 4321:4321 \
     -v grizzworks-data:/app/data ghcr.io/cec406/grizzworks:latest
   ```
   Their PAT needs the **read:packages** scope.
3. Open `http://<server-ip>:4321`.

Alternatively, if the whole repo is private and shared with them, they can
build from source (`docker compose up -d --build`) — but that hands them the
source, so prefer package access.

---

## Updating a container customer

```bash
docker compose pull && docker compose up -d
# or: docker pull ghcr.io/cec406/grizzworks:latest && docker restart grizzworks
```

The `grizzworks-data` volume survives; the app's data engine migrates old
databases automatically on boot. Their books never move.

---

## Data & backups

- Books live in the volume at `/app/data/db.json`.
- Named-volume backup:
  ```bash
  docker run --rm -v grizzworks-data:/data -v "$PWD:/out" alpine \
    cp /data/db.json "/out/grizzworks-backup-$(date +%F).json"
  ```
- Or use a bind mount (`./data:/app/data`) and back up the folder normally.
- Restore by putting `db.json` back and restarting.

## Security notes (same rules as the desktop app)

- There is **no login**: it is built for a trusted LAN. Do not port-forward it
  to the internet without auth + TLS in front (a reverse proxy).
- Set the **Admin PIN** (Settings → Admin PIN) so money views require a PIN.
- The container runs as the unprivileged `node` user and includes only the
  files the server needs.

## Platforms

`linux/amd64` and `linux/arm64` — desktops/servers, Raspberry Pi 4/5, and most
NAS boxes running Docker.
