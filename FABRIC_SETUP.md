# Pricing Tool: moving from Supabase to a SQL database in Fabric

The pricing tool keeps running in Azure Static Web Apps exactly as it does today. Only where the
data lives changes: it moves from Supabase to a **SQL database in Microsoft Fabric**. The page
reaches it through **Fabric API for GraphQL**, using the same Microsoft account people already
sign in with. Nothing new is hosted: no Azure Functions, no servers, no secrets in the site.

```
Browser ── Static Web Apps sign-in (unchanged) ──> the site
Browser ── Entra ID token (MSAL, same account) ──> Fabric API for GraphQL ── as that user ──> SQL database (pricing.*)
```

## What changed in the code

| File | Change |
| --- | --- |
| `app.js` | Every Supabase call is now a call to a stored procedure. The calculations and screens are unchanged. |
| `db.js` | New. Signs in to Fabric (usually silently) and calls procedures through GraphQL. Exposes `window.PricingDb`. |
| `config.js` | Same production/staging switch by hostname as before, but each environment now has a Fabric GraphQL endpoint instead of a Supabase URL and key. Tenant and app (client) IDs are shared. None of these are secrets. |
| `auth-redirect.html` | New. A blank page that Microsoft sign-in returns to. |
| `vendor/msal-browser-4.30.0.min.js` | Microsoft Authentication Library (MIT licence), served from the site so it doesn't depend on a CDN. |
| `index.html` | Loads MSAL, `config.js`, `db.js` and `app.js` instead of supabase-js. Two lines of text updated. |
| `sql/fabric/01_schema.sql` | Tables in schema `pricing`, with the same column names as Supabase. |
| `sql/fabric/02_procedures.sql` | The 17 procedures the app calls, plus two helper functions. |
| `sql/fabric/03_security.sql` | The `pricing_app_user` role: execute procedures, nothing else. |
| `sql/fabric/export-supabase-data.mjs` | One-off export of the existing Supabase data as a T-SQL script. |

### Security is tighter than before

Today the Supabase anon key in `config.js` is public: anyone who opens the site's files has it. Row-level
security grants `anon` full access to every table, including cost rates and the admin list. The
Admin tab is hidden in the browser, but nothing in the database enforces it.

In the Fabric version:

- People can only **run the pricing procedures**. They cannot read or change tables directly, even
  with their own token and a SQL client.
- **Admin actions are checked in the database.** Every admin procedure looks up the caller's
  Microsoft sign-in in `pricing.admins` and refuses anyone else. The admin list is returned only to
  admins.
- **Audit fields** ("created by" and "last edited by") come from the sign-in, not from the browser.
- **A save is one transaction**: project, scenario, team, phases, allocations and fees are all saved,
  or none of them is. In Supabase a failed save could leave half a scenario behind.

**Once the move is done, disable the publishable keys of both Supabase projects** (or pause the
projects). Until then, the old data stays readable and writable by anyone who has the old
`config.js`.

---

## Setup

You'll need Fabric on a capacity, the right to register an app in Entra ID (or someone who can),
and the ability to create a security group.

**Two environments, as today.** `config.js` sends `apps.thrivence.com` to production and every other
address (PR previews, localhost) to staging, so an unknown host can never write to production data.
Do steps 1–3 **twice**: once for production, once for staging. The simplest layout is two
workspaces, e.g. **Pricing Tool** and **Pricing Tool (Staging)**, each with its own SQL database and
GraphQL API. Then access to staging can be broader without touching production. Steps 4–5 are done
once.

### 1. Create the database and run the scripts

1. In the Fabric workspace: **New item → SQL database**. Name it, e.g. `PricingTool`.
2. Connect to it with **SSMS** or **VS Code (mssql extension)**. Fabric shows the server name under
   the database's **Settings → Connection strings**. Sign in with Microsoft Entra.
   These scripts use `GO` batch separators, which SSMS and VS Code handle. If you'd rather use
   Fabric's web query editor and it rejects `GO`, run each section between `GO`s separately.
3. Run, in order: `sql/fabric/01_schema.sql`, `02_procedures.sql`, `03_security.sql`. All three can be
   re-run safely.

### 2. Decide who can use the tool

1. In Entra ID, create a security group, e.g. **Pricing Tool Users**, and add the people who use the
   tool.
