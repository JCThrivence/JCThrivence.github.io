/*
 * Data layer for the Thrivence Pricing Tool: SQL database in Microsoft Fabric,
 * reached through Fabric API for GraphQL.
 *
 * Every database operation is a stored procedure in the pricing schema (see
 * sql/fabric/02_procedures.sql). Fabric exposes each one as a GraphQL mutation
 * named execute<ProcedureName>; all arguments are strings and every procedure
 * returns one JSON document in a column called Result.
 *
 * Sign-in: Azure Static Web Apps already signs the user in to the site. This
 * file gets a second token, for Fabric, from the same Entra ID session via
 * MSAL. Usually that's silent; when the browser blocks the silent route, the
 * app shows a "Continue with Microsoft" button (popups need a click).
 *
 * Load order: vendor/msal-browser-4.30.0.min.js, config.js, db.js, app.js.
 *
 * window.PricingDb:
 *   signInSilently(email)    -> true if connected without user interaction
 *   signInInteractive(email) -> opens the Microsoft sign-in popup (call from a click)
 *   call(procedure, args)    -> parsed Result JSON; throws Error with the database's message
 *   signOut()                -> forgets the Fabric token in this tab
 */
(() => {
  'use strict';

  const cfg = window.APP_CONFIG || {};
  // The one scope Fabric API for GraphQL accepts for signed-in users.
  const SCOPES = ['https://analysis.windows.net/powerbi/api/GraphQLApi.Execute.All'];

  let client = null;
  let initPromise = null;

  function init() {
    if (!initPromise) {
      initPromise = (async () => {
        if (!window.msal) throw new Error('Microsoft sign-in library failed to load.');
        const unset = v => !v || /^[0-]+$/.test(v) || v.includes('<');
        if (unset(cfg.FABRIC_CLIENT_ID) || unset(cfg.FABRIC_TENANT_ID) || unset(cfg.FABRIC_GRAPHQL_ENDPOINT)) {
          throw new Error(`config.js is missing FABRIC_TENANT_ID, FABRIC_CLIENT_ID or the ${cfg.ENVIRONMENT || ''} FABRIC_GRAPHQL_ENDPOINT.`);
        }
        client = new msal.PublicClientApplication({
          auth: {
            clientId: cfg.FABRIC_CLIENT_ID,
            authority: `https://login.microsoftonline.com/${cfg.FABRIC_TENANT_ID}`,
            redirectUri: cfg.FABRIC_REDIRECT_URI || new URL('/auth-redirect.html', window.location.origin).href
          },
          // Session storage: the Fabric token is forgotten when the tab closes.
          cache: { cacheLocation: 'sessionStorage' }
        });
        await client.initialize();
        await client.handleRedirectPromise();
      })();
    }
    return initPromise;
  }

  function accountFor(email) {
    const all = client.getAllAccounts();
    const wanted = String(email || '').toLowerCase();
    return all.find(a => String(a.username || '').toLowerCase() === wanted) || (wanted ? null : all[0]) || null;
  }

  async function signInSilently(email) {
    await init();
    const cached = accountFor(email);
    if (cached) {
      try {
        await client.acquireTokenSilent({ scopes: SCOPES, account: cached });
        client.setActiveAccount(cached);
        return true;
      } catch { /* fall through to SSO */ }
    }
    try {
      // Reuses the Entra ID session the user already has from signing in to the site.
      const result = await client.ssoSilent({ scopes: SCOPES, loginHint: email || undefined });
      client.setActiveAccount(result.account);
      return true;
    } catch (err) {
      // Typically third-party cookies are blocked or consent is needed: the caller asks for a click.
      console.warn('Silent sign-in to Fabric was not possible:', err);
      return false;
    }
  }

  async function signInInteractive(email) {
    await init();
    const result = await client.loginPopup({ scopes: SCOPES, loginHint: email || undefined });
    client.setActiveAccount(result.account);
    return result.account;
  }

  async function signOut() {
    if (!initPromise) return;
    await init();
    await client.clearCache();
  }

  async function getToken() {
    await init();
    const account = client.getActiveAccount();
    if (!account) throw new Error('Not connected to the pricing database. Reload the page to sign in again.');
    try {
      return (await client.acquireTokenSilent({ scopes: SCOPES, account })).accessToken;
    } catch (err) {
      if (err instanceof msal.InteractionRequiredAuthError) {
        return (await client.acquireTokenPopup({ scopes: SCOPES, account })).accessToken;
      }
      throw err;
    }
  }

  function toArgument(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }

  // call('GetScenario', { ScenarioId: 'abc' })  ->  mutation { executeGetScenario(ScenarioId: $ScenarioId) { Result } }
  async function call(procedure, args = {}) {
    if (!/^[A-Za-z]\w*$/.test(procedure)) throw new Error(`Invalid procedure name: ${procedure}`);
    const names = Object.keys(args);
    names.forEach(n => { if (!/^[A-Za-z]\w*$/.test(n)) throw new Error(`Invalid argument name: ${n}`); });
    const field = `execute${procedure}`;
    const query = names.length
      ? `mutation ${procedure}(${names.map(n => `$${n}: String!`).join(', ')}) { ${field}(${names.map(n => `${n}: $${n}`).join(', ')}) { Result } }`
      : `mutation ${procedure} { ${field} { Result } }`;
    const variables = Object.fromEntries(names.map(n => [n, toArgument(args[n])]));

    const token = await getToken();
    const res = await fetch(cfg.FABRIC_GRAPHQL_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query, variables })
    });
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON error body */ }
    if (body?.errors?.length) throw new Error(body.errors.map(e => e.message).join('; '));
    if (!res.ok) throw new Error(`Database request failed (HTTP ${res.status}).`);

    const data = body?.data?.[field];
    const row = Array.isArray(data) ? data[0] : data;   // procedures may come back as a list or a single row
    if (!row || row.Result === null || row.Result === undefined) return null;
    return typeof row.Result === 'string' ? JSON.parse(row.Result) : row.Result;
  }

  window.PricingDb = { signInSilently, signInInteractive, call, signOut };
})();
