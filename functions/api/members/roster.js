import { proxyMemberRosterRequest } from '../../../src/sales/member-roster-publication.mjs';

// Read only the shared static publication through the Pages ASSETS binding.
export function onRequest(context) { return proxyMemberRosterRequest(context); }
