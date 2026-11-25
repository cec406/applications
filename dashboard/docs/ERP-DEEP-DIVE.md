# GrizzWorks (formerly Shopline) → Mini-ERP: Deep Dive & Plan

*Named **GrizzWorks** after the naming review below; build status is tracked
at the end of this document. Selling/updating guidance lives in
[`docs/PLAYBOOK.md`](PLAYBOOK.md).*

**The goal, restated:** take this maintenance dashboard and grow it into a
mini-ERP for local shops, trades and small construction businesses — the ones
who run on a whiteboard and QuickBooks today and can't justify SAP, NetSuite
or even an Odoo subscription. It must run on hardware they already own (an old
tower PC, a mini-PC, a NAS), keep every byte of data on that machine, and cost
$0/month forever.

---

## 1. What makes an ERP an ERP (not just another database)

A collection of editable tables is a dashboard. An ERP is a **transactional
core**. The one-sentence test:

> When you record a sale, does inventory move, does "who owes us money"
> update, and does the business's books change — in one atomic operation,
> with an audit trail?

Every real ERP passes that test with the same three primitives:

1. **Shared master data** — one customer list, one item/part list, one chart
   of accounts. Modules are *views* on this shared data, never silos.
2. **Document workflows** — the sell side runs
   `Quote → Order → Delivery/Service → Invoice → Payment`; the buy side runs
   `RFQ → Purchase Order → Goods Receipt → Vendor Bill → Payment`. Each
   document is a record with a status; downstream documents are *derived from*
   upstream ones (an invoice is generated from an order, not retyped).
3. **A posting engine** — every money document writes **double-entry journal
   entries** to an append-only ledger. Posted documents become immutable;
   mistakes are corrected with credit notes or reversals, never by editing
   history. This is what makes "the books" trustworthy, and it is the single
   biggest thing spreadsheets can't do.

Everything else — payroll, MRP, POS, CRM — is layered on those three.

**Why this matters for us:** you cannot bolt double-entry onto a flat
`invoices` table later without a painful rewrite. The ledger has to exist from
the first money feature onward. This is the most important architectural
decision in the whole plan.

---

## 2. The landscape (checked 2026)

Grouped by who they serve and what they cost. Prices are published list prices
or vendor-neutral estimates at time of research; treat every number as a range,
not a quote.

| Tier | Product | Model | ~Cost (published / est.) | Fit |
|---|---|---|---|---|
| Enterprise | SAP S/4HANA, Oracle, NetSuite | Per-user subscription | NetSuite ≈ $999/mo + $99/user | Not us |
| SMB | SAP Business One | Per-user, partner-led | $95–$250/user/mo + $15k–$150k implementation | Established product/distribution firms |
| SMB | Dynamics 365 Business Central | Per-user | $80–$110/user/mo | Microsoft-stack shops |
| SMB | Acumatica | Usage-based, quote | commonly $1k–$3k+/mo, unlimited users | Mid-market, incl. construction edition |
| Budget | **Odoo** | Open-core, per user | Community: free (self-host, weaker); Standard ≈ $11–25/user/mo | Broad modular suite; the "default" SMB ERP |
| Budget | **ERPNext** | GPLv3, free self-hosted | $0 + hosting (Frappe Cloud from ~$5–10/site/mo) | Most complete free ERP; framework-driven |
| Budget | Zoho One | Per employee | ~$35/employee/mo | Broad cloud suite, cloud-only |
| Micro | **T3** (Ten Solutions, Spain) | SaaS | €5.90/mo | Invoicing/projects/treasury for Spanish SMEs (Veri*Factu) |
| Micro | T3 (Chanjet/用友, China) | SaaS | budget tier | Financials + inventory for micro-enterprises |
| Micro | Wave, QuickBooks, Xero | SaaS | $0–$70/mo | Accounting-only; no work orders, no job costing |
| Micro | Tally (India) | Perpetual-ish | very low | The original "ERP on one PC" |
| Vertical | Jobber, ServiceTitan | SaaS | $/mo, field-service | Trades scheduling + invoicing, cloud-only |
| Vertical | CrewCost, Werx, ComputerEase, Sage 300 CRE | SaaS/on-prem | $50k+/yr for the big ones | Construction accounting (job costing, AIA billing, retainage) |

**Five-year cost for a 50-user business** (2026 list-price study): Odoo
Standard ≈ $32k, SAP B1 ≈ $285k+, NetSuite ≈ $450k–$900k, ERPNext ≈ $2.4k in
hosting *plus implementation*, a custom-built ERP ≈ $22k–$44k. Per-seat SaaS is
only cheapest below roughly 15 users — which is exactly the segment below.