2. In the database, run (with your group's exact name):

   ```sql
   CREATE USER [Pricing Tool Users] FROM EXTERNAL PROVIDER;
   ALTER ROLE pricing_app_user ADD MEMBER [Pricing Tool Users];
   ```
3. **Share the database item** with the group. In the workspace, on the database, select **… → Share**,
   add the group, and leave every extra checkbox **unticked**. That gives Read, which only lets them
   connect; the role above decides what they can do.

> Don't give tool users a **Contributor**, **Member** or **Admin** role on the workspace. Those
> roles get full access to the database and bypass everything above. Share the two items instead.

### 3. Create the GraphQL API

1. Open the database and select **New → GraphQL API** (or **New item → API for GraphQL** in the
   workspace). Name it, e.g. `PricingToolApi`.
2. **Get data / Select data source** → choose **Single sign-on (SSO)** connectivity. This matters:
   SSO makes each request run as the signed-in person, which is what makes the admin checks and
   audit fields work. *Saved credentials* would run everyone as one account.
3. Choose the `PricingTool` database. In **Choose data**, open schema **pricing → Stored procedures**
   and tick all 17:

   `AddAdmin`, `CreateClient`, `DeleteRole`, `GetProject`, `GetProjectComparison`, `GetReferenceData`,
   `GetScenario`, `ListAllResources`, `ListProjects`, `RemoveAdmin`, `RenameScenario`, `SaveProject`,
   `SaveResource`, `SaveRole`, `SetPreferredScenario`, `SetResourceActive`, `SetScenarioArchived`

   Don't tick any tables or views. Leave the procedures as **mutations**, which is the default, and
   keep their names: the app calls them as `execute<Name>`.
4. Select **Load**.
5. On the API, select **… → Manage permissions → Add user**, add **Pricing Tool Users**, tick
   **Run Queries and Mutations**, and grant.
6. Select **Copy endpoint** and keep the URL for step 5. You'll have one for production and one
   for staging.

Quick check in the API's query editor (run as yourself):

```graphql
mutation { executeGetReferenceData { Result } }
```

You should get one row whose `Result` is a JSON document with `me`, `roles`, `resources`, `clients`
and `admins`. If `me.email` isn't your sign-in address in lower case, see Troubleshooting.

### 4. Register the app in Entra ID

1. **Entra ID → App registrations → New registration**: name `Pricing Tool (Fabric data)`, single
   tenant.
2. **Authentication → Add a platform → Single-page application**. Add a redirect URI for every
   address the tool is opened from:
   - `https://apps.thrivence.com/auth-redirect.html`
   - your staging address(es), e.g. the site's `….azurestaticapps.net` host
   - `http://localhost:4280/auth-redirect.html` if you test locally with the SWA CLI

   **PR previews:** Static Web Apps gives each pull request its own address, and Entra ID doesn't
   accept wildcards in redirect URIs. Until a preview's address is added here, signing in to Fabric
   on that preview fails with `AADSTS50011`. Add a preview's
   `https://<preview host>/auth-redirect.html` when you need to test on it; the registration allows
   up to 256 SPA redirect URIs. Alternatively, test on a named branch environment, whose address
   stays the same.
3. **API permissions → Add a permission → Power BI Service → Delegated →
   `GraphQLApi.Execute.All`**. Then **Grant admin consent** so users aren't asked to consent
   themselves; some tenants don't allow user consent at all.
4. Note the **Application (client) ID** and **Directory (tenant) ID** from the Overview page.

This can be a new registration or the one Static Web Apps already uses for sign-in. A separate one
keeps the two concerns apart.

### 5. Fill in `config.js`

Fill in `TENANT_ID` and `CLIENT_ID` from step 4, and the production and staging
`FABRIC_GRAPHQL_ENDPOINT`s from step 3. The hostname switch is unchanged. If a value is still a
placeholder, the sign-in screen says so instead of trying to connect.

### 6. If the site has a Content Security Policy

If `staticwebapp.config.json` sets a `Content-Security-Policy` header, it must allow:

- `connect-src`: `https://login.microsoftonline.com` and the GraphQL endpoint's host (the
  `….graphql.fabric.microsoft.com` part of the URL)
- `frame-src`: `https://login.microsoftonline.com`, for silent sign-in

Also make sure `/auth-redirect.html` isn't caught by a `navigationFallback` rewrite. Real files are
served as they are, so this only matters if a route rule rewrites it.

### 7. Move the existing data

Do this when nobody is using the tool, because later Supabase edits won't be copied.

Do it once per environment: production Supabase into the production database, staging Supabase
into the staging database. The Supabase URLs and publishable keys are the ones in the old
`config.js`. A publishable key is enough, because the current RLS policies let `anon` read every table.

1. On any machine with Node 18 or later, run (production shown; repeat with the staging URL and key
   into a separate file):

   ```bash
   SUPABASE_URL=https://syzzzwofvfkexecjkmsz.supabase.co SUPABASE_KEY=<production publishable key> node sql/fabric/export-supabase-data.mjs > 04_migrate_data.sql
   ```

   It reads every table, 1,000 rows per request, and writes one T-SQL script that inserts
   everything in a single transaction. Both new-style `sb_publishable_…` keys and older JWT keys
   work.

   **`04_migrate_data.sql` contains your pricing data, including cost rates. Don't commit it,** and
   delete it when you're done.
