# GrizzWorks — Owner's Playbook

*Historical planning notes for Grizzly Systems Engineering. The pricing,
customer scenarios and sales language below are proposals, not evidence of
adoption. Verify all operational guidance against the current code before use.*

---

## 1. The pitch (what you actually say)

> "GrizzWorks runs your shop like the big ERPs run companies — quotes,
> invoices, payments, purchasing, stock, job costing — but it lives on a PC
> you already own, in a file you own, with no monthly fee. Ever. Your
> accountant still does your taxes; GrizzWorks does everything up to that."

The competitive frame, from the market study: per-user SaaS costs $600–$3,000+
per year *forever* and rises as you grow; a custom ERP build starts around
$22k. GrizzWorks is a one-time license plus optional support. The demo on
grizzlyse.com sells it — it runs in the browser, fully interactive, no
installation.

## 2. Selling & distribution

- **Channel: direct zip download from grizzlyse.com.** Stripe Payment Link →
  email the zip + license certificate + this playbook's customer checklist.
  Customers are non-technical; GitHub accounts are friction. (Private GitHub
  stays your source control + backup, never the storefront.)
- **License = certificate of support, not DRM.** Anything offline can be
  copied; don't build cracking mechanisms. What buyers actually pay for:
  updates, setup help, and a phone number. Brand it with their shop name at
  delivery (for example, "Licensed to Example Workshop") — costs you 2 minutes, makes
  copying feel like theft.
- **Suggested pricing ladder** (anchor against the market study):
  - Base license: **$349** one-time, unlimited users, one business.
  - **With updates:** **+$25/mo** or **$199/yr** (update checker + priority
    email). Cancel anytime — the app keeps working.
  - **Setup & data import** (bring their parts/customers in, pick a profile,
    train session): **$249** flat. This is where implementations get won —
    sell it to everyone.
  - **Custom work** (extra fields, tailored reports, integrations): hourly.
    This is the services tier — keep it rare and priced like the consultancy
    it is.
- **Referrals:** shops talk to each other. Offer existing customers a
  finders-fee credit. A $0 CAC channel beats ads.

## 3. Shipping updates (no public repo needed)

1. Bump `APP_VERSION` in `shared/schema.js` and `package.json`.
2. `npm test` — green only.
3. Zip the folder **excluding `data/`** → `grizzworks-<version>.zip`.
4. Upload to `grizzlyse.com/downloads/grizzworks-<version>.zip` and update
   `grizzlyse.com/grizzworks/latest.json`:
   ```json
   { "version": "2.1.0", "url": "https://grizzlyse.com/downloads/grizzworks-2.1.0.zip",
     "notes": "Adds POS-lite counter mode." }
   ```
5. Before updating an installation, verify its data location and backup. By
   default the data file is inside the app folder; `Start.bat` does not set
   `DATA_FILE`. Configure a separate data path explicitly if needed, and do
   not overwrite or remove existing data during updates.
6. Update is a file copy because there are **zero dependencies and no build
   step** — protect that property with your life. If you ever add `npm
   install`, updates stop being safe for non-technical users.

Older versions keep working offline forever — version checks are a courtesy,
not a kill switch. Say that out loud; it closes sales.

### 3b. Publishing the website demo (the storefront)

`npm run release` now also builds **`dist/demo/`** — the exact static file set
GitHub Pages (or any static host) needs: `index.html`, `display.html`,
`public/`, `shared/`, `README.md` and `.nojekyll`. No server, no data, no
docs, nothing private.

To update the demo site: replace the contents of the GitHub repo folder with
the contents of `dist/demo/`, commit, push. Pages serves it as-is. Every
new browser gets a fictional seeded sample business; later visits use saved
browser data unless it is reset or an untouched seed expires. The demo
runs the REAL app — invoicing, the money engine, the PIN gate — entirely
client-side, which is why the website sells the product by itself.

## 4. Profiles, not forks

