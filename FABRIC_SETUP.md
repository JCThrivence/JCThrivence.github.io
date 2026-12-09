# Moving the Pricing Tool's data from Supabase to a SQL database in Fabric

This setup adds no new servers. The browser signs the user in with Entra ID and calls
**Fabric API for GraphQL**. That API runs stored procedures in a **SQL database in Fabric** as the
signed-in user. The only pieces involved are things you already have: Fabric, Entra ID,
and the existing site hosting.

```
Browser (pricing tool) --Entra ID sign-in (MSAL)--> token
Browser --HTTPS + token--> Fabric API for GraphQL --as the user--> SQL database in Fabric
                                                                      pricing.SaveProject / ListProjects / GetProject / DeleteProject
```

## What's in this repo

| File | Purpose |
| --- | --- |
| `fabric/schema.sql` | Creates the `pricing` schema: the `Project`, `Phase` and `Assignment` tables, four stored procedures, and the `pricing_app_user` role |
| `fabric/fabric-data.js` | Browser data layer: sign-in, token handling, GraphQL calls. Exposes `window.FabricData` |
| `fabric/fabric-config.example.js` | Template for tenant ID, client ID and GraphQL endpoint. Copy it to `fabric/fabric-config.js` |
| `fabric/redirect.html` | Blank page used as the sign-in popup's redirect target |
| `vendor/msal-browser-4.30.0.min.js` | Microsoft Authentication Library (MIT), included so the tool doesn't depend on a CDN |
| `app.js` | Adds **Save to Fabric** and **Open from Fabric** handlers. They only turn on when the buttons below exist |

Cost rates never go to the database. `fabric-data.js` builds the saved document from a fixed list
of allowed fields, and `pricing.SaveProject` rejects any payload that contains a `costRate` or
`cost` field. Only the inputs (phases, resources, hours, bill rates) and the total hours and
revenue are stored.

## Setup steps

### 1. Create the database (Fabric admin or workspace admin)
1. In the Fabric workspace, select **New item → SQL database** and name it something like `PricingTool`.
2. Open the database, select **New query**, paste in all of `fabric/schema.sql`, and run it.
3. Create an Entra ID security group, for example **Pricing Tool Users**, then run:
   ```sql
   CREATE USER [Pricing Tool Users] FROM EXTERNAL PROVIDER;
   ALTER ROLE pricing_app_user ADD MEMBER [Pricing Tool Users];
   ```
   Members of this group can run the four procedures and nothing else.

### 2. Create the GraphQL API
1. In the database, select **New → API for GraphQL** and name it `PricingToolApi`.
2. When asked for connectivity, choose **Single sign-on (SSO)**. That way each call runs as the
   signed-in user, and `CreatedBy`/`UpdatedBy` record who saved.
3. In **Choose data**, select only the four stored procedures in the `pricing` schema:
   `SaveProject`, `ListProjects`, `GetProject` and `DeleteProject`. Don't select the tables.
4. Open the **Schema explorer** and check the generated mutation names. They should be
   `executeSaveProject`, `executeListProjects`, `executeGetProject` and `executeDeleteProject`.
   If yours are different, set them under `operations` in `fabric-config.js`.
5. Select **Copy endpoint** and keep the URL for step 4.

### 3. Give users access
- **SQL database item → Share:** share it with **Pricing Tool Users** with only the basic **Read**
  permission. Leave the extra boxes ("Read all data", etc.) unchecked.
- **API for GraphQL item → Manage permissions → Add user:** add **Pricing Tool Users** with
  **Run Queries and Mutations**.
- Don't add pricing users to the workspace itself. A Contributor role would give them direct
  access to the tables.

### 4. Register the app in Entra ID
1. Go to **Entra ID → App registrations → New registration**. Name it `Thrivence Pricing Tool` and
   choose single tenant.
2. Under **Authentication → Add a platform → Single-page application**, add these redirect URIs:
   - `https://<your-site-host>/fabric/redirect.html`
   - for local testing, also `http://localhost:8080/fabric/redirect.html`
3. Under **API permissions → Add a permission → Power BI Service → Delegated**, add
   `GraphQLApi.Execute.All`. If your tenant requires it, select **Grant admin consent**.
