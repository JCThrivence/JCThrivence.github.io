// Pricing tool settings. None of these are secrets: access is controlled by
// Entra ID sign-in and by permissions in Fabric, not by anything in this file.
window.APP_CONFIG = {
  // Entra ID > App registrations > (pricing tool app) > Overview
  FABRIC_TENANT_ID: '00000000-0000-0000-0000-000000000000',
  FABRIC_CLIENT_ID: '00000000-0000-0000-0000-000000000000',

  // Fabric > (pricing API for GraphQL item) > Copy endpoint
  FABRIC_GRAPHQL_ENDPOINT: 'https://<workspace-id>.z<nn>.graphql.fabric.microsoft.com/v1/workspaces/<workspace-id>/graphqlapis/<api-id>/graphql'

  // Optional. Defaults to https://<this site>/auth-redirect.html
  // FABRIC_REDIRECT_URI: ''
};
