/*
 * Fabric data layer for the Thrivence Pricing Tool.
 *
 * Signs the user in with Entra ID (MSAL.js) and calls the Fabric API for
 * GraphQL, which runs the pricing.* stored procedures in the SQL database in
 * Fabric as that user (single sign-on).
 *
 * Load order in the page:
 *   <script src="vendor/msal-browser-4.30.0.min.js"></script>
 *   <script src="fabric/fabric-config.js"></script>
 *   <script src="fabric/fabric-data.js"></script>
 *   <script src="app.js"></script>
 *
 * Exposes window.FabricData:
 *   signIn(), signOut(), getAccount()
 *   saveProject(project, { projectId, totals }) -> { ProjectId, Name, Client, UpdatedAt, UpdatedBy }
 *   listProjects()                             -> [{ ProjectId, Name, Client, TotalHours, TotalRevenue, UpdatedAt, UpdatedBy, ... }]
 *   getProject(projectId)                      -> { ProjectId, project, UpdatedAt, UpdatedBy } | null
 *   deleteProject(projectId)                   -> number of rows deleted
 */
(() => {
  'use strict';

  const cfg = window.FABRIC_CONFIG;
  if (!cfg || !window.msal) {
    console.warn('Fabric data layer not loaded: FABRIC_CONFIG or MSAL is missing.');
    return;
  }

  // The one scope Fabric API for GraphQL accepts for signed-in users.
  const SCOPES = ['https://analysis.windows.net/powerbi/api/GraphQLApi.Execute.All'];
  const ops = Object.assign({
    save: 'executeSaveProject',
    list: 'executeListProjects',
    get: 'executeGetProject',
    remove: 'executeDeleteProject'
  }, cfg.operations || {});

  const redirectUri = cfg.redirectUri ||
    new URL('fabric/redirect.html', document.baseURI).href;

  let client = null;
  let initPromise = null;

  function init() {
    if (!initPromise) {
      initPromise = (async () => {
        client = new msal.PublicClientApplication({
          auth: {
            clientId: cfg.clientId,
            authority: `https://login.microsoftonline.com/${cfg.tenantId}`,
            redirectUri
          },
          // Session storage: sign-in ends when the browser tab closes.
          cache: { cacheLocation: 'sessionStorage' }
        });
        await client.initialize();
        const result = await client.handleRedirectPromise();
        const account = result?.account || client.getAllAccounts()[0];
        if (account) client.setActiveAccount(account);
      })();
    }
    return initPromise;
  }

  async function signIn() {
    await init();
    const result = await client.loginPopup({ scopes: SCOPES });
    client.setActiveAccount(result.account);
    return result.account;
  }

  async function signOut() {
    await init();
    const account = client.getActiveAccount();
    if (account) await client.logoutPopup({ account, mainWindowRedirectUri: window.location.href });
  }

  async function getAccount() {
    await init();
    return client.getActiveAccount();
  }

  async function getToken() {
    await init();
    let account = client.getActiveAccount();
    if (!account) account = await signIn();
    try {
      return (await client.acquireTokenSilent({ scopes: SCOPES, account })).accessToken;
    } catch (err) {
      if (err instanceof msal.InteractionRequiredAuthError) {
        return (await client.acquireTokenPopup({ scopes: SCOPES, account })).accessToken;
      }
      throw err;
    }
  }

  async function graphql(query, variables) {
    const token = await getToken();
    const res = await fetch(cfg.graphqlEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query, variables })
    });
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON error body */ }
    if (body?.errors?.length) throw new Error(body.errors.map(e => e.message).join('; '));
    if (!res.ok) throw new Error(`Fabric request failed (HTTP ${res.status}).`);
    return body.data;
  }

  // Stored-procedure mutations may return a single row or a list of rows.
  const rows = x => (x == null ? [] : Array.isArray(x) ? x : [x]);

  // Build the document to store from an explicit allow-list of fields, so that
  // nothing else (in particular cost rates) can ever reach the database.
  function toStoredDocument(project, totals) {
    return {
      version: 3,
      name: String(project.name || ''),
      client: String(project.client || ''),
      targetMargin: Number(project.targetMargin ?? 0),
      resourceIds: (project.resourceIds || []).map(String),
      phases: (project.phases || []).map(ph => ({
        id: String(ph.id),
        name: String(ph.name || ''),
        startDate: ph.startDate || '',
        endDate: ph.endDate || '',
        assignments: (ph.assignments || []).map(a => ({
          id: String(a.id),
          resourceId: String(a.resourceId),
          hoursPerWeek: Number(a.hoursPerWeek || 0),
          billingRate: Number(a.billingRate || 0)
        }))
      })),
      totals: {
        hours: Number(totals?.hours || 0),
        revenue: Number(totals?.revenue || 0)
      }
    };
  }

  async function saveProject(project, { projectId = '', totals } = {}) {
    const doc = toStoredDocument(project, totals);
    const data = await graphql(
      `mutation Save($id: String!, $json: String!) {
         ${ops.save}(ProjectId: $id, ProjectJson: $json) { ProjectId Name Client UpdatedAt UpdatedBy }
       }`,
      { id: projectId || '', json: JSON.stringify(doc) }
    );
    return rows(data[ops.save])[0] || null;
  }

  async function listProjects() {
    const data = await graphql(
      `mutation List {
         ${ops.list} { ProjectId Name Client TotalHours TotalRevenue CreatedAt CreatedBy UpdatedAt UpdatedBy }
       }`
    );
    return rows(data[ops.list]);
  }

  async function getProject(projectId) {
    const data = await graphql(
      `mutation Get($id: String!) {
         ${ops.get}(ProjectId: $id) { ProjectId ProjectJson UpdatedAt UpdatedBy }
       }`,
      { id: projectId }
    );
    const row = rows(data[ops.get])[0];
    if (!row) return null;
    return { ProjectId: row.ProjectId, project: JSON.parse(row.ProjectJson), UpdatedAt: row.UpdatedAt, UpdatedBy: row.UpdatedBy };
  }

  async function deleteProject(projectId) {
    const data = await graphql(
      `mutation Delete($id: String!) {
         ${ops.remove}(ProjectId: $id) { DeletedCount }
       }`,
      { id: projectId }
    );
    return Number(rows(data[ops.remove])[0]?.DeletedCount || 0);
  }

  window.FabricData = { init, signIn, signOut, getAccount, saveProject, listProjects, getProject, deleteProject };
  init().catch(err => console.error('Fabric sign-in initialization failed:', err));
})();