4. Note the **Application (client) ID** and **Directory (tenant) ID**.
5. Optional: under **Enterprise applications → (the app) → Properties**, set **Assignment
   required** to *Yes* and assign **Pricing Tool Users**, so only that group can sign in.

### 5. Configure and wire up the page
1. Copy `fabric/fabric-config.example.js` to `fabric/fabric-config.js` and fill in the tenant ID,
   client ID and GraphQL endpoint. None of these are secrets.
2. In the pricing tool's `index.html`, load the scripts **before** `app.js`:
   ```html
   <script src="vendor/msal-browser-4.30.0.min.js"></script>
   <script src="fabric/fabric-config.js"></script>
   <script src="fabric/fabric-data.js"></script>
   <script src="protected_resources.js"></script>
   <script src="app.js"></script>
   ```
3. Add the two buttons next to the existing Save/Open Project buttons:
   ```html
   <button class="btn secondary" id="openFabricBtn">Open from Fabric</button>
   <button class="btn primary" id="saveFabricBtn">Save to Fabric</button>
   ```
4. Remove the Supabase client `<script>`/import, the Supabase URL and anon key, and every
   `supabase.from(...)` call. Point those calls at `window.FabricData` instead:

   | Supabase | Fabric |
   | --- | --- |
   | `supabase.from('projects').insert(...)` / `.upsert(...)` | `FabricData.saveProject(project, { projectId, totals })` |
   | `supabase.from('projects').select(...)` | `FabricData.listProjects()` |
   | `supabase.from('projects').select().eq('id', id)` | `FabricData.getProject(id)` |
   | `supabase.from('projects').delete().eq('id', id)` | `FabricData.deleteProject(id)` |
   | `supabase.auth.*` | `FabricData.signIn()` / `signOut()` / `getAccount()` |

   The first save of a new project returns a `ProjectId`. Pass it back on later saves so they
   update that project instead of creating a new one. `app.js` already does this.

### 6. Move existing Supabase data
Pick whichever fits how much data there is:
- **Small amount:** export each Supabase row's project JSON, open it in the tool with
  **Open Project**, and select **Save to Fabric**.
- **Larger amount:** in Supabase, export the table as CSV (Table editor → Export) or connect a
  Fabric **Dataflow Gen2** or **pipeline** to Supabase's Postgres connection string. Load the
  rows into a staging table, then call `pricing.SaveProject` once per row from the Fabric query
  editor so the Phase and Assignment tables get filled in too.

Compare the row counts in `pricing.Project` with Supabase before turning Supabase off.

### 7. Test checklist
- [ ] Signing in shows the Microsoft popup, and only group members can get in.
- [ ] **Save to Fabric** creates a row in `pricing.Project`, and the Phase and Assignment rows match.
- [ ] Saving the same project again updates the same row instead of adding a new one.
- [ ] `ProjectJson` contains no cost data: `SELECT * FROM pricing.Project WHERE ProjectJson LIKE '%cost%'` returns 0 rows.
- [ ] **Open from Fabric** reloads the project exactly as it was saved.
- [ ] A user outside the group gets an error, not data.
- [ ] Running `SELECT * FROM pricing.Project` directly as a group member is denied (they only have EXECUTE).

## Troubleshooting
- **401/403 from the endpoint:** the user is missing *Run Queries and Mutations* on the API
  item, or *Read* on the database item, or the app registration is missing `GraphQLApi.Execute.All`.
- **"The EXECUTE permission was denied":** the user isn't in the Entra group that was added to
  `pricing_app_user`, or the group has no `CREATE USER` in the database yet.
- **Unknown field `executeSaveProject`:** the mutation name differs. Check the Schema explorer
  and update `operations` in `fabric-config.js`.
- **Popup closes and nothing happens, or a redirect URI mismatch error:** the redirect URI in
  `fabric-config.js` (or the default `<site>/fabric/redirect.html`) must exactly match one
  registered as a *Single-page application* URI.
- **Errors while the Fabric capacity is paused:** the database and the API need a running capacity.

## Bonus: reporting
A SQL database in Fabric copies its tables into OneLake automatically, so `pricing.Project`,
`pricing.Phase` and `pricing.Assignment` show up in the database's SQL analytics endpoint.
They're ready for a Power BI semantic model with no extra pipeline.
