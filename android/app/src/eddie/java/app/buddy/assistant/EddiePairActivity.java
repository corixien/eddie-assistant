package app.buddy.assistant;

import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** The server: address and pairing code (or an eddie://pair link / QR), and what Eddie may do on this phone. */
public final class EddiePairActivity extends Activity {
    private EditText address, code;
    /** An address a link filled in is never given the key this phone already has: that needs a fresh code. */
    private String fromLink;
    private TextView result;
    private LinearLayout permissions;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Theme.apply(this);
        LinearLayout root = EddieViews.screen(this);
        ScrollView scroll = new ScrollView(this);
        LinearLayout body = Ui.column(this);
        body.setPadding(Ui.dp(this, 20), Ui.dp(this, 20), Ui.dp(this, 20), Ui.dp(this, 32));
        scroll.addView(body);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        EddieFigure figure = new EddieFigure(this);
        body.addView(figure, new LinearLayout.LayoutParams(Ui.dp(this, 72), Ui.dp(this, 72)));
        TextView title = Ui.title(this, "Mit deinem Eddie verbinden", 24);
        body.addView(title, EddieViews.margins(this, Ui.full(), 0, 16, 0, 0));
        body.addView(Ui.text(this, EddiePrefs.paired(this)
                        ? "Zieht dein Server um, ändere nur die Adresse und tippe auf Verbinden. Ein neuer Code ist dafür nicht nötig."
                        : "Am PC in Eddie: Server → Gerät koppeln. Dann den QR-Code mit der Kamera scannen oder Adresse und Code hier eintippen.", 14, Ui.MUTED),
                EddieViews.margins(this, Ui.full(), 0, 6, 0, 16));

        address = field("Serveradresse, z. B. https://name.tailnet.ts.net", InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(EddiePrefs.url(this));
        body.addView(address, Ui.full());
        code = field("Kopplungscode (8 Zeichen)", InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        body.addView(code, EddieViews.margins(this, Ui.full(), 0, 8, 0, 0));
        Button pair = Ui.button(this, "Verbinden", true);
        pair.setOnClickListener(v -> pair());
        body.addView(pair, EddieViews.margins(this, Ui.full(), 0, 12, 0, 0));
        result = Ui.text(this, "", 14, Ui.MUTED);
        body.addView(result, EddieViews.margins(this, Ui.full(), 0, 8, 0, 0));

        permissions = Ui.column(this);
        body.addView(permissions, EddieViews.margins(this, Ui.full(), 0, 16, 0, 0));
        setContentView(root);
        take(getIntent());
    }

    private EditText field(String hint, int type) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setSingleLine(true);
        e.setInputType(InputType.TYPE_CLASS_TEXT | type);
        e.setTextColor(Ui.TEXT);
        e.setHintTextColor(Ui.MUTED);
        e.setTextSize(15);
        e.setBackground(Ui.outlined(this, Ui.CARD, 14, Ui.OUTLINE, 1));
        e.setPadding(Ui.dp(this, 14), Ui.dp(this, 12), Ui.dp(this, 14), Ui.dp(this, 12));
        return e;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        take(intent);
    }

    /** eddie://pair?url=…&code=… from the QR code: the fields are filled in, the user taps Verbinden. */
    private void take(Intent intent) {
        Uri uri = intent.getData();
        if (!EddieChatActivity.isPairLink(uri)) return;
        String url = uri.getQueryParameter("url"), pairing = uri.getQueryParameter("code");
        if (url != null) {
            address.setText(url);
            fromLink = normalize(url);
        }
        if (pairing != null) code.setText(pairing);
        result.setText("Prüfe die Adresse und tippe auf Verbinden.");
    }

    static String normalize(String typed) {
        String url = typed.trim().replaceAll("/+$", "");
        if (url.isEmpty()) return "";
        if (!url.matches("(?i)^https?://.*")) {
            // without a scheme: plain http only inside one's own network (and Tailscale's), else https
            String host = url.split("[/:]")[0];
            boolean local = host.matches("(10|127)\\..*|192\\.168\\..*|172\\.(1[6-9]|2[0-9]|3[01])\\..*|100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\..*|localhost|.*\\.local");
            url = (local ? "http://" : "https://") + url;
        }
        return url;
    }

    /** Same server, new address: the key stays. */
    private void move(String url) {
        address.setText(url);
        result.setText("Verbinde …");
        String key = EddiePrefs.token(this);
        new Thread(() -> {
            String refused = EddieLink.refusal(url, key);
            runOnUiThread(() -> {
                result.setText(refused == null ? "Verbunden." : refused);
                if (refused != null) return;
                EddiePrefs.save(this, url, key);
                EddieLink.get().stop();
                EddieService.start(this);
                permissions();
            });
        }, "eddie-move").start();
    }

    private void pair() {
        String url = normalize(address.getText().toString()), pairing = code.getText().toString().trim();
        if (!url.isEmpty() && pairing.isEmpty() && EddiePrefs.paired(this) && !url.equals(fromLink)) {
            move(url);
            return;
        }
        if (url.isEmpty() || pairing.isEmpty()) {
            result.setText("Adresse und Code fehlen noch.");
            return;
        }
        address.setText(url);
        result.setText("Verbinde …");
        String name = Build.MODEL;
        new Thread(() -> {
            String message;
            String token = null;
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url + "/pair").openConnection();
                c.setConnectTimeout(15_000);
                c.setReadTimeout(15_000);
                c.setRequestMethod("POST");
                c.setRequestProperty("content-type", "application/json");
                c.setDoOutput(true);
                c.setInstanceFollowRedirects(false);
                byte[] body = new JSONObject().put("code", pairing).put("name", name).put("kind", "phone")
                        .toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = c.getOutputStream()) {
                    out.write(body);
                }
                int status = c.getResponseCode();
                InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream();
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                if (in != null) {
                    byte[] buffer = new byte[2048];
                    for (int n = in.read(buffer); n > 0 && bytes.size() < 65536; n = in.read(buffer)) bytes.write(buffer, 0, n);
                    in.close();
                }
                String answer = bytes.toString("UTF-8");
                if (status == 200) {
                    token = new JSONObject(answer).getString("token");
                    message = "Verbunden.";
                } else {
                    String error = answer.startsWith("{") ? new JSONObject(answer).optString("error") : "";
                    message = error.isEmpty() ? "Der Server antwortet mit " + status : error;
                }
            } catch (Exception e) {
                message = "Nicht erreichbar: " + e.getMessage();
            }
            String got = token, shown = message;
            runOnUiThread(() -> {
                result.setText(shown);
                if (got == null) return;
                EddiePrefs.save(this, url, got);
                EddieLink.get().stop();
                EddieService.start(this);
                code.setText("");
                permissions();
            });
        }, "eddie-pair").start();
    }

    @Override
    protected void onResume() {
        super.onResume();
        permissions();
        EddieService.start(this);
        EddieEdge.dismissed = false;
        EddieEdge.refresh(this);
    }

    private void permissions() {
        permissions.removeAllViews();
        section("Damit Eddie dich erreicht", 0);
        boolean notifications = Build.VERSION.SDK_INT < 33
                || checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        step("Benachrichtigungen", notifications, () -> requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 1));
        if (Build.VERSION.SDK_INT >= 34) {
            step("Anrufe auf dem Sperrbildschirm", getSystemService(NotificationManager.class).canUseFullScreenIntent(),
                    () -> open(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT));
        }
        step("Im Hintergrund verbunden bleiben", getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName()),
                () -> open(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS));
        step("Mikrofon", checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED,
                () -> requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, 2));
        step("Kante zum Herausziehen (über anderen Apps)", Settings.canDrawOverlays(this),
                () -> open(Settings.ACTION_MANAGE_OVERLAY_PERMISSION));
        step("Handy bedienen (Bedienungshilfe)", EddiePhone.available(),
                () -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        step("Standort, wenn Eddie danach fragt",
                checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED,
                () -> requestPermissions(new String[]{android.Manifest.permission.ACCESS_FINE_LOCATION,
                        android.Manifest.permission.ACCESS_COARSE_LOCATION}, 3));

        services();

        modes();

        section("Verhalten", 20);
        LinearLayout group = Ui.group(this);
        Ui.addToGroup(this, group, Ui.switchRow(this, "Eddie am Displayrand", "In anderen Apps schaut er hervor: herausziehen oder gedrückt halten",
                EddiePrefs.flag(this, "edge", true), on -> {
                    EddiePrefs.setFlag(this, "edge", on);
                    EddieEdge.refresh(this);
                }));
        Ui.addToGroup(this, group, Ui.switchRow(this, "Diktat mit Voiceo", "Wenn die App installiert ist",
                EddiePrefs.flag(this, "voiceo", true), on -> EddiePrefs.setFlag(this, "voiceo", on)));
        permissions.addView(group, Ui.full());

        if (EddiePrefs.paired(this)) {
            Button done = Ui.button(this, "Zum Chat", true);
            done.setOnClickListener(v -> {
                startActivity(new Intent(this, EddieChatActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP));
                finish();
            });
            permissions.addView(done, EddieViews.margins(this, Ui.full(), 0, 20, 0, 0));
            Button forget = Ui.outlinedButton(this, "Verbindung trennen", Ui.ERR);
            forget.setOnClickListener(v -> {
                EddiePrefs.save(this, "", "");
                EddieLink.get().stop();
                stopService(new Intent(this, EddieService.class));
                address.setText("");
                result.setText("Getrennt. Das Gerät lässt sich am PC unter Server auch entfernen.");
                permissions();
            });
            permissions.addView(forget, EddieViews.margins(this, Ui.full(), 0, 8, 0, 0));
        }
    }

    /** Which mode the phone is in, and how Eddie learns about it. */
    private void modes() {
        section("Modus", 20);
        LinearLayout row = Ui.row(this);
        String current = EddieModes.get(this);
        String[][] choices = {{EddieModes.NONE, "Keiner"}, {EddieModes.SCHOOL, "Schule"}, {EddieModes.NIGHT, "Nacht"}, {EddieModes.HOME, "Zuhause"}};
        for (String[] choice : choices) {
            Button b = Ui.button(this, choice[1], choice[0].equals(current));
            b.setTextSize(13);
            b.setPadding(0, 0, 0, 0);
            b.setOnClickListener(v -> {
                EddieModes.set(this, choice[0], "manual");
                permissions();
            });
            LinearLayout.LayoutParams lp = Ui.weight1();
            lp.setMarginEnd(Ui.dp(this, 4));
            row.addView(b, lp);
        }
        permissions.addView(row, Ui.full());
        permissions.addView(Ui.text(this, "Schule und Nacht: Eddie ruft nicht an und schreibt leise. Zuhause: er darf immer.\n\n"
                + "Damit das von selbst geht: Samsung Einstellungen → Modi und Routinen → Routinen → +. "
                + "„Wenn“: der Modus ist an. „Dann“: App öffnen → „Eddie: Schule“ (oder Nacht, Zuhause). "
                + "Unter „Wenn Routine endet“ noch App öffnen → „Eddie: Kein Modus“.\n\n"
                + "Auch ohne das Ende merkt Eddie meist, dass der Modus vorbei ist: wenn „Nicht stören“ wieder ausgeht "
                + "oder die Modus-Meldung verschwindet, spätestens nach einigen Stunden.", 12, Ui.MUTED),
                EddieViews.margins(this, Ui.full(), 0, 8, 0, 0));
        step("Modus auch aus Benachrichtigungen erkennen", NotificationWatcher.enabled(this),
                () -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));
    }

    /** What the phone brings to the "Dienste" page. */
    private void services() {
        section("Dienste", 20);
        step("Kalender anzeigen (Google und Samsung)",
                checkSelfPermission(android.Manifest.permission.READ_CALENDAR) == android.content.pm.PackageManager.PERMISSION_GRANTED,
                () -> requestPermissions(new String[]{android.Manifest.permission.READ_CALENDAR}, 4));
        boolean on = EddiePrefs.flag(this, "messages", false);
        if (on) step("Benachrichtigungen mitlesen", NotificationWatcher.enabled(this),
                () -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));
        LinearLayout group = Ui.group(this);
        Ui.addToGroup(this, group, Ui.switchRow(this, "Messenger in Eddie zeigen",
                "WhatsApp, Signal, Telegram, Discord und Teams: was in ihren Benachrichtigungen steht, geht an deinen Server",
                on, checked -> {
                    EddiePrefs.setFlag(this, "messages", checked);
                    EddieData.sync(getApplicationContext());
                    permissions.post(this::permissions);
                }));
        permissions.addView(group, Ui.full());
    }

    private void section(String name, int top) {
        permissions.addView(Ui.text(this, name, 13, Ui.MUTED), EddieViews.margins(this, Ui.full(), 0, top, 0, 6));
    }

    private void step(String label, boolean done, Runnable ask) {
        LinearLayout row = Ui.row(this);
        row.setPadding(0, Ui.dp(this, 6), 0, Ui.dp(this, 6));
        row.addView(Ui.text(this, label, 15, Ui.TEXT), Ui.weight1());
        if (done) {
            row.addView(Ui.text(this, "✓", 18, Ui.OK));
        } else {
            Button allow = Ui.button(this, "Erlauben", false);
            allow.setOnClickListener(v -> ask.run());
            row.addView(allow);
        }
        permissions.addView(row, Ui.full());
    }

    private void open(String action) {
        try {
            startActivity(new Intent(action, Uri.parse("package:" + getPackageName())));
        } catch (android.content.ActivityNotFoundException e) {
            Toast.makeText(this, "Bitte in den Android-Einstellungen erlauben", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] names, int[] results) {
        super.onRequestPermissionsResult(request, names, results);
        permissions();
    }
}
