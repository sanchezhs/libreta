package com.sanchezhs.libreta;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.sanchezhs.libreta.pose.PosePlugin;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PosePlugin.class);   // local plugin: pose detection (pose/)
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
