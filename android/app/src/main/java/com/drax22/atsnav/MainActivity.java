package com.drax22.atsnav;

import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.TextView;

public class MainActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        TextView text = new TextView(this);
        text.setText("ATS Nav\nIt installed.");
        text.setTextSize(28);
        text.setGravity(Gravity.CENTER);
        setContentView(text);
    }
}
