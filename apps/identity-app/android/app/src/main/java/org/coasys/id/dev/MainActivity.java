package org.coasys.id.dev;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeKeyWrapPlugin.class);
        super.onCreate(savedInstanceState);
        // Capacitor may have added androidBridge as a JavaScript interface for every frame.
        // Removal takes effect on the next document. The message listener is a different API and stays.
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().removeJavascriptInterface("androidBridge");
        }
        if (getBridge() != null) getBridge().setWebViewClient(new DirectoryIndexClient(getBridge()));
        EdgeToEdge.enable(this);
    }
}
