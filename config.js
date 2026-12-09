// Fabric settings for the Thrivence pricing tool. None of these are secrets:
// access is controlled by Entra ID sign-in and by permissions in Fabric and in
// the database (see FABRIC_SETUP.md), not by keeping anything in this file hidden.
//
// Which database is used depends on the address the page is served from:
//   - apps.thrivence.com (exact match)  -> PRODUCTION
//   - anything else (PR previews, localhost, a file opened from disk) -> STAGING
// Staging is the default on purpose, so an unknown host can never write to
// production data.
(function () {
  var PRODUCTION_HOSTS = ['apps.thrivence.com'];

  // Entra ID > App registrations > (pricing tool app) > Overview.
  // One registration serves both environments; every host the tool is served
  // from needs https://<host>/auth-redirect.html registered as a
  // Single-page application redirect URI.
  var TENANT_ID = '00000000-0000-0000-0000-000000000000';
  var CLIENT_ID = '00000000-0000-0000-0000-000000000000';

  // Fabric > (API for GraphQL item) > Copy endpoint
  var PRODUCTION = {
    FABRIC_GRAPHQL_ENDPOINT: 'https://<prod-workspace-id>.z<nn>.graphql.fabric.microsoft.com/v1/workspaces/<prod-workspace-id>/graphqlapis/<prod-api-id>/graphql'
  };
  var STAGING = {
    FABRIC_GRAPHQL_ENDPOINT: 'https://<staging-workspace-id>.z<nn>.graphql.fabric.microsoft.com/v1/workspaces/<staging-workspace-id>/graphqlapis/<staging-api-id>/graphql'
  };

  var isProduction = PRODUCTION_HOSTS.indexOf(window.location.hostname) !== -1;
  window.APP_CONFIG = isProduction ? PRODUCTION : STAGING;
  window.APP_CONFIG.FABRIC_TENANT_ID = TENANT_ID;
  window.APP_CONFIG.FABRIC_CLIENT_ID = CLIENT_ID;
  window.APP_CONFIG.ENVIRONMENT = isProduction ? 'production' : 'staging';
})();
