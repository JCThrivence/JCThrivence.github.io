# Thrivence Project Pricing Tool

Internal tool for pricing consulting engagements. Define project phases, build a project team, allocate hours per resource per phase, and see revenue, cost, and margin against targets — across multiple saved scenarios per project.

This is the v2 build: the v1 Project Planner rebuilt as a multi-view app in the Thrivence brand, plus scenarios, clients, analytics, and a complexity intake. The other modules from the formal spec (Resource Manager, Flex Planner, Weekly Tracker) are not built yet.

## Stack

| Layer | Choice |
| --- | --- |
| Frontend | Static HTML / CSS / vanilla JS. No framework, no build step. |
| Database | SQL database in Microsoft Fabric, reached through Fabric API for GraphQL |
| Auth | Azure Static Web Apps built-in auth, Microsoft Entra ID (site); MSAL, same Entra ID account (database) |
| Hosting | Azure Static Web Apps |

There is no build command. Azure Static Web Apps serves the files as-is.

## Files

```
index.html          Markup: sidebar shell, frozen header, six views, templates
app.js              All logic: calculations, rendering, charts, persistence calls
db.js               Data layer: Fabric sign-in (MSAL) and stored-procedure calls over GraphQL
styles.css          All styling: brand tokens, app shell, charts, print stylesheet
config.js           Entra ID tenant/app IDs + Fabric GraphQL endpoints (production and staging, chosen by hostname)
auth-redirect.html  Blank page Microsoft sign-in returns to (registered as the SPA redirect URI)
vendor/             Microsoft Authentication Library (MSAL Browser, MIT licence), served locally
staticwebapp.config.json   Azure Static Web Apps routing + Entra ID auth gate
sql/fabric/         Database scripts: schema, stored procedures, security, Supabase export
FABRIC_SETUP.md     How to set up Fabric, Entra ID and the data migration
```

## App structure (v2)