One product. The built-in profiles (repair shop / construction / retail /
everything) cover the segments; they are *navigation + defaults only* — the
data model and money engine are identical, so **every customer runs the same
code you test**.

- Adding a profile: one entry in `shared/profiles.js` (`hide` list + defaults).
- Per-customer tweaks: custom fields go in `shared/schema.js` (they surface
  automatically), custom reports in the reports module, custom seeds in
  `shared/seed.js`. Ship those as paid services — not as code branches. If a
  customer's needs need a fork, price it like the custom ERP it is (the study
  says $14k–28k) or walk away.
- The schema-driven UI means "can it track X?" is almost always *yes, add a
  field* — that's your up-sell and your moat.

## 5. Delivery checklist (per customer)

1. Install Node LTS on their machine (or drop portable `node.exe`).
2. Copy the folder; set `DATA_FILE` outside it (e.g. `C:\GrizzData\db.json`).
3. First run → pick profile → clear sample data (Settings → Clear all
   records) → import their parts/customers (JSON import or a small script).
4. Set business details (Settings: name, address, tax rate, labor rate).
5. Create their backup habit: nightly `curl` export or copy `DATA_FILE` —
   put it in Task Scheduler while you're on site.
6. Show three things: create invoice → send → record payment; receive goods
   on a PO; the Reports tab. Leave the printed one-pager with them.
7. Wall TV: `/display` on a spare monitor. It sells the product to everyone
   who walks in.

## 6b. Security — what to say, what's handled

**The model to pitch:** "Your data never leaves the shop. There is no account,
no cloud server, no vendor to be hacked — the books live in a file on a PC
you own." That is a genuinely different threat model from every SaaS competitor,
and small shops find it reassuring.

**Handled in the build:**
- **Zero third-party dependencies** in the app runtime → almost no patch
  surface; an update is a file swap.
- **Temporary-file writes and rename** reduce partial-write exposure but do not
  guarantee durability or prevent all corruption. Keep verified backups.
- **Sensitive records** still require appropriate access controls and protected
  backups; a local deployment does not eliminate the risk of disclosure.
- **Cross-origin guard** (v2.0.0+): any request coming from a different website
  (open in a browser on the shop LAN) is rejected with 403. Crafted because a
  random webpage must never be able to POST "delete all parts" at the shop's
  IP. Scripts and the app itself are unaffected.

**Not yet handled (be honest, then fix):**
- **No login.** Anyone on the LAN can open and edit *non-money* data. That's
  the product trade; do NOT expose it to the internet until auth + TLS exist.
- **Mouse-over-whoever physics:** a shop network is only as trusted as the
  people on it. That's inherent to the category.

**Admin PIN � shipped in v2.1.0.** Settings ? Admin PIN (money access):
- When set, the **server withholds** quotes, invoices, payments, POs, bills,
  vendor payments, the journal, stock moves and pay rates from any screen
  that has not unlocked � the data never leaves the box, it is not merely
  hidden with CSS.
- Unlock issues an in-memory session token (kept per browser). A server
  restart re-locks every screen � each asks for the PIN once.
- While locked, money **mutations**, settings changes, imports and exports
  are refused at the API; the PIN hash never leaves the server.
- Live SSE updates about money documents are filtered per-client, so locked
  screens do not even receive change events.
- Demo mode enforces the same gate locally, so the website demo shows it off.

**Deployment notes for security:**
- Set `DATA_FILE` to a protected location; make a Windows login control the PC.
- Firewall: keep 4321 on the LAN adapter only; don't port-forward it.
- Backup nightly via Task Scheduler (`curl /api/export`).

## 6. Honest limits (say these before they discover them)

- Not tax-filing software — the Journal export feeds the accountant, who
  still files.
- One business per server. No multi-location consolidation (yet).
- No payroll — Time gives you hours and cost; export to your payroll process.
- Trusted LAN, no login yet — money screens deserve a PIN before it ever
  faces the open internet.
- E-invoicing mandates (e.g. Veri*Factu in Spain) are per-country adapters —
  a real opportunity, priced per country.