**The gap in the market is real.** Under ~15 users, one location, no IT staff,
$0 budget: today's answer is "spreadsheets + QuickBooks + paper work orders."
Nobody sells them a locally-hosted ERP-grade system for the price of a single
license — because per-user SaaS can't. A $0-license product that runs on a PC
they already have can. That's the product we're building.

---

## 3. Ten lessons from studying these systems

1. **Ledger-first or never.** ERPNext keeps a full double-entry GL under every
   module from day one. Retrofitting money math onto flat tables is the #1
   cause of ERP rewrites. Decide now, before the first invoice.
2. **Schema-driven metadata is the architecture of record.** ERPNext is built
   on "DocTypes" — declarative object definitions that generate forms, APIs,
   lists and reports. **Our `shared/schema.js` is already this pattern.** It's
   our biggest existing asset: one field added there surfaces everywhere.
3. **One database, module = app.** Odoo's trick is that 80+ "apps" are views
   on one Postgres schema. We already have the same shape: collections + one
   settings object + one activity log.
4. **Documents are state machines with immutable posted states.** SAP
   discipline: once posted, an invoice never changes; corrections are credit
   notes. Small businesses find this weird for about a week, then it protects
   them from themselves.
5. **Adopt incrementally.** Odoo gets in the door with one app and expands.
   Ship the one workflow that pays for itself immediately — invoicing — then
   grow. Don't build MRP.
6. **Per-user licensing is the quiet killer.** Costs grow with success. Our
   $0-license, unlimited-users model is not just cheaper, it's the wedge.
7. **Self-hosting = owning the risk.** Make backups trivially easy (we
   already have export/import + atomic writes) and version the data model with
   migrations.
8. **Simplicity wins the micro tier.** T3 and Tally survive on "one screen per
   job." Every module we add must be understandable in one screen + one form.
9. **Implementation is where ERPs fail, not features.** For a self-serve
   product that means: opinionated defaults, seed data, a CSV/JSON importer,
   and a 10-minute first-run path. We have seeds and inline editing already.
10. **Construction is accounting with a job dimension.** The construction ERP
    category (ComputerEase, CrewCost, Acumatica CE) is defined by: **job
    costing by cost code, schedule of values, progress/AIA billing,
    retainage, committed costs, WIP reporting.** A "Jobs" layer that every
    transaction can be tagged to gets a small contractor 80% of that value.

---

## 4. Architecture: a mini-ERP that runs on a $100 PC

### Hardware profile

Any machine that can run Node 18+: an old desktop, a 4 GB mini-PC, a NAS, a
Raspberry Pi-class SBC. A shop's realistic data volume (thousands of documents
a year) lands at well under 100 MB/year. No GPU, no cloud, no internet
required. The LAN is the network; the browser is the client.

### Decision 1 — storage: SQLite, built into Node

Node ships SQLite natively (`node:sqlite`): added in Node 22.5, unflagged since
22.13/23.4, release-candidate stability. That means **zero npm dependencies,
one file on disk, real ACID transactions** — ideal for money math.

- The current `lib/db.js` (JSON file, debounced atomic writes) is great for
  low-write operational data and stays the model for the *demo* mode, but the
  money layer needs transactions and queryable history.
- Plan: swap the server's storage engine for `node:sqlite` behind the *same*
  API surface (`/api/state`, SSE, CRUD). Ship a one-time importer that reads
  the old `db.json`. Keep JSON export/import as the universal backup format.
- Keep the browser localStorage demo mode exactly as is — it's a killer demo
  story: the product can run live on grizzlyse.com.

### Decision 2 — double-entry ledger from day one (but hidden)

Core tables (sketch):

```
accounts        chart of accounts (seeded: Cash, AR, AP, Inventory, Labor,
                Revenue - Repairs, Revenue - Parts, Tax Payable, ...)
journal_entries id, date, memo, source_type, source_id (the document that caused it)
entry_lines     entry_id, account_id, debit, credit   -- sums must balance
```

- Invoices, bills, payments, stock moves all **post** balanced entries.
- Users never see debit/credit unless they open "Reports". They see invoices,
  payments, and plain-language reports (who owes us, what we own, did the job
  make money).
- Stock becomes a **moves ledger** too: `stock_moves` (part, qty in/out,
  cost, reason, job/WO ref) — the on-hand qty becomes *computed*, which fixes
  race conditions and gives per-move history for free.

### Decision 3 — schema.js grows into an ERP schema

