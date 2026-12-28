import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Phone shell around the development build of the identity site.
 * The app has its own host name, `coasys-id.invalid` (RFC 6761: no resolver answers it, so no other page can
 * load from it). The origin is https://coasys-id.invalid on Android (`androidScheme`) and
 * capacitor://coasys-id.invalid on iOS; the Swift plugin pins the same name. It is final for the dev and the
 * release flavor: a changed origin means an empty IndexedDB. The default, `localhost`, is shared by every
 * Capacitor app and by any local https server. Never set `hostname` to dev.coasys.id: the local file
 * server would then answer the page's calls to that host.
 * There is no `server.url`: the WebView loads the files in the app package.
 * `allowNavigation` is empty. A link the site opens (https://coasys.org, the specification)
 * leaves the WebView and opens in the system browser.
 */
/** The host name of the app's own origin. The iOS plugin (`NativeKeyWrap.swift`) and the Worker's `CORS_ORIGINS` name the same. */
export const APP_HOST = 'coasys-id.invalid';

const config: CapacitorConfig = {
  appId: 'org.coasys.id.dev',
  appName: 'Coasys ID',
  webDir: 'www',
  // NativeKeyWrap.open returns sensitive bytes. Never log bridge responses.
  loggingBehavior: 'none',
  server: {
    hostname: APP_HOST,
    androidScheme: 'https',
    allowNavigation: [],
  },
  android: {
    allowMixedContent: false,
    // The legacy bridge is `addJavascriptInterface`, which every frame can call.
    useLegacyBridge: false,
    minWebViewVersion: 137,
  },
};

export default config;
