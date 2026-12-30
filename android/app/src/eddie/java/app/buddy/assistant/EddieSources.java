package app.buddy.assistant;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.regex.Pattern;

/**
 * The web pages under "Quellen", as real pages inside the app: each in its own WebView, laid over the area the app's
 * page leaves for it. They are ordinary web pages with no way into the app (no bridge, no files); what they share with
 * it is the phone's cookie jar and its downloads folder, like a browser's tab.
 */
final class EddieSources {
    /** Where the state of the shown page goes. */
    interface Out {
        void state(JSONObject state);
    }

    static final int FILE_REQUEST = 4711;
    private static final int KEEP = 6; // pages kept as they are; the one unused longest goes first
    private static final Pattern KEY = Pattern.compile("[\\w-]{1,80}");

    private static final class Page {
        String key, home, error = "";
        boolean loading;
        WebView view;
    }

    private final Activity activity;
    private final FrameLayout area;
    private final Out out;
    private final LinkedHashMap<String, Page> pages = new LinkedHashMap<>(8, 0.75f, true);
    private String shown = "";
    private boolean wanted; // the app's page leaves room for the shown one right now
    private boolean front = true; // and the app's page itself is in front (not the chat)
    private ValueCallback<Uri[]> chooser;

    EddieSources(Activity activity, FrameLayout area, Out out) {
        this.activity = activity;
        this.area = area;
        this.out = out;
    }

    /** Make the page for a source, or take the one there is, as it was left. */
    boolean open(String key, String url) {
        if (!KEY.matcher(key).matches() || !web(url)) return false;
        Page page = pages.get(key);
        if (page == null) {
            page = new Page();
            page.key = key;
            page.view = create(page);
            area.addView(page.view, new FrameLayout.LayoutParams(0, 0));
            pages.put(key, page);
            trim(key);
        }
        boolean changed = page.home != null && !page.home.equals(url);
        page.home = url;
        String now = page.view.getUrl();
        if (changed || now == null || !site(now).equals(site(url))) page.view.loadUrl(url);
        return true;
    }

    /** Where the page belongs, in the app page's pixels (the same as dp). */
    void bounds(String key, double x, double y, double width, double height, boolean visible) {
        Page page = pages.get(key);
        if (page == null) return;
        boolean fresh = !shown.equals(key);
        shown = key;
        wanted = visible;
        float density = activity.getResources().getDisplayMetrics().density;
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(Math.max(0, (int) Math.round(width * density)), Math.max(0, (int) Math.round(height * density)));
        at.leftMargin = Math.max(0, (int) Math.round(x * density));
        at.topMargin = Math.max(0, (int) Math.round(y * density));
        page.view.setLayoutParams(at);
        paint();
        if (fresh) tell(page);
    }

    void leave(String key) {
        if (!shown.equals(key)) return;
        shown = "";
        paint();
        CookieManager.getInstance().flush();
    }

    /** The chat is in front of the app's page, or not any more. */
    void front(boolean on) {
        front = on;
        paint();
    }

    void reload(String key) {
        Page page = pages.get(key);
        if (page == null) return;
        page.error = "";
        if (page.view.getUrl() == null) page.view.loadUrl(page.home);
        else page.view.reload();
        tell(page);
    }

    void home(String key) {
        Page page = pages.get(key);
        if (page != null) page.view.loadUrl(page.home);
    }

    void close(String key) {
        Page page = pages.remove(key);
        if (page != null) drop(page);
        if (shown.equals(key)) shown = "";
    }

    /** "Back" inside the page, if it has anywhere to go. */
    boolean back() {
        Page page = pages.get(shown);
        if (page == null || !front || page.view.getVisibility() != View.VISIBLE || !page.view.canGoBack()) return false;
        page.view.goBack();
        return true;
    }

    void files(int result, Intent data) {
        if (chooser != null) chooser.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        chooser = null;
    }

