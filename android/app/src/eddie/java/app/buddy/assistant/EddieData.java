package app.buddy.assistant;

import android.app.Notification;
import android.content.ContentUris;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;
import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * What the phone brings to the server's "Quellen" page: the calendars on it (Google, Samsung) and, only while the
 * user has switched it on, what messenger notifications show. A reply typed in the app goes out through the
 * notification's own reply field, as typing it there would.
 */
final class EddieData {
    private static final Map<String, String> APPS = new LinkedHashMap<>();

    static {
        APPS.put("com.whatsapp", "whatsapp");
        APPS.put("com.whatsapp.w4b", "whatsapp");
        APPS.put("org.thoughtcrime.securesms", "signal");
        APPS.put("org.telegram.messenger", "telegram");
        APPS.put("org.telegram.messenger.web", "telegram");
        APPS.put("org.thunderdog.challegram", "telegram");
        APPS.put("com.discord", "discord");
        APPS.put("com.microsoft.teams", "teams");
    }

    /** The newest reply field of each conversation; it often still works once the notification is gone. */
    private static final Map<String, Notification.Action> REPLIES = new ConcurrentHashMap<>();
    /** What could not be sent yet, the latest per conversation. */
    private static final Map<String, JSONObject> WAITING = new LinkedHashMap<>();

    private EddieData() {
    }

    static boolean messagesOn(Context c) {
        return EddiePrefs.paired(c) && EddiePrefs.flag(c, "messages", false);
    }

    /* ----- messages ----- */

    /** Called for every posted notification; everything but a messenger's conversation is ignored right away. */
    static void notice(Context c, StatusBarNotification sbn) {
        String app = APPS.get(sbn.getPackageName());
        if (app == null || !messagesOn(c)) return;
        Notification n = sbn.getNotification();
        if ((n.flags & (Notification.FLAG_ONGOING_EVENT | Notification.FLAG_FOREGROUND_SERVICE
                | Notification.FLAG_GROUP_SUMMARY)) != 0) return;
        if (Notification.CATEGORY_CALL.equals(n.category)) return;
        try {
            Triggers.Note note = Triggers.Note.of(c, sbn);
            if (note == null || note.hidden()) return;
            JSONArray messages = new JSONArray();
            for (Triggers.Line line : note.messages) {
                messages.put(new JSONObject().put("from", line.mine ? "" : line.who).put("text", line.text)
                        .put("at", line.at).put("mine", line.mine));
            }
            if (messages.length() == 0) {
                messages.put(new JSONObject().put("from", note.sender).put("text", note.text).put("at", note.when));
            }
            String who = note.who();
            String key = app + "|" + who;
            if (note.reply != null) REPLIES.put(key, note.reply);
            push(key, new JSONObject().put("app", app).put("who", who).put("canReply", note.reply != null)
                    .put("messages", messages));
        } catch (Exception e) {
            android.util.Log.i("eddie", "Nachricht nicht gelesen: " + e.getClass().getSimpleName());
        }
    }

    private static void push(String key, JSONObject thread) {
        EddieLink.get().call("messages.push", thread, (result, error) -> {
            if (error == null) return;
            synchronized (WAITING) {
                WAITING.remove(key);
                WAITING.put(key, thread);
                while (WAITING.size() > 50) WAITING.remove(WAITING.keySet().iterator().next());
            }
        });
    }

    /** After connecting (or switching it on): what is in the shade now, and what waited. */
    static void sync(Context c) {
        if (!messagesOn(c)) {
            synchronized (WAITING) {
                WAITING.clear();
            }
            REPLIES.clear();
            return;
        }
        Map<String, JSONObject> waited;
        synchronized (WAITING) {
            waited = new LinkedHashMap<>(WAITING);
            WAITING.clear();
        }
        for (Map.Entry<String, JSONObject> entry : waited.entrySet()) push(entry.getKey(), entry.getValue());
        StatusBarNotification[] active = NotificationWatcher.active();
        if (active == null) return;
        for (StatusBarNotification sbn : active) notice(c, sbn);
    }

