// Copy this file to fabric/fabric-config.js and fill in your values.
// None of these are secrets: a browser app cannot hold secrets, so access is
// controlled by Entra ID sign-in and by permissions in Fabric.
window.FABRIC_CONFIG = {
  // Entra ID > App registrations > (your app) > Overview
  tenantId: '00000000-0000-0000-0000-000000000000',
  clientId: '00000000-0000-0000-0000-000000000000',

  // Fabric > (your API for GraphQL item) > Copy endpoint
  graphqlEndpoint: 'https://<workspace-id>.z<nn>.graphql.fabric.microsoft.com/v1/workspaces/<workspace-id>/graphqlapis/<api-id>/graphql',

  // Must also be listed as a "Single-page application" redirect URI on the
  // app registration. Leave empty to use <site>/fabric/redirect.html.
  redirectUri: '',

  // Mutation names Fabric generated for the stored procedures. Check them in
  // the API's Schema explorer; change them here if yours differ.
  operations: {
    save: 'executeSaveProject',
    list: 'executeListProjects',
    get: 'executeGetProject',
    remove: 'executeDeleteProject'
  }
};