    void destroy() {
        for (Page page : pages.values()) drop(page);
        pages.clear();
        shown = "";
        CookieManager.getInstance().flush();
    }

    private void drop(Page page) {
        area.removeView(page.view);
        page.view.destroy();
    }

    private void trim(String keep) {
        Iterator<Page> oldest = pages.values().iterator();
        while (pages.size() > KEEP && oldest.hasNext()) {
            Page page = oldest.next();
            if (page.key.equals(keep) || page.key.equals(shown)) continue;
            oldest.remove();
            drop(page);
        }
    }

    private void paint() {
        for (Page page : pages.values()) {
            boolean on = front && wanted && page.key.equals(shown) && page.error.isEmpty();
            page.view.setVisibility(on ? View.VISIBLE : View.GONE);
        }
    }

    private static boolean web(String url) {
        return url != null && (url.startsWith("https://") || url.startsWith("http://"));
    }

    /** "mail.school.de" and "school.de" are one site; addresses made of numbers stay as they are. */
    private static String site(String url) {
        String host = String.valueOf(Uri.parse(url).getHost());
        if (host.matches("[0-9.]+") || !host.contains(".")) return host;
        String[] parts = host.split("\\.");
        return parts[parts.length - 2] + "." + parts[parts.length - 1];
    }

    private void tell(Page page) {
        if (!page.key.equals(shown)) return;
        try {
            out.state(new JSONObject().put("key", page.key).put("url", page.view.getUrl() == null ? "" : page.view.getUrl())
                    .put("title", page.view.getTitle() == null ? "" : page.view.getTitle()).put("error", page.error)
                    .put("loading", page.loading).put("canBack", page.view.canGoBack()).put("shared", false));
        } catch (JSONException ignored) {
        }
    }

    private WebView create(Page page) {
        WebView view = new WebView(activity);
        view.setVisibility(View.GONE);
        // the page does not reach the screen's edges: without this it keeps room for status and gesture bars all the same
        view.setOnApplyWindowInsetsListener((v, insets) -> WindowInsets.CONSUMED);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // Dayloop keeps itself signed in there
        settings.setAllowFileAccess(false);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true); // sign-ins over a school's portal
        view.setDownloadListener((url, userAgent, disposition, mime, length) -> download(url, userAgent, disposition, mime));
        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onReceivedTitle(WebView v, String title) {
                tell(page);
            }

            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = callback;
                try {
                    activity.startActivityForResult(params.createIntent(), FILE_REQUEST);
                } catch (RuntimeException e) {
                    chooser = null;
                    return false;
                }
                return true;
            }
        });
        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (web(url)) return false;
                String scheme = String.valueOf(request.getUrl().getScheme());
                if (request.hasGesture() && (scheme.equals("mailto") || scheme.equals("tel") || scheme.equals("geo"))) {
                    try {
                        activity.startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                    } catch (RuntimeException ignored) { // nothing for it on this phone
                    }
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                page.loading = true;
                page.error = "";
                paint();
                tell(page);
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                page.loading = false;
                tell(page);
            }

            @Override
            public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
                tell(page);
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) return;
                page.loading = false;
                page.error = String.valueOf(error.getDescription());
                paint();
                tell(page);
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                close(page.key); // the app goes on; opening the source again makes a new page
                return true;
            }
        });
        return view;
    }

    private void download(String url, String userAgent, String disposition, String mime) {
        String note = "Diese Datei kann die App nicht speichern.";
        if (web(url)) {
            try {
                String name = URLUtil.guessFileName(url, disposition, mime);
                DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null) request.addRequestHeader("Cookie", cookies);
                request.addRequestHeader("User-Agent", userAgent);
                request.setMimeType(mime);
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                activity.getSystemService(DownloadManager.class).enqueue(request);
                note = name + " wird geladen.";
            } catch (RuntimeException ignored) { // said below
            }
        }
        Toast.makeText(activity, note, Toast.LENGTH_LONG).show();
    }
}