Extend `shared/schema.js` with:

- **Master-detail documents**: a `lines` sub-array on quote/order/invoice/PO
  records (the current single-table model doesn't support line items yet).
- **Posting rules per collection** ("invoice posted → post AR + revenue +
  tax; part lines create stock moves").
- **Computed fields are already a thing** (`nextDue`) — the same mechanism
  computes document totals, AR aging, job costs.

### Decision 4 — keep the architecture that already works

Zero-dependency Node monolith, SSE live sync, schema-driven tables/forms,
kiosk wall board, dual demo/server modes, `node --test`. No message queue, no
Redis, no background workers: due-date math stays compute-on-read; period-end
reports are computed on request. Add eventually: a lightweight auth layer
(PIN/passcode + roles) in front of money screens, and PDF invoice generation.

### What we will NOT do

No multi-tenant cloud, no per-seat anything, no telemetry, no account system
required for a shop to start, no module that needs a second server.

---

## 5. Gap analysis — Shopline today

| Module | Status today | Mini-ERP target |
|---|---|---|
| Work orders / Kanban | ✅ strong | keep; becomes "Jobs" companion |
| Assets / equipment register | ✅ strong | keep; gains cost history |
| Preventive maintenance | ✅ strong | keep |
| Parts inventory | ⚠️ qty column + min flag | moves ledger, valuation, reorder POs |
| Vendors | ✅ list only | gains POs, bills, AP balances |
| People | ⚠️ roster only | gains timesheets (hours per job/WO) |
| Shared resources | ✅ | keep |
| Activity audit log | ✅ (300 items) | persist permanently in DB |
| **Customers** | ❌ | new: master data + balances |
| **Quotes → Invoices** | ❌ | new: document state machine + line items |
| **Payments / AR** | ❌ | new: ledger-backed, aging report |
| **Purchasing / POs / Bills / AP** | ❌ | new: the buy-side mirror |
| **General ledger / books** | ❌ | new: hidden double-entry core |
| **Tax handling** | ❌ | new: rate + summary export for the accountant |
| **Jobs / projects / job costing** | ❌ | new: the construction layer |
| **Time tracking** | ❌ | new: feeds job cost + payroll export |
| **Reports** | ⚠️ overview KPIs only | new: reports module |

---

## 6. Roadmap

Each phase is independently shippable; every phase keeps demo mode working.

**Phase 0 — Foundations**
Rename + brand pass. Swap server storage to SQLite (same API, db.json
importer). Extend schema.js for line items and posting rules. Roles skeleton
(PIN/actor identity → roles later). No new user-facing features.

**Phase 1 — Money in** *(the wedge — every shop needs to bill)*
Customers collection. Quotes → Invoices with line items (parts pull live from
stock; labor lines with rates). Payments received. AR aging. Invoice PDF +
print view. Ledger goes live under it all.

**Phase 2 — Money out**
Purchase orders → goods receipts (stock moves) → vendor bills → payments.
AP + who-we-owe report. Parts get move history, valuation, and "reorder"
driven by min qty.

**Phase 3 — Jobs** *(the construction layer)*
Jobs with customer + status + budget. Cost codes. Tag WOs, time, parts,
POs and invoices to a job. Job profitability view (quote vs actual). Later
construction extras: schedule of values, progress billing, retainage.

**Phase 4 — Time & crew**
Timesheets per person/week, assignable to WO or job. Feeds job costing and a
payroll *export* (hours by person/job) — not payroll itself.

**Phase 5 — Reports & handoff**
P&L-lite, simple balance view, sales by customer/item, inventory valuation,
tax summary export (CSV/PDF) for the accountant. Optional POS-lite "counter
sale" flow for retail shops. Optional per-country e-invoice adapters.

Throughout: the Overview dashboard and kiosk evolve into role-aware homes
(office vs. shop floor vs. wall TV).

---

## 7. Naming

### Verdicts on the names already in play

| Name | Verdict | Notes |
|---|---|---|
| **Shopline** | ❌ taken | SHOPLINE (Singapore) is a commerce/POS platform with **600k+ merchants** — same audience ("shops"), adjacent category. Fine as an internal codename; bad to grow a product on. |
| **Dashy** | ❌ taken | Popular open-source dashboard (Lissy93/dashy, ~20k★). Same category collision. |
| **Grizzdasy** | 🤏 possible but rough | Unique and un-Googleable (a real plus!), but hard to say, spell and infer. Works as an inside joke; risky as a product name. |
| **GrizzLine** | ❌ conflicted | Memphis Grizzlies' official drumline; grizzline.com is parked. |
| **BearWorks** | ❌ taken | bearworks.com — funded AI sales platform. |
| **ShopDen / WorkDen / JobJar** | ❌ taken | Existing shopping/budget/job-board apps. |
| **BearDen** | ⚠️ muddy | "The BEAR Den" app exists; "BearsDen" was an existing system. |
| **GrizzWorks** | ✅ open-ish | Only hit found anywhere is a ham-radio LLC copyright line. Bear brand + "works" (workshop, work orders). |
| **Grizzly ERP** | ✅ open | Zero cleverness, total clarity. "ERP" as a descriptor under the Grizzly brand. |

### Shortlist

1. **GrizzWorks** *(recommended)* — bear brand tie-in, "works" reads as
   workshop + work orders; tagline: *"The mini-ERP for shops that hate
   subscriptions."* Runs at `grizzlyse.com/grizzworks` or
   `erp.grizzlyse.com`.
2. **Grizzly ERP** — the plain option; impossible to misunderstand what it
   does; ages well if the product line grows (`Grizzly POS`, `Grizzly Jobs`).
3. **GrizzOps** — leans operations/floor; slightly narrower.
4. **Keep Shopline** — only if this stays an internal tool for one shop;
   it's the weakest choice for anything branded via grizzlyse.com.

Naming criteria used: spellable on a phone, says "runs your shop," ties to
Grizzly Systems Engineering, no software-category conflicts, and a free path
to a web home on the domain already owned.

*(Do a trademark/domain check before printing anything on a truck — this was
a quick conflict scan, not legal clearance.)*

---

## 8. Honest limits

- **Not tax-filing or GAAP software.** The ledger is trustworthy; the tax
  return still goes to the accountant via export. The honest pitch is "your
  accountant will love the export," not "replaces your accountant."
- **E-invoicing is per-country.** Mandates (Veri*Factu in Spain, similar in
  Italy/France/etc.) mean an adapter layer; design the invoice as a template +
  format plug-in, implement countries one at a time.
- **Single-node, single-shop.** One database per business. Multi-shop is
  multi-server, or a company dimension added deliberately much later.
- **No payroll.** Hours in, export out. Payroll tax is a compliance minefield
  that even ERPs delegate.
- **Auth.** Trusted-LAN with no login is fine for a whiteboard replacement;
  once real money documents live in it, a PIN + role gate is the first
  security layer to add.

---

## 10. Build status — what shipped (v2.0.0)

- **Name:** GrizzWorks. (Shopline retired — SHOPLINE is a 600k-merchant
  commerce platform in the same audience.)
- **Engine:** unified record engine (`shared/records.js`) + money engine
  (`shared/erp.js`) shared verbatim by the Node server and the browser demo —
  posting rules cannot drift between modes.
- **Storage decision (revised):** the JSON-file store stays as the engine's
  persistence for now (atomic temp+rename writes, single-writer in-process,
  one file to back up; Node 18 compatibility preserved). The ledger, moves
  and reports are written against a plain-db-object interface, so a SQLite
  (`node:sqlite`) adapter behind the same API remains the planned upgrade
  once a shop outgrows JSON-file scale.
- **Shipped modules:** customers, jobs, quotes→invoices→payments, POs with
  goods receipts (GRIR posting, moving-average cost), vendor bills +
  payments, time entries, stock moves, double-entry ledger, chart of
  accounts, business profiles, reports (P&L, AR/AP aging, job costing,
  inventory valuation, sales, journal), document print, update checker,
  first-run profile picker, full rename + rebrand.
- **Tests:** 27 green — money flows end-to-end (HTTP + engine + demo parity),
  guardrails (overpay/draft-payment/locked-document/append-only), report
  math, catch-up idempotency, boot/deploy shapes.

---

## 11. Sources (key reads behind the numbers)

- Odoo / ERPNext / SAP B1 / NetSuite comparisons and 2026 list-price studies
  (ERP Research, Nimblechapps, ClearPick, BengalTech 5-year TCO analysis).
- T3 (Ten Solutions, Spain) product pages — Veri*Factu SME ERP at €5.90/mo;
  Chanjet T3 (Yonyou) SMB financials.
- Construction ERP feature literature (Deltek ComputerEase, Acumatica
  Construction Edition, CrewCost, Werx, ERP Research construction guide) —
  job costing, SOV/AIA billing, retainage, committed costs, WIP.
- Node.js `node:sqlite` docs (v22.5 added; unflagged v22.13/v23.4; RC v25.7).
