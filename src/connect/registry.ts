/**
 * The Connect app registry, production (identity slice 4.A): which origins may ask a
 * person to connect, and which apps are first party.
 *
 * Changed only by a reviewed commit: CODEOWNERS requires a code-owner review
 * for `registry*.ts`, and `registry.test.ts` fails CI on a malformed list.
 * Nothing writes to the registry at run time, so the Worker serves this file
 * directly and there is no D1 table.
 *
 * Not listed on purpose: the phone shell. Capacitor serves it from
 * `https://localhost` (`androidScheme: 'https'`), an origin that every Capacitor
 * app shares, so it can never be first party by origin.
 */
export interface ConnectApp {
  /** Stable id the app sends as `app` in its ConnectRequest. */
  appId: string;
  /** The name the frame shows on the origin line. */
  name: string;
  /** Exact origins: `https://host[:port]`, no wildcard, no path, no trailing slash. */
  origins: string[];
  /** True only for Coasys's own apps. */
  firstParty: boolean;
}

export const CONNECT_APPS: readonly ConnectApp[] = [
  { appId: 'coasys-app', name: 'Coasys', origins: ['https://coasys.app'], firstParty: true },
];
