package org.coasys.id.dev;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeKeyWrapPlugin.class);
        super.onCreate(savedInstanceState);
        if (getBridge() != null) getBridge().setWebViewClient(new DirectoryIndexClient(getBridge()));
        EdgeToEdge.enable(this);
    }
}
