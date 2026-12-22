import type { ConnectApp } from './registry';

/**
 * Staging's own registry. Same rules and the same review as `registry.ts`;
 * `registry.test.ts` checks both.
 */
export const STAGING_CONNECT_APPS: readonly ConnectApp[] = [
  { appId: 'coasys-app', name: 'Coasys (staging)', origins: ['https://staging.coasys.app'], firstParty: true },
];
