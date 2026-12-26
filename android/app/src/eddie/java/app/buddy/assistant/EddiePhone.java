package app.buddy.assistant;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.graphics.Rect;
import android.location.Location;
import android.location.LocationManager;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.util.Base64;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/**
 * What the server may do on this phone ("phone.do"), through Buddy's accessibility service. The server asks the
 * user before anything that changes something. Coordinates are those of the screenshot, {@link #WIDTH} wide.
 */
final class EddiePhone {
    private static final int WIDTH = 720;

    private EddiePhone() {
    }

    static boolean available() {
        return BuddyService.get() != null;
    }

    private static BuddyService service() {
        BuddyService s = BuddyService.get();
        if (s == null) throw new IllegalStateException("Die Bedienungshilfe für Eddie ist aus. Sie lässt sich in der App einschalten.");
        return s;
    }

    private static float scale(Context c) {
        return service().getSystemService(android.view.WindowManager.class).getMaximumWindowMetrics().getBounds().width()
                / (float) WIDTH;
    }

    static JSONObject perform(Context c, JSONObject p) throws Exception {
        String action = p.optString("action");
        switch (action) {
            case "info":
                return text(info(c));
            case "location":
                return text(location(c));
            case "screenshot":
                return screenshot();
            case "read":
                return text(read(c));
            case "tap":
                gesture(c, p, 60);
                return text("ok");
            case "long_press":
                gesture(c, p, 700);
                return text("ok");
            case "swipe":
                swipe(c, p);
                return text("ok");
            case "type":
                type(p.optString("text"));
                return text("ok");
            case "back":
                service().performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK);
                return text("ok");
            case "home":
                service().performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME);
                return text("ok");
            case "open":
                return text(open(p.optString("text")));
            default:
                throw new IllegalArgumentException("Unbekannte Aktion: " + action);
        }
    }

    private static JSONObject text(String s) throws JSONException {
        return new JSONObject().put("text", s);
    }

    private static String info(Context c) {
        BatteryManager battery = c.getSystemService(BatteryManager.class);
        return Build.MANUFACTURER + " " + Build.MODEL + ", Android " + Build.VERSION.RELEASE + ", Akku "
                + battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) + " %"
                + (battery.isCharging() ? " (lädt)" : "");
    }

    private static String location(Context c) throws Exception {
        if (c.checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            throw new IllegalStateException("Der Standort ist für Eddie nicht freigegeben");
        }
        LocationManager manager = c.getSystemService(LocationManager.class);
        String provider = manager.isProviderEnabled(LocationManager.FUSED_PROVIDER) ? LocationManager.FUSED_PROVIDER
                : LocationManager.NETWORK_PROVIDER;
        CompletableFuture<Location> found = new CompletableFuture<>();
        manager.getCurrentLocation(provider, new CancellationSignal(), c.getMainExecutor(), found::complete);
        Location at = null;
        try {
            at = found.get(20, TimeUnit.SECONDS);
        } catch (java.util.concurrent.TimeoutException ignored) {
        }
        if (at == null) at = manager.getLastKnownLocation(provider);
        if (at == null) throw new IllegalStateException("Gerade kein Standort zu bekommen");
        return String.format(java.util.Locale.ROOT, "Breite %.5f, Länge %.5f (auf etwa %d m)", at.getLatitude(),
                at.getLongitude(), Math.round(at.getAccuracy()));
    }

    static JSONObject screenshot() throws Exception {
        Bitmap full = grab();
        int height = Math.round(full.getHeight() * (WIDTH / (float) full.getWidth()));
        Bitmap small = Bitmap.createScaledBitmap(full, WIDTH, height, true);
        ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
        small.compress(Bitmap.CompressFormat.JPEG, 70, jpeg);
        return new JSONObject().put("image", Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP))
                .put("mimeType", "image/jpeg").put("text", "Bildschirm " + WIDTH + "×" + height);
    }

    /** The screen as it is, in full resolution (through the accessibility service). */
    static Bitmap grab() throws Exception {
        CompletableFuture<Bitmap> shot = new CompletableFuture<>();
        service().takeScreenshot(Display.DEFAULT_DISPLAY, Runnable::run, new AccessibilityService.TakeScreenshotCallback() {
            @Override
            public void onSuccess(AccessibilityService.ScreenshotResult result) {
                Bitmap hardware = Bitmap.wrapHardwareBuffer(result.getHardwareBuffer(), result.getColorSpace());
                Bitmap copy = hardware == null ? null : hardware.copy(Bitmap.Config.ARGB_8888, false);
                result.getHardwareBuffer().close();
                shot.complete(copy);
            }

            @Override
            public void onFailure(int errorCode) {
                shot.completeExceptionally(new IllegalStateException("Kein Bildschirmfoto möglich (" + errorCode + ")"));
            }
        });
        Bitmap full = shot.get(10, TimeUnit.SECONDS);
        if (full == null) throw new IllegalStateException("Kein Bildschirmfoto möglich");
        return full;
    }

    private static String read(Context c) {
        AccessibilityNodeInfo root = service().getRootInActiveWindow();
        if (root == null) throw new IllegalStateException("Der Bildschirm ist gerade nicht lesbar (gesperrt?)");
        StringBuilder out = new StringBuilder("App: ").append(root.getPackageName()).append('\n');
        walk(root, out, scale(c), 0);
        return out.toString();
    }

    private static void walk(AccessibilityNodeInfo n, StringBuilder out, float scale, int depth) {
        if (n == null || depth > 40 || out.length() > 12_000 || !n.isVisibleToUser()) return;
        CharSequence label = n.getText() != null ? n.getText() : n.getContentDescription();
        boolean acts = n.isClickable() || n.isEditable() || n.isCheckable();
        if (label != null || acts) {
            Rect r = new Rect();
            n.getBoundsInScreen(r);
            out.append('[').append(Math.round(r.centerX() / scale)).append(',').append(Math.round(r.centerY() / scale)).append("] ");
            if (n.isPassword()) out.append("Passwortfeld");
            else if (label != null) out.append('"').append(label.length() > 200 ? label.subSequence(0, 200) : label).append('"');
            if (n.isEditable()) out.append(" (Eingabefeld)");
            else if (n.isClickable()) out.append(" (antippbar)");
            if (n.isCheckable()) out.append(n.isChecked() ? " (an)" : " (aus)");
            out.append('\n');
        }
        for (int i = 0; i < n.getChildCount(); i++) walk(n.getChild(i), out, scale, depth + 1);
    }

    private static void gesture(Context c, JSONObject p, long ms) throws Exception {
        float scale = scale(c);
        Path path = new Path();
        path.moveTo((float) p.getDouble("x") * scale, (float) p.getDouble("y") * scale);
        dispatch(path, ms);
    }

    private static void swipe(Context c, JSONObject p) throws Exception {
        float scale = scale(c);
        Path path = new Path();
        path.moveTo((float) p.getDouble("x") * scale, (float) p.getDouble("y") * scale);
        path.lineTo((float) p.getDouble("x2") * scale, (float) p.getDouble("y2") * scale);
        dispatch(path, 350);
    }

    private static void dispatch(Path path, long ms) throws Exception {
        CompletableFuture<Boolean> done = new CompletableFuture<>();
        boolean sent = service().dispatchGesture(
                new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(path, 0, ms)).build(),
                new AccessibilityService.GestureResultCallback() {
                    @Override
                    public void onCompleted(GestureDescription d) {
                        done.complete(true);
                    }

                    @Override
                    public void onCancelled(GestureDescription d) {
                        done.complete(false);
                    }
                }, new android.os.Handler(android.os.Looper.getMainLooper()));
        if (!sent || !done.get(8, TimeUnit.SECONDS)) throw new IllegalStateException("Die Geste wurde nicht ausgeführt");
        Thread.sleep(300);
    }

    private static void type(String text) {
        AccessibilityNodeInfo field = service().findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (field == null || !field.isEditable()) throw new IllegalStateException("Erst ein Eingabefeld antippen");
        if (field.isPassword()) throw new IllegalStateException("In Passwortfelder tippt Eddie nicht");
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
        if (!field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) throw new IllegalStateException("Das Feld nimmt nichts an");
    }

    private static String open(String what) {
        BuddyService s = service();
        String target = what.trim();
        if (target.matches("(?i)https?://.+")) {
            s.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(target)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return "Geöffnet: " + target;
        }
        PackageManager pm = s.getPackageManager();
        Intent launch = pm.getLaunchIntentForPackage(target);
        String name = target;
        if (launch == null) {
            List<ResolveInfo> apps = pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0);
            String want = target.toLowerCase(java.util.Locale.ROOT);
            ResolveInfo best = null;
            for (ResolveInfo app : apps) {
                String label = app.loadLabel(pm).toString().toLowerCase(java.util.Locale.ROOT);
                if (label.equals(want)) {
                    best = app;
                    break;
                }
                if (best == null && label.contains(want)) best = app;
            }
            if (best != null) {
                launch = pm.getLaunchIntentForPackage(best.activityInfo.packageName);
                name = best.loadLabel(pm).toString();
            }
        }
        if (launch == null) throw new IllegalStateException("Keine App namens „" + target + "“ gefunden");
        s.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        return "Geöffnet: " + name;
    }
}
