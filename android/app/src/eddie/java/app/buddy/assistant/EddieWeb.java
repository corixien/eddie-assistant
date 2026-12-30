package app.buddy.assistant;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.view.View;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Everything the PC app can do, on the phone: its views, built into the app, in a WebView that lives inside the app's
 * own screen, under its bar. The page only ever loads from the app's own files; what it asks for goes over the app's
 * connection to the server.
 */
final class EddieWeb implements EddieLink.Listener {
    /** What the screen around the page does for it. */
    interface Host {
        /** The page shows this view now (today, brain, remote, more, …). */
        void viewShown(String view);

        /** The chat with Eddie, with these words already in its field (null: as it was). */
        void openChat(String words);

        /** Where the pages under "Quellen" lie, over the app's page. */
        android.widget.FrameLayout pageArea();

        /** Claude Code on this phone, under the chat tab. */
        void openCode();

        /** The page fills the whole screen, without the app's bar and the system's bars. */
        void fullscreen(boolean on, boolean landscape);
    }

    private static final String HOST = "eddie.invalid";
    private final Map<String, JSONObject> approvals = new LinkedHashMap<>();
    private WebView web;

    private final Activity activity;
    private final Host host;
    private String view;
    private EddieSources sources;
    private boolean detail; // a source is open: "back" closes it first

