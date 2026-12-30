package org.coasys.id.dev;

import android.content.pm.PackageInfo;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Map;

/**
 * Capacitor html5mode answers every path with no file extension with the root index.html.
 * This site is many pages. /d is the file d/index.html. The address stays /d, so
 * window.location.href still carries the fragment (approvePage.ts reads the fragment).
 */
public class DirectoryIndexClient extends BridgeWebViewClient {

    public DirectoryIndexClient(Bridge bridge) {
        super(bridge);
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        String path = url.getPath();
        if (path != null && request.isForMainFrame() && isAppPage(url, path)) {
            String file = pageFile(url, path);
            return super.shouldInterceptRequest(view, new Rewritten(request, url.buildUpon().path(file).build()));
        }
        return super.shouldInterceptRequest(view, request);
    }

    /**
     * Phone routes load {@code webview-gate/index.html} until Ed25519 has been checked.
     * That file has no site script. The shell adds {@code ?coasys_app=1} only when the check passes.
     * A WebView whose version is known to be below 137 never receives the site page.
     * The name matches {@code APP_PASS} in {@code src/webViewGate.ts}.
     */
    static final String APP_PASS = "coasys_app";

    static final String GATE_FILE = "/webview-gate/index.html";

    static final int MIN_WEBVIEW = 137;

    /** Null when the package version cannot be read. True when the major version is at least 137. */
    static Boolean webViewAtLeast137() {
        try {
            PackageInfo info = WebView.getCurrentWebViewPackage();
            if (info == null || info.versionName == null) return null;
            int dot = info.versionName.indexOf('.');
            String major = dot < 0 ? info.versionName : info.versionName.substring(0, dot);
            return Integer.parseInt(major) >= MIN_WEBVIEW;
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    static String pageFile(Uri url, String path) {
        String index = path.endsWith("/") ? path + "index.html" : path + "/index.html";
        if (!isPhoneRoute(path)) return index;
        boolean passed = "1".equals(url.getQueryParameter(APP_PASS));
        Boolean known = webViewAtLeast137();
        if (Boolean.FALSE.equals(known)) return GATE_FILE;
        if (passed) return index;
        return GATE_FILE;
    }

    /** The same six routes as {@code isPhoneRoute} in {@code src/webViewGate.ts}. */
    static boolean isPhoneRoute(String path) {
        String bare = path;
        if (bare.endsWith("/index.html")) bare = bare.substring(0, bare.length() - "/index.html".length());
        if (bare.length() > 1 && bare.endsWith("/")) bare = bare.substring(0, bare.length() - 1);
        return "/create".equals(bare)
            || "/restore".equals(bare)
            || "/d".equals(bare)
            || "/connect".equals(bare)
            || "/me".equals(bare)
            || "/invite".equals(bare);
    }

    /**
     * Capacitor `server.hostname`. Not localhost: that name is every Capacitor app.
     * No resolver answers this name. The WebView's local server does.
     */
    static final String APP_HOST = "coasys-id.invalid";

    /** The app origin only. A path with a dot is already a file. `/` is the root index.html. */
    static boolean isAppPage(Uri url, String path) {
        if (!"https".equals(url.getScheme()) || !APP_HOST.equals(url.getHost())) return false;
        if ("/".equals(path)) return false;
        int slash = path.lastIndexOf('/');
        String last = slash >= 0 ? path.substring(slash + 1) : path;
        return !last.contains(".");
    }

    private static final class Rewritten implements WebResourceRequest {
        private final WebResourceRequest inner;
        private final Uri url;

        Rewritten(WebResourceRequest inner, Uri url) {
            this.inner = inner;
            this.url = url;
        }

        @Override
        public Uri getUrl() {
            return url;
        }

        @Override
        public boolean isForMainFrame() {
            return inner.isForMainFrame();
        }

        @Override
        public boolean isRedirect() {
            return inner.isRedirect();
        }

        @Override
        public boolean hasGesture() {
            return inner.hasGesture();
        }

        @Override
        public String getMethod() {
            return inner.getMethod();
        }

        @Override
        public Map<String, String> getRequestHeaders() {
            return inner.getRequestHeaders();
        }
    }
}
