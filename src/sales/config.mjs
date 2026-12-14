export const SALES_API_ORIGIN = 'https://api-official-cd.akb48.co.jp';
export const SALES_API_ORIGIN_HEADER = 'https://official-cd.akb48.co.jp';

// Add future singles here; the proxy and UI consume this catalogue rather than
// assuming that every supported event uses the 69th-single path.
export const SALES_EVENTS = Object.freeze({
  'akb48-69th': Object.freeze({
    name: 'AKB48 69th Single',
    apiPath: '/api/events/akb48-69th',
    resources: Object.freeze({
      members: Object.freeze({ path: 'members', query: '' }),
      places: Object.freeze({ path: 'places', query: '?with=sections' }),
      membersecs: Object.freeze({ path: 'membersecs', query: '' }),
      entmasters: Object.freeze({ path: 'entmasters', query: '?state=open' }),
    }),
  }),
});

export const SALES_RESOURCE_NAMES = Object.freeze(['members', 'places', 'membersecs', 'entmasters']);