    EddieWeb(Activity activity, Host host, String start) {
        this.activity = activity;
        this.host = host;
        view = start;
        web = new WebView(activity);
        web.setBackgroundColor(Ui.BG);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // the vault's pinned key
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "EddieNative");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return asset(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (HOST.equals(request.getUrl().getHost())) return false;
                open(request.getUrl().toString());
                return true;
            }
        });
        web.loadUrl("https://" + HOST + "/index.html?start=" + start);
        EddieLink.get().listen(this);
        loadApprovals();
    }

    View view() {
        return web;
    }

    String shown() {
        return view;
    }

    /** "Back" within the open source: first in its page, then to the list. */
    boolean back() {
        if (sources != null && sources.back()) return true;
        if (!detail) return false;
        emit("native.back", null);
        return true;
    }

    /** The chat covers the page, or not any more. */
    void front(boolean on) {
        if (sources != null) sources.front(on);
    }

    /** What a page under "Quellen" asked to upload. */
    void files(int result, Intent data) {
        if (sources != null) sources.files(result, data);
    }

    private EddieSources sources() {
        if (sources == null) sources = new EddieSources(activity, host.pageArea(), state -> emit("web.source.state", state));
        return sources;
    }

    void exitFullscreen() {
        emit("exit-fullscreen", null);
    }

    /** The page's own focus() doesn't raise the keyboard on Android; this does. */
    private void keyboard(boolean show) {
        if (web == null) return;
        InputMethodManager keyboard = activity.getSystemService(InputMethodManager.class);
        if (show) {
            web.requestFocus();
            web.post(() -> keyboard.showSoftInput(web, InputMethodManager.SHOW_IMPLICIT));
        } else {
            keyboard.hideSoftInputFromWindow(web.getWindowToken(), 0);
        }
    }

    /** Switch the page to another of its views. */
    void show(String next) {
        view = next;
        emit("navigate", next);
    }

    void destroy() {
        if (sources != null) sources.destroy();
        sources = null;
        EddieLink.get().unlisten(this);
        if (web != null) web.destroy();
        web = null;
    }

    /** The app's own files; anything else the page might ask the network for gets nothing. */
    private WebResourceResponse asset(Uri uri) {
        String name = uri.getLastPathSegment();
        if (HOST.equals(uri.getHost()) && name != null && name.matches("[a-z]+\\.(html|js|css)")) {
            String type = name.endsWith(".html") ? "text/html" : name.endsWith(".css") ? "text/css" : "text/javascript";
            try {
                return new WebResourceResponse(type, "utf-8", activity.getAssets().open("eddie-web/" + name));
            } catch (IOException ignored) { // answered below
            }
        }
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, new ByteArrayInputStream(new byte[0]));
    }

    private void open(String url) {
        if (!url.startsWith("https://") && !url.startsWith("http://")) return;
        try {
            activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (RuntimeException ignored) { // no browser
        }
    }

    private static String json(Object value) {
        if (value == null || value == JSONObject.NULL) return "null";
        return value instanceof String ? JSONObject.quote((String) value) : value.toString();
    }

    private void run(String script) {
        if (web != null) web.evaluateJavascript(script, null);
    }

    private void reply(int id, boolean ok, Object value) {
        run("window.__eddie.done(" + id + "," + ok + "," + json(value) + ")");
    }

    private void emit(String name, Object data) {
        run("window.__eddie&&window.__eddie.event(" + JSONObject.quote(name) + "," + json(data) + ")");
    }

    /** What the PC app's main process calls its state. */
    private JSONObject state(Object avatar) {
        int link = EddieLink.get().state();
        String connection = link == EddieLink.ONLINE ? "online" : link == EddieLink.REJECTED ? "rejected"
                : link == EddieLink.CONNECTING ? "connecting" : "offline";
        try {
            if (avatar == null) avatar = new JSONObject().put("shape", EddiePrefs.avatarShape(activity))
                    .put("color", String.format("#%06x", 0xFFFFFF & EddiePrefs.avatarColor(activity)))
                    .put("eyes", EddiePrefs.avatarEyes(activity));
            return new JSONObject().put("mode", "remote").put("platform", "phone").put("url", EddiePrefs.url(activity))
                    .put("connection", connection).put("deviceName", Build.MODEL).put("avatar", avatar)
                    .put("hosting", new JSONObject().put("running", false).put("error", JSONObject.NULL))
                    .put("pinned", false).put("autostart", false).put("allowControl", false).put("allowRemote", false).put("backupCopy", false)
                    .put("lastBackup", 0).put("localModel", "").put("localAsk", Prefs.askLevel(activity)).put("dockVisible", false).put("lan", false).put("version", "");
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    private JSONArray approvalList() {
        return new JSONArray(approvals.values());
    }

    private void loadApprovals() {
        EddieLink.get().call("today.get", null, (result, error) -> {
            if (error != null || !(result instanceof JSONObject)) return;
            approvals.clear();
            JSONArray list = ((JSONObject) result).optJSONArray("approvals");
            for (int i = 0; list != null && i < list.length(); i++) add(list.optJSONObject(i));
            emit("approvals", approvalList());
        });
    }

    private void add(JSONObject approval) {
        if (approval == null) return;
        try {
            approvals.put(approval.optString("id"), approval.put("local", false));
        } catch (JSONException ignored) {
        }
    }

    @Override
    public void onState(int state) {
        emit("state", state(null));
        if (state == EddieLink.ONLINE) loadApprovals();
    }

    @Override
    public void onEvent(String name, Object data) {
        if (name.equals("approval.new") && data instanceof JSONObject) {
            add((JSONObject) data);
            emit("approvals", approvalList());
        } else if (name.equals("approval.resolved") && data instanceof JSONObject) {
            approvals.remove(((JSONObject) data).optString("id"));
            emit("approvals", approvalList());
        } else if (name.equals("avatar")) {
            emit("state", state(data));
            return;
        }
        emit(name, data);
    }

    private void app(int id, String action, JSONObject params) {
        switch (action) {
            case "state":
                reply(id, true, state(null));
                return;
            case "approvals":
                reply(id, true, approvalList());
                return;
            case "approval.answer":
                EddieLink.get().call("approvals.answer", params, (result, error) -> reply(id, error == null, error == null ? result : error));
                return;
            case "set": {
                // only Claude Code's asking level is kept here; the rest of these switches is the PC's
                String level = params == null ? "" : params.optString("localAsk");
                if (!level.equals("never") && !level.equals("risky") && !level.equals("always")) {
                    reply(id, false, "Das geht nur am PC.");
                    return;
                }
                Prefs.setAskLevel(activity, level);
                emit("state", state(null));
                break;
            }
            case "openExternal":
                open(params == null ? "" : params.optString("url"));
                break;
            case "signIn": {
                String url = params == null ? "" : params.optString("url");
                EddieSignIn.catchReturn(url);
                open(url);
                break;
            }
            case "native.setup":
                activity.startActivity(new Intent(activity, EddiePairActivity.class));
                break;
            case "web.source.open":
                if (params == null || !sources().open(params.optString("key"), params.optString("url"))) {
                    reply(id, false, "Diese Seite kann ich nicht öffnen.");
                    return;
                }
                break;
            case "web.source.bounds":
                if (params != null) sources().bounds(params.optString("key"), params.optDouble("x", 0), params.optDouble("y", 0),
                        params.optDouble("width", 0), params.optDouble("height", 0), params.optBoolean("visible"));
                break;
            case "web.source.leave":
                if (params != null) sources().leave(params.optString("key"));
                break;
            case "web.source.reload":
                if (params != null) sources().reload(params.optString("key"));
                break;
            case "web.source.home":
                if (params != null) sources().home(params.optString("key"));
                break;
            case "web.source.back":
                sources().back();
                break;
            case "web.source.close":
                if (params != null) sources().close(params.optString("key"));
                break;
            case "native.detail":
                detail = params != null && params.optBoolean("open");
                break;
            case "native.local":
                host.openCode();
                break;
            case "native.view":
                view = params == null ? view : params.optString("view", view);
                host.viewShown(view);
                break;
            case "native.chat":
                host.openChat(params == null || params.isNull("text") ? null : params.optString("text", null));
                break;
            case "native.keyboard":
                keyboard(params != null && params.optBoolean("show"));
                break;
            case "native.fullscreen":
                host.fullscreen(params != null && params.optBoolean("on"), params != null && params.optBoolean("landscape"));
                break;
            default:
                reply(id, false, "Das geht nur am PC.");
                return;
        }
        reply(id, true, null);
    }

    /** Called by the page, off the main thread. */
    private final class Bridge {
        @JavascriptInterface
        public void send(int id, String kind, String method, String json) {
            activity.runOnUiThread(() -> {
                JSONObject params = null;
                try {
                    if (!"null".equals(json)) params = new JSONObject(json);
                } catch (JSONException e) {
                    reply(id, false, "Ungültige Anfrage");
                    return;
                }
                if (kind.equals("app")) app(id, method, params);
                else EddieLink.get().call(method, params, (result, error) -> reply(id, error == null, error == null ? result : error));
            });
        }

        @JavascriptInterface
        public String theme() {
            int bg = Ui.BG;
            return ((bg >> 16 & 0xFF) + (bg >> 8 & 0xFF) + (bg & 0xFF)) / 3 > 128 ? "light" : "dark";
        }
    }
}