- **Sidebar navigation + frozen header.** Six views: Overview, Project Setup, Team, Allocations, Financials, Scenarios — plus a seventh, Admin, visible only to users in the admins allowlist. The header stays pinned with the project/client/scenario context, live KPIs (revenue, cost, margin, vs target), and the toolbar.
- **Branding** follows the Thrivence brand book (06.02.22): Merriweather headings, Roboto body, Thrivence Blue `#0032AD`, Thrivence Green `#60CD3C`, CCS Grey neutrals. The logo mark is drawn as inline SVG.
- **Clients** are a lookup (`clients` table) with a searchable combobox and an add-new option, so one client can have many projects without duplicate spellings.
- **Scenarios.** Each project has one or more scenarios, each with its own team, phases, allocations, notes, and (for fixed-fee projects) contract price. Scenarios can be created blank, cloned from the current one, renamed, archived, and one can be marked preferred (★). The Scenarios view compares all active scenarios side by side (table + chart) against project targets.
- **Project type:** Time & Materials, Fixed Fee, or Milestone-Based. Fixed Fee takes a contract price per scenario; margin is computed against staffing cost, with the bottom-up build shown as a reference. Milestone is a classification label for now.
- **Targets:** optional target revenue and/or target margin at the project level; every scenario is measured against the same goalposts.
- **Complexity intake:** six dimensions (scope ambiguity, stakeholder complexity, staffing risk, timeline pressure, data & system dependencies, commercial risk) rated 1-5, producing a composite score and Low / Moderate / High band shown on the Overview and the export. Display-only — it never changes pricing.
- **Analytics** (Overview + Financials): FTE vs 1099 revenue/cost/margin split, revenue and cost mix donuts, revenue/cost/margin by phase, hours by role, workforce economics table. Charts are hand-rolled inline SVG in a CVD-validated brand palette.
- **Resource info:** click any resource name for a popover with type (FTE/1099), tier, default bill rate, standard range, cost rate, and margin at the default rate. Capacity/skills fields are planned for later. A 1099 contractor's individual cost rate and margin are shown everywhere a resource appears (Team, Allocations, Financials, the exported report) — same as an FTE's tier cost rate, nothing about a 1099's cost is hidden.
- **Tiers:** every resource is assigned a tier (e.g. "Senior Consultant (SC 2)") instead of an individual cost rate. Each tier defines a standardized cost rate plus a minimum, target, and maximum bill rate — the same tier-level numbers feed every project's rate sliders and margin math. This means no FTE's true cost or salary is ever entered or stored in the app; only the tier's blended cost rate is used. 1099 contractors are the one exception: since their pay is an individually negotiated contract rate rather than salary, they carry their own `cost_rate` on the resource record instead of using their tier's. A tier can still be assigned to a 1099 for its bill-rate range, but cost always comes from the person, not the tier, whenever `resource_type = '1099'`. The database enforces this too: saving an FTE always clears any individual cost rate.
- **1099 billing rate is a multiplier of cost**, not a tier dollar band. When a 1099 with a cost rate on file is allocated to a phase, the billing rate defaults to 1.5x their cost rate, and the rate slider moves between 1.0x and 2.0x of cost instead of a dollar min/max (FTEs, and 1099s with no cost rate on file, still use the tier's dollar bill-rate band and slider as before). The slider labels, range messages, and resource popover show both the multiplier bounds and the dollar figures they resolve to for this person.
- **Project description:** a free-text field in Project Setup, alongside name, client, and project type.
- **Ownership & approval:** every project records who created it and who last edited it. The email is taken by the database from the caller's Microsoft sign-in (it can't be supplied by the browser); the display name comes from the signed-in Entra ID user. A Managing Director and a Project Manager are tagged by the creator. The MD dropdown lists resources explicitly flagged `is_md_approver`; the PM dropdown lists resources flagged `is_pm`. Both flags are set per resource from the Admin tab (Team Members → Edit) — a resource can be either, both, or neither, independent of tier or FTE/1099 type. These feed future approval workflows — today they're captured and displayed only.
- **Vacation days:** each phase allocation row has a per-resource "Vacation Days" field. It reduces that resource's effective planning weeks for that phase only (`vacation_days / 5`), which flows through to hours, revenue, and cost for that assignment.
- **Fee add-ons:** a scenario-level line-item table in Project Setup for costs and adjustments like travel, discounts, or markups, with three types:
  - **Pass-Through** — bills at cost, no discount or markup (a pure reimbursed expense, e.g. travel). Multiple lines allowed.
  - **Discount** — subtracts a dollar amount or a percentage from the project total so far (bottom-up/contract price plus every earlier Discount or Markup line's effect; Pass-Through cost is never included in that total). Multiple lines allowed.
  - **Markup** — adds a dollar amount or a percentage to that same running total. Multiple lines allowed.

  For both Discount and Markup, enter either the $ or the % field and the other updates to match — the % is always relative to the running total at that line's position, so stacking several Discount/Markup lines applies each on top of what the ones before it left. Add-on revenue/cost roll into the scenario's totals alongside the staffing build.
- **Admin tab:** add, edit, and deactivate team members (name, FTE/1099 type, tier, MD-approver / PM flags, and — only for 1099s — their own cost rate); add, edit, and delete tiers and their cost rate + rate bands (min / target / max bill rate, sort order); and manage the admins email allowlist. The team-member form only shows a cost-rate field when Type is set to 1099; FTEs never get one, so editing an FTE never exposes or requires an individual's true cost. A 1099's cost rate is visible everywhere in the app (see "Resource info" above), not just here. The tab is only shown to signed-in users whose email is in the allowlist, and every admin action is also checked by the database — see "Access model" below.

## Configuration

`config.js` holds the Entra ID tenant ID and app (client) ID, plus the Fabric GraphQL endpoint for both the production and staging databases, and picks the endpoint by the page's hostname (see "Production vs staging database" below).

None of these values are secrets, and committing them is expected: access is controlled by Entra ID sign-in and by permissions in Fabric and the database, not by anything in this file. See "Access model" below.

That said, keep this repository private.

Setting up Fabric and Entra ID from scratch, and moving data over from Supabase, is covered step by step in [FABRIC_SETUP.md](FABRIC_SETUP.md).

## Production vs staging database

Two Fabric SQL databases are in use, each with its own API for GraphQL (ideally in separate workspaces).

| Page served from | Database |
| --- | --- |
| `apps.thrivence.com` (exact match) | production |
| anything else: PR previews, localhost, a file opened from disk | staging |

`config.js` checks `window.location.hostname` against `PRODUCTION_HOSTS`. Staging is the default, so an unknown host can never reach production data. The workflow does not change the config. If the production hostname changes (or another one is added), update `PRODUCTION_HOSTS` in `config.js`. Otherwise production would silently point to staging. Nothing in GitHub settings or secrets controls this.

Every address the tool is opened from must be registered as a Single-page application redirect URI (`https://<host>/auth-redirect.html`) on the Entra ID app registration. Entra ID doesn't accept wildcards, and each PR preview has its own address, so add a preview's URI before testing on it; until then, connecting to the database there fails with `AADSTS50011`.

Rules for schema changes:

1. Change the scripts in `sql/fabric/` (they're written to be re-runnable: `CREATE OR ALTER` for procedures, guarded `CREATE` for tables). Run them on **staging** first and test in the PR preview.
2. If a procedure's output or parameters changed, refresh the staging GraphQL API's schema in Fabric (and tick any new procedure in **Get data**).
3. After the PR is merged to `main`, run the same scripts on **production** by hand and refresh the production API the same way. Nothing applies them automatically.
4. Staging holds test data only. Do not copy real client data or cost rates into it.

Opening `index.html` from a checkout uses staging, because the host is not `apps.thrivence.com`.

## Database setup

Run `sql/fabric/01_schema.sql`, `02_procedures.sql` and `03_security.sql`, in order, against a new SQL database in Fabric, then create the API for GraphQL over the 17 stored procedures. [FABRIC_SETUP.md](FABRIC_SETUP.md) has the full steps, including permissions and the one-time Supabase data export (`sql/fabric/export-supabase-data.mjs`).

All tables live in the `pricing` schema with the same column names the Supabase tables had. Tables in a Fabric SQL database are mirrored to OneLake automatically, so Power BI and other Fabric tools can report on them without involving the app.

## Authentication

Sign-in to the **site** is handled entirely by Azure Static Web Apps' built-in Entra ID ("Easy Auth"), configured in `staticwebapp.config.json` and the Static Web App resource's Authentication blade in the Azure Portal — there is no password and no login form in the app itself. `staticwebapp.config.json` requires the `authenticated` role on every route, so an unauthenticated visitor is redirected straight to Microsoft sign-in before any app content loads. The one exception is `auth-redirect.html`, a blank page that Microsoft sign-in returns to when the page connects to Fabric. It's open to anyone, so that sign-in still completes if the site session has expired; it contains no app content or data. `app.js` reads the signed-in user's identity from `/.auth/me` and signs out via `/.auth/logout`.

To reach the **database**, `db.js` then uses MSAL to get a Fabric token for the same Entra ID account (scope `GraphQLApi.Execute.All`). This is normally silent; if the browser blocks it or consent is needed, the sign-in screen shows a **Continue with Microsoft** button that opens a popup once. The token is kept in session storage only.

Anyone in the tenant can still sign in to the site, but only members of the Entra ID group given access in Fabric (e.g. **Pricing Tool Users**) can load or save data. Everyone else gets a permission error from the database. To keep "everyone in the organization" behaviour, make that group a dynamic group of all users.

## Access model

Every read and write goes through a stored procedure in the `pricing` schema, called through Fabric API for GraphQL with **single sign-on**, so each request runs in the database **as the signed-in user**.

- Users are in a database role (`pricing_app_user`) that can **only execute the pricing procedures**. They cannot select, insert, update or delete table rows directly — not through the API, and not with their own token and a SQL client.
- Anyone in that role can read and edit every project and can read tier cost rates (the margin math in the browser needs them). This is intentional for a small trusted group.
- **Admin actions are enforced by the database.** Every admin procedure (team members, tiers, admin list) checks the caller's sign-in, `LOWER(SUSER_SNAME())`, against `pricing.admins` and refuses anyone else. The admin list itself is only returned to admins. The Admin tab is hidden for non-admins as a convenience; it is no longer the only gate.
- Saves run as **one transaction**: project, assessment, scenario, team, phases, allocations and fee add-ons are all written, or none are.

To add or remove an admin without going through the app (e.g. to bootstrap the very first one, or recover if the allowlist is ever emptied), insert into or delete from `pricing.admins` as the database owner, e.g. in the Fabric query editor. Emails are stored lower case and must match what `SELECT LOWER(SUSER_SNAME());` returns for that person. The app itself won't let the last admin be removed.

Don't give tool users a Contributor, Member or Admin role on the Fabric workspace: those roles have full access to the database and bypass the procedures. Share the database (Read) and the API (Run Queries and Mutations) with the group instead.

## Known limitations

- **Concurrent saves overwrite silently.** Saving replaces the active scenario's phases and assignments wholesale. Last save wins, with no warning.
- **Tier cost rates are visible to any user of the tool.** No per-role access control on reads. Individual true cost/salary is never stored, so this exposure is limited to the standardized tier cost rate and 1099 contract rates, not any one FTE's pay.
- **No full audit trail.** Each project records its creator and last editor (taken from the sign-in), but not a history of changes.
- **No delete-project function in the UI** (scenarios can be archived). Deletion requires running SQL against the database as its owner (`DELETE pricing.projects WHERE id = …` removes its scenarios, phases and allocations with it).
- **Public holidays are not excluded** from planning-week calculations. Only weekends are skipped.
- **PR previews need their redirect URI registered** before the database can be reached from them (see "Production vs staging database").

## Calculation notes

- **Planning weeks** = inclusive business days between start and end, divided by 5.
- **Effective weeks** (per resource, per phase) = planning weeks - vacation days / 5, floored at 0. **Hours** = effective weeks x hours per week.
- **Revenue** = hours x billing rate. **Cost** = hours x the resource's cost rate, which is the resource's tier cost rate for an FTE, or that person's own cost rate for a 1099 contractor (see "Tiers" above). **Margin** = revenue - cost.
- A new allocation's billing rate defaults to 1.5x the resource's cost rate for a 1099 with a cost rate on file (rate slider: 1.0x-2.0x of cost), or the tier's target bill rate otherwise (rate slider: tier min-max, in dollars).
- **Fixed-fee** projects with a contract price entered use that price as revenue at the project level; per-phase and per-resource tables stay bottom-up. Fee add-ons (travel, discounts, markups) are additional to either the contract price or the bottom-up build, not part of it.
- **Fee add-on math:** Pass-Through bills at cost, no discount or markup applied (it's a reimbursed expense). Discount and Markup each apply against a running base that starts at the bottom-up/contract price and, moving down the list, grows or shrinks by every earlier Discount or Markup line's dollar effect (Pass-Through cost is never included in base): $ amount = base x %/100, where entering either the $ or the % field recomputes the other from that line's base. A Discount subtracts its $ amount from price; a Markup adds it. Any number of Discount and Markup lines are allowed and are applied in the order they're listed.
- A resource with no tier assigned (or whose tier has no `cost_rate`) is costed at zero, which would report a 100% margin. The UI shows a warning banner naming any affected resources rather than silently overstating profitability.
- **Complexity score** = mean of answered dimensions; < 2.5 Low, < 3.5 Moderate, else High.

## PDF export

"Export PDF" populates a hidden `#reportView` element and calls `window.print()`. The print stylesheet hides the app UI and shows only the branded report: header with logo, scenario and type chips, metric tiles, phase summary, workforce economics, resource summary, notes, and per-phase allocation detail. Printing via Ctrl+P works too, via a `beforeprint` handler.

## v2 scope (remaining)

- Cost-rate access control by role (editing rates and team members is now admin-only in the database; reading tier cost rates is still open to every user of the tool)
- Concurrent-edit warning (NF-05 in the spec)
- Resource capacity and skills profiles
- The remaining modules from the formal spec
