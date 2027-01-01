package mx.controltv;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.Bundle;
import android.speech.RecognizerIntent;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.util.ArrayList;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int VOZ = 1;
    private WebView web;
    private final Map<Integer, Ws> sockets = new ConcurrentHashMap<>();
    private final ExecutorService pool = Executors.newFixedThreadPool(4);

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(0xFF0E1116);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setTextZoom(100);
        web.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return true; // La app nunca sale de su propia pantalla.
            }
        });
        web.addJavascriptInterface(new Puente(), "Android");
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
    }

    /** Manda un evento a la pantalla: onNative(tipo, id, dato). */
    private void emit(String type, int id, String data) {
        String js = "window.onNative&&onNative(" + JSONObject.quote(type) + "," + id + "," + JSONObject.quote(data) + ")";
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    private final class Puente {
        @JavascriptInterface
        public void open(int id, String url, String pin) {
            Ws ws = new Ws(url, pin, new Ws.Listener() {
                @Override public void onOpen(String fp) { emit("open", id, fp); }
                @Override public void onText(String t) { emit("text", id, t); }
                @Override public void onClose(String r) {
                    sockets.remove(id);
                    emit("close", id, r);
                }
            });
            sockets.put(id, ws);
            ws.start();
        }

        @JavascriptInterface
        public void send(int id, String text) {
            Ws ws = sockets.get(id);
            if (ws != null) ws.send(text);
        }

        @JavascriptInterface
        public void close(int id) {
            Ws ws = sockets.get(id);
            if (ws != null) ws.close();
        }

        @JavascriptInterface
        public void discover() {
            pool.execute(() -> {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                WifiManager.MulticastLock lock = wm.createMulticastLock("control-tv");
                lock.acquire();
                JSONArray list = new JSONArray();
                try {
                    for (Map.Entry<String, String> e : Red.buscar().entrySet()) {
                        list.put(new JSONObject().put("ip", e.getKey()).put("uuid", e.getValue()));
                    }
                } catch (JSONException e) {
                    // Solo textos: no ocurre.
                } finally {
                    lock.release();
                }
                emit("found", 0, list.toString());
            });
        }

        @JavascriptInterface
        public void wake(String macs, String ip) {
            pool.execute(() -> emit("wake", 0, String.valueOf(Red.encender(macs, ip))));
        }

        @JavascriptInterface
        public void icon(int id, String url, String ip) {
            pool.execute(() -> emit("icon", id, Red.icono(url, ip)));
        }

        @JavascriptInterface
        public void listen() {
            runOnUiThread(() -> {
                Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "es-MX")
                        .putExtra(RecognizerIntent.EXTRA_PROMPT, "¿Qué hago en la TV?");
                try {
                    startActivityForResult(i, VOZ);
                } catch (ActivityNotFoundException e) {
                    emit("novoice", 0, "");
                }
            });
        }

        @JavascriptInterface
        public void tick() {
            runOnUiThread(() -> web.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY));
        }

        @JavascriptInterface
        public void exit() {
            runOnUiThread(MainActivity.this::finish);
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != VOZ || res != RESULT_OK || data == null) return;
        ArrayList<String> r = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
        if (r != null && !r.isEmpty()) emit("voice", 0, r.get(0));
    }

    /** Las teclas de volumen del teléfono controlan la TV. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        if (k == KeyEvent.KEYCODE_VOLUME_UP || k == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (e.getAction() == KeyEvent.ACTION_DOWN) {
                emit("volume", k == KeyEvent.KEYCODE_VOLUME_UP ? 1 : -1, "");
            }
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        emit("back", 0, "");
    }

    @Override
    protected void onStart() {
        super.onStart();
        emit("resume", 0, "");
    }

    @Override
    protected void onStop() {
        emit("pause", 0, "");
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        for (Ws ws : sockets.values()) ws.close();
        pool.shutdownNow();
        WebView w = web;
        web = null;
        w.destroy();
        super.onDestroy();
    }
}