    /* ----- what the server asks ("phone.data") ----- */

    static JSONObject perform(Context c, JSONObject p) throws Exception {
        String what = p.optString("what");
        if ("calendar".equals(what)) return calendar(c, p.optInt("days", 14));
        if ("reply".equals(what)) return reply(c, p.optString("app"), p.optString("who"), p.optString("text"));
        throw new IllegalStateException("Unbekannte Anfrage");
    }

    private static JSONObject reply(Context c, String app, String who, String text) throws JSONException {
        if (!messagesOn(c)) throw new IllegalStateException("Messenger in Eddie ist am Handy ausgeschaltet.");
        if (text.trim().isEmpty()) throw new IllegalStateException("Leere Antwort");
        Notification.Action action = null;
        for (Map.Entry<String, String> entry : APPS.entrySet()) {
            if (!entry.getValue().equals(app)) continue;
            Triggers.Note now = NotificationWatcher.current(entry.getKey(), who);
            if (now != null && now.reply != null) action = now.reply;
        }
        if (action == null) action = REPLIES.get(app + "|" + who);
        if (action == null || !Triggers.sendReply(c, action, text)) {
            throw new IllegalStateException("Dazu gibt es keine Benachrichtigung mehr. Antworte direkt in der App.");
        }
        return new JSONObject().put("ok", true);
    }

    private static JSONObject calendar(Context c, int days) throws JSONException {
        if (c.checkSelfPermission(android.Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) {
            return new JSONObject().put("missing", true);
        }
        Map<Long, String> names = new HashMap<>();
        try (Cursor cur = c.getContentResolver().query(CalendarContract.Calendars.CONTENT_URI, new String[]{
                CalendarContract.Calendars._ID, CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
                CalendarContract.Calendars.ACCOUNT_TYPE}, CalendarContract.Calendars.VISIBLE + " = 1", null, null)) {
            while (cur != null && cur.moveToNext()) {
                String name = cur.getString(1) == null ? "" : cur.getString(1);
                String kind = "com.google".equals(cur.getString(2)) ? "Google" : "Samsung";
                // the main calendar is often named after the account's address
                names.put(cur.getLong(0), name.isEmpty() || name.contains("@") ? kind : kind + ": " + name);
            }
        }
        Calendar start = Calendar.getInstance();
        start.set(Calendar.HOUR_OF_DAY, 0);
        start.set(Calendar.MINUTE, 0);
        start.set(Calendar.SECOND, 0);
        start.set(Calendar.MILLISECOND, 0);
        long begin = start.getTimeInMillis();
        Uri.Builder uri = CalendarContract.Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(uri, begin);
        ContentUris.appendId(uri, begin + Math.max(1, Math.min(62, days)) * 86_400_000L);
        JSONArray events = new JSONArray();
        try (Cursor cur = c.getContentResolver().query(uri.build(), new String[]{
                CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN, CalendarContract.Instances.END,
                CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.EVENT_LOCATION,
                CalendarContract.Instances.CALENDAR_ID}, null, null, CalendarContract.Instances.BEGIN + " ASC")) {
            while (cur != null && cur.moveToNext() && events.length() < 300) {
                String calendar = names.get(cur.getLong(5));
                if (calendar == null) continue; // hidden in the calendar app
                JSONObject event = new JSONObject().put("title", cur.getString(0) == null ? "" : cur.getString(0))
                        .put("start", cur.getLong(1)).put("end", cur.getLong(2)).put("allDay", cur.getInt(3) != 0)
                        .put("calendar", calendar);
                if (cur.getString(4) != null && !cur.getString(4).isEmpty()) event.put("place", cur.getString(4));
                events.put(event);
            }
        }
        return new JSONObject().put("events", events);
    }
}
