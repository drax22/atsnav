package com.drax22.atsnav;

import android.app.Activity;
import android.content.Intent;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Bundle;
import android.os.Vibrator;
import android.provider.Settings;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;

import org.json.JSONObject;

public class MainActivity extends Activity {
    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.addJavascriptInterface(new Bridge(), "Android");   // only the bundled page is ever loaded
        web.loadUrl("file:///android_asset/index.html");
        setContentView(web);
    }

    @Override
    public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("onBack()", null);
    }

    @Override
    protected void onActivityResult(int request, int code, Intent data) {
        IntentResult result = IntentIntegrator.parseActivityResult(request, code, data);
        if (result != null && result.getContents() != null)
            web.evaluateJavascript("onScan(" + JSONObject.quote(result.getContents()) + ")", null);
    }

    private class Bridge {
        @JavascriptInterface
        public void scan() {
            runOnUiThread(() -> new IntentIntegrator(MainActivity.this)
                    .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
                    .setPrompt("").setBeepEnabled(false).setOrientationLocked(true).initiateScan());
        }

        @JavascriptInterface
        public void exit() {
            runOnUiThread(MainActivity.this::finishAndRemoveTask);
        }

        @JavascriptInterface
        public void alert(String mode) {
            if (mode.equals("Vibrate")) ((Vibrator) getSystemService(VIBRATOR_SERVICE)).vibrate(300);
            if (mode.equals("Sound")) {
                ToneGenerator tone = new ToneGenerator(AudioManager.STREAM_MUSIC, 80);
                tone.startTone(ToneGenerator.TONE_PROP_BEEP2);
                web.postDelayed(tone::release, 600);
            }
        }

        @JavascriptInterface
        public void brightness(int percent) {
            runOnUiThread(() -> {
                WindowManager.LayoutParams p = getWindow().getAttributes();
                p.screenBrightness = Math.max(10, Math.min(100, percent)) / 100f;
                getWindow().setAttributes(p);
            });
        }

        @JavascriptInterface
        public void open(String panel) {
            String action = panel.equals("data") ? Settings.ACTION_DATA_ROAMING_SETTINGS
                    : panel.equals("bluetooth") ? Settings.ACTION_BLUETOOTH_SETTINGS : Settings.ACTION_WIFI_SETTINGS;
            startActivity(new Intent(action));
        }
    }
}
