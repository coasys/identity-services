package org.coasys.id.dev;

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
 * window.location.href still carries the fragment (approvePage.ts reads that).
 */
public class DirectoryIndexClient extends BridgeWebViewClient {

    public DirectoryIndexClient(Bridge bridge) {
        super(bridge);
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        String path = url.getPath();
        if (path != null && isAppPage(url, path)) {
            String file = path.endsWith("/") ? path + "index.html" : path + "/index.html";
            return super.shouldInterceptRequest(view, new Rewritten(request, url.buildUpon().path(file).build()));
        }
        return super.shouldInterceptRequest(view, request);
    }

    /** The app origin only. A path with a dot is already a file. `/` is the root index.html. */
    static boolean isAppPage(Uri url, String path) {
        if (!"https".equals(url.getScheme()) || !"localhost".equals(url.getHost())) return false;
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