2. Run `04_migrate_data.sql` against the database, after steps 1–3 and while the tables are still
   empty. The last statement lists each table's expected and loaded row count; they should match.
   If anything fails, the whole load is rolled back. The usual cause is an orphan row in Supabase
   (e.g. an allocation pointing at a deleted team member); fix or delete it there and run again.

   IDs are kept exactly as they are, so links between projects, scenarios and team members don't change.
3. If you're **not** migrating, add the first admin yourself:

   ```sql
   INSERT pricing.admins (email, name) VALUES (N'you@thrivence.com', N'Your Name');
   ```

   Use the address `SELECT LOWER(SUSER_SNAME());` returns for you. Admins are matched on that.

### 8. Deploy and test

Deploy the site as usual. Then check:

- [ ] Sign in: the app opens. At most, a one-time **Continue with Microsoft** button appears.
- [ ] An admin sees the **Admin** tab; a non-admin doesn't.
- [ ] Open an existing project: phases, team, allocations and fees match what Supabase had.
- [ ] Create a project with a new client, save, reload, and open it again.
- [ ] Clone a scenario, set it preferred, archive the old one, rename one.
- [ ] Admin: add a team member, edit a tier, add and remove an admin.
- [ ] As a non-admin, try the Admin actions from the browser console, e.g.
  `PricingDb.call('AddAdmin', { Email: 'x@y.com' })`. You should get "Only admins can do this."

---

## How it works

**Sign-in.** Static Web Apps still handles the site sign-in (`/.auth/me`). After that, `db.js` asks
Entra ID for a second token, for Fabric, for the same account. Usually this is silent. If the browser
blocks it (third-party cookies) or consent is needed, the sign-in screen shows **Continue with
Microsoft**, which opens a popup once. The Fabric token is kept in session storage, so it's gone when
the tab closes.

**Calls.** Every procedure takes string arguments and returns one row with a single `Result` column
holding JSON in the same snake_case shape Supabase returned. `db.call('GetScenario', { ScenarioId })`
sends `mutation GetScenario($ScenarioId: String!) { executeGetScenario(ScenarioId: $ScenarioId) { Result } }`
and returns the parsed JSON. Errors raised with `THROW` in a procedure reach the user as the alert
text.

**Who is calling.** Inside the database, `pricing.CurrentUserEmail()` is `LOWER(SUSER_SNAME())`, the
caller's Microsoft sign-in name. It's used for admin checks and the audit columns.

**Reporting.** Tables in a Fabric SQL database are mirrored to OneLake automatically, so Power BI and
other Fabric tools can report on `pricing.*` without touching the app.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| "config.js is missing …" | `config.js` still has placeholders for that environment. |
| Sign-in works on apps.thrivence.com but not on a PR preview | That preview's `https://<host>/auth-redirect.html` isn't registered (step 4.2). |
| `AADSTS50011` redirect URI mismatch | The exact `https://<host>/auth-redirect.html` isn't registered as a **Single-page application** URI. |
| `AADSTS65001` consent required | Grant admin consent for `GraphQLApi.Execute.All` (step 4.3). |
| HTTP 401/403 from the GraphQL endpoint | The user isn't given **Run Queries and Mutations** on the API, or the database isn't shared with them. |
| "The EXECUTE permission was denied" | The user isn't in the database role. Check the `CREATE USER … FROM EXTERNAL PROVIDER` and `ALTER ROLE` step. |
| `Cannot query field "executeX"` | That procedure wasn't ticked in **Choose data**, or was renamed in the API. Re-open **Get data**, tick it, and keep the default name. After changing a procedure's output, refresh the API's schema too. |
| An admin isn't recognised as admin | Run `SELECT LOWER(SUSER_SNAME());` as that person (e.g. in the API editor via `executeGetReferenceData` → `me.email`) and make sure that exact value is in `pricing.admins`. |
| Popup blocked | Allow popups for the site; the popup only opens from the **Continue** click. |

## What has and hasn't been verified

Tested here against SQL Server 2022, which runs the same engine as Fabric SQL database:

- **All 17 procedures, through the real page.** A browser test drove the actual `index.html`,
  `app.js` and `db.js` through every screen:
  - create, save, re-save, clone, set preferred, archive and rename;
  - all the Admin actions;
  - the "Continue with Microsoft" path.

  A stand-in for the GraphQL endpoint ran each mutation as the signed-in user's own database login.
- **The security model.** A non-admin is refused admin actions and can't read tables directly.
- **The export script.** Tested against a fake Supabase API:
  - paging across 3,900 rows;
  - quotes, line breaks and accented names;
  - numeric IDs and missing timestamps.

  Its output loaded with matching row counts.

Only checkable in your tenant:

- **The exact response shape of Fabric's generated mutations.** `db.js` accepts both a single row
  and a list.
- **That `SUSER_SNAME()` returns the user's sign-in address under GraphQL SSO.** The quick check in
  step 3 confirms it.
