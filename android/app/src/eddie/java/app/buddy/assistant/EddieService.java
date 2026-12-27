package app.buddy.assistant;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Keeps the phone connected to the Eddie server, without Google's push service: rings for Eddie's calls, shows
 * his messages and questions, reports unlocking and Do Not Disturb, and carries out what he may do on the phone.
 */
public final class EddieService extends Service implements EddieLink.Listener {
    static final String ACTION_APPROVE = "app.eddie.APPROVE", ACTION_DECLINE = "app.eddie.DECLINE_CALL",
            ACTION_TICK = "app.eddie.TICK";
    private static final String STATUS = "eddie-status", MESSAGES = "eddie-messages", CALLS = "eddie-calls",
            QUESTIONS = "eddie-questions", SILENT = "eddie-silent";
    private static volatile EddieService running;
    private static final int ID_STATUS = 7100, ID_CALL = 7101;

    /** A chat screen is in front: no notification for what it already shows. */
    static volatile boolean chatVisible;

    private BroadcastReceiver phoneEvents;
    private ConnectivityManager.NetworkCallback network;
    private boolean control;

    static void start(Context c) {
        if (!EddiePrefs.paired(c)) return;
        try {
            c.startForegroundService(new Intent(c, EddieService.class));
        } catch (RuntimeException e) { // started from the background where Android doesn't allow it
            android.util.Log.w("eddie", "Dienst nicht gestartet: " + e.getMessage());
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        channels(this);
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(ID_STATUS, status(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(ID_STATUS, status());
        }
        EddieLink link = EddieLink.get();
        link.handler = (method, params) -> {
            if ("phone.data".equals(method)) return EddieData.perform(getApplicationContext(), params);
            if (!"phone.do".equals(method)) throw new IllegalStateException("Unbekannte Anfrage");
            return EddiePhone.perform(getApplicationContext(), params);
        };
        link.listen(this);
        link.moved = home -> {
            EddiePrefs.save(this, home, EddiePrefs.token(this));
            connect();
        };

        phoneEvents = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (Intent.ACTION_USER_PRESENT.equals(intent.getAction())) {
                    EddieLink.get().kick();
                    EddieLink.get().call("presence", null, null);
                } else {
                    EddieModes.disturbChanged(context);
                    sendPhoneState();
                }
            }
        };
        IntentFilter filter = new IntentFilter(Intent.ACTION_USER_PRESENT);
        filter.addAction(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED);
        registerReceiver(phoneEvents, filter);
        EddieEdge.refresh(this);
        network = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network n) {
                EddieLink.get().kick();
            }
        };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(network);
        tickLater();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_APPROVE.equals(action)) {
            String id = intent.getStringExtra("id");
            try {
                EddieLink.get().call("approvals.answer",
                        new JSONObject().put("id", id).put("allow", intent.getBooleanExtra("allow", false)), null);
            } catch (JSONException ignored) {
            }
            getSystemService(NotificationManager.class).cancel(id, 1);
        } else if (ACTION_DECLINE.equals(action)) {
            try {
                EddieLink.get().call("calls.decline", new JSONObject().put("id", intent.getIntExtra("id", 0)), null);
            } catch (JSONException ignored) {
            }
            stopRinging(this);
        } else if (ACTION_TICK.equals(action)) {
            tickLater();
        }
        connect();
        return START_STICKY;
    }

    /** (Re)connect with what is set now; also called when the accessibility service came or went. */
    private void connect() {
        if (!EddiePrefs.paired(this)) {
            EddieLink.get().stop();
            stopSelf();
            return;
        }
        control = EddiePhone.available();
        EddieLink.get().start(EddiePrefs.url(this), EddiePrefs.token(this), control ? new String[]{"data", "control"} : new String[]{"data"});
    }

    private void tickLater() {
        PendingIntent tick = PendingIntent.getForegroundService(this, 1, new Intent(this, EddieService.class).setAction(ACTION_TICK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        getSystemService(AlarmManager.class).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP,
                SystemClock.elapsedRealtime() + 10 * 60_000L, tick);
    }

    @Override
    public void onDestroy() {
        running = null;
        EddieLink.get().moved = null;
        EddieLink.get().unlisten(this);
        EddieLink.get().stop();
        EddieEdge.remove();
        if (phoneEvents != null) unregisterReceiver(phoneEvents);
        if (network != null) getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network);
        super.onDestroy();
    }

    private Notification status() {
        int state = EddieLink.get().state();
        String text = state == EddieLink.ONLINE ? "Verbunden"
                : state == EddieLink.REJECTED ? "Der Server kennt dieses Handy nicht mehr" : "Verbinde …";
        return new Notification.Builder(this, STATUS).setSmallIcon(EddieFigure.smallIcon(this))
                .setContentTitle("Eddie").setContentText(text).setOngoing(true)
                .setContentIntent(open(this, EddieChatActivity.class, 2))
                .build();
    }

    static void channels(Context c) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        NotificationChannel status = new NotificationChannel(STATUS, "Verbindung", NotificationManager.IMPORTANCE_MIN);
        NotificationChannel messages = new NotificationChannel(MESSAGES, "Nachrichten von Eddie", NotificationManager.IMPORTANCE_DEFAULT);
        NotificationChannel questions = new NotificationChannel(QUESTIONS, "Rückfragen von Eddie", NotificationManager.IMPORTANCE_HIGH);
        NotificationChannel calls = new NotificationChannel(CALLS, "Anrufe von Eddie", NotificationManager.IMPORTANCE_HIGH);
        calls.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build());
        calls.enableVibration(true);
        calls.setVibrationPattern(new long[]{0, 800, 600, 800, 600});
        m.createNotificationChannel(new NotificationChannel(SILENT, "Nachrichten in Schule und Nacht", NotificationManager.IMPORTANCE_LOW));
        m.createNotificationChannel(status);
        m.createNotificationChannel(messages);
        m.createNotificationChannel(questions);
        m.createNotificationChannel(calls);
    }

    private static PendingIntent open(Context c, Class<?> activity, int request) {
        return PendingIntent.getActivity(c, request, new Intent(c, activity).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void message(int id, String title, String text) {
        // in school and at night a message waits quietly in the shade
        getSystemService(NotificationManager.class).notify(id, new Notification.Builder(this, EddieModes.quiet(this) ? SILENT : MESSAGES)
                .setSmallIcon(EddieFigure.smallIcon(this)).setContentTitle(title).setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setLargeIcon(EddieFigure.picture(this, 128, null, 0, 0, false)).setContentIntent(open(this, EddieChatActivity.class, 3)).setAutoCancel(true).build());
    }

    private void sendPhoneState() {
        NotificationManager m = getSystemService(NotificationManager.class);
        int filter = m.getCurrentInterruptionFilter();
        boolean dnd = filter == NotificationManager.INTERRUPTION_FILTER_NONE
                || filter == NotificationManager.INTERRUPTION_FILTER_PRIORITY
                || filter == NotificationManager.INTERRUPTION_FILTER_ALARMS;
        String mode = EddieModes.get(this);
        try {
            EddieLink.get().call("phone.state", new JSONObject().put("dnd", dnd)
                    .put("mode", mode.isEmpty() ? JSONObject.NULL : mode), null);
        } catch (JSONException ignored) {
        }
    }

    /** A mode started or ended: tell the server right away. */
    static void modeChanged() {
        EddieService service = running;
        if (service != null) new android.os.Handler(android.os.Looper.getMainLooper()).post(service::sendPhoneState);
    }

    @Override
    public void onState(int state) {
        getSystemService(NotificationManager.class).notify(ID_STATUS, status());
        if (state == EddieLink.ONLINE) {
            sendPhoneState();
            EddieData.sync(getApplicationContext());
            EddieLink.get().call("today.get", null, (result, error) -> {
                if (!(result instanceof JSONObject)) return;
                org.json.JSONArray approvals = ((JSONObject) result).optJSONArray("approvals");
                for (int i = 0; approvals != null && i < approvals.length(); i++) question(approvals.optJSONObject(i));
                org.json.JSONArray calls = ((JSONObject) result).optJSONArray("calls");
                for (int i = 0; calls != null && i < calls.length(); i++) {
                    JSONObject call = calls.optJSONObject(i);
                    if ("ringing".equals(call.optString("state"))) ring(call);
                }
            });
            if (control != EddiePhone.available()) connect();
        }
    }

    @Override
    public void onEvent(String name, Object data) {
        JSONObject d = data instanceof JSONObject ? (JSONObject) data : new JSONObject();
        NotificationManager m = getSystemService(NotificationManager.class);
        switch (name) {
            case "avatar":
                EddiePrefs.saveAvatar(this, d);
                // the launcher icon follows, unless one of the app's screens is up: then when it closes
                new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                    if (!EddieEdge.screenShown()) EddieLauncher.apply(this);
                });
                m.notify(ID_STATUS, status());
                break;
            case "call.ring":
                ring(d);
                break;
            case "call.stop":
                stopRinging(this);
                EddieCallActivity.stopped(d.optInt("id"));
                break;
            case "notify":
                message(d.optString("text").hashCode(), d.optString("title", "Eddie"), d.optString("text"));
                break;
            case "chat.message":
                if (!chatVisible && "eddie".equals(d.optString("role")) && !"call".equals(d.optString("kind"))) {
                    message(d.optInt("id"), "Eddie", d.optString("text"));
                }
                break;
            case "approval.new":
                question(d);
                break;
            case "approval.resolved":
                m.cancel(d.optString("id"), 1);
                break;
            default:
        }
    }

    private void question(JSONObject a) {
        if (a == null) return;
        String id = a.optString("id");
        String detail = a.optString("detail");
        Notification.Builder b = new Notification.Builder(this, QUESTIONS).setSmallIcon(EddieFigure.smallIcon(this))
                .setContentTitle(a.optString("title", "Eddie fragt")).setContentText(detail)
                .setStyle(new Notification.BigTextStyle().bigText(detail))
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(open(this, EddieChatActivity.class, 4));
        for (boolean allow : new boolean[]{false, true}) {
            Intent answer = new Intent(this, EddieService.class).setAction(ACTION_APPROVE)
                    .setData(android.net.Uri.parse("eddie-approval:" + id + "/" + allow)).putExtra("id", id).putExtra("allow", allow);
            Notification.Action.Builder action = new Notification.Action.Builder(null, allow ? "Ja" : "Nein",
                    PendingIntent.getForegroundService(this, 0, answer, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
            // a yes only from an unlocked phone
            if (allow && Build.VERSION.SDK_INT >= 31) action.setAuthenticationRequired(true);
            b.addAction(action.build());
        }
        getSystemService(NotificationManager.class).notify(id, 1, b.build());
    }

    private void ring(JSONObject call) {
        Intent screen = new Intent(this, EddieCallActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra("id", call.optInt("id")).putExtra("text", call.optString("text"));
        PendingIntent full = PendingIntent.getActivity(this, call.optInt("id"), screen,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent decline = PendingIntent.getForegroundService(this, call.optInt("id"),
                new Intent(this, EddieService.class).setAction(ACTION_DECLINE).putExtra("id", call.optInt("id")),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent accept = PendingIntent.getActivity(this, call.optInt("id") + 100_000, screen.cloneFilter()
                        .putExtras(screen).setAction("accept").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CALLS).setSmallIcon(EddieFigure.smallIcon(this))
                .setCategory(Notification.CATEGORY_CALL).setOngoing(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(full).setFullScreenIntent(full, true);
        boolean callStyle = Build.VERSION.SDK_INT >= 31;
        if (callStyle) {
            Person eddie = new Person.Builder().setName("Eddie").setImportant(true).build();
            b.setStyle(Notification.CallStyle.forIncomingCall(eddie, decline, accept));
        } else {
            b.setContentTitle("Eddie ruft an")
                    .addAction(new Notification.Action.Builder(null, "Ablehnen", decline).build())
                    .addAction(new Notification.Action.Builder(null, "Annehmen", accept).build());
        }
        NotificationManager m = getSystemService(NotificationManager.class);
        if (chatVisible) startActivity(screen);
        Notification n;
        try {
            n = b.build();
            n.flags |= Notification.FLAG_INSISTENT;
            m.notify(ID_CALL, n);
        } catch (RuntimeException e) { // CallStyle without the full-screen permission
            if (!callStyle) throw e;
            n = new Notification.Builder(this, CALLS).setSmallIcon(EddieFigure.smallIcon(this)).setContentTitle("Eddie ruft an")
                    .setCategory(Notification.CATEGORY_CALL).setContentIntent(full).setFullScreenIntent(full, true).build();
            n.flags |= Notification.FLAG_INSISTENT;
            m.notify(ID_CALL, n);
        }
    }

    static void stopRinging(Context c) {
        c.getSystemService(NotificationManager.class).cancel(ID_CALL);
    }

    /** After a restart of the phone, or an update of the app. */
    public static final class Boot extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent intent) {
            EddieService.start(c);
        }
    }
}
