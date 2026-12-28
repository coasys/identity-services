import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Phone shell around the development build of the identity site.
 * Android origin is https://localhost (`androidScheme`). Do not set `hostname` to
 * dev.coasys.id: the local file server would then answer the page's calls to that host.
 * There is no `server.url`: the WebView loads the files in the app package.
 * `allowNavigation` is empty. A link the site opens (https://coasys.org, the specification)
 * leaves the WebView and opens in the system browser.
 */
const config: CapacitorConfig = {
  appId: 'org.coasys.id.dev',
  appName: 'Coasys ID',
  webDir: 'www',
  // NativeKeyWrap.open returns sensitive bytes. Never log bridge responses.
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
    allowNavigation: [],
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
