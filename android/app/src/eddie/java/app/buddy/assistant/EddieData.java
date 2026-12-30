package app.buddy.assistant;

import android.content.ContentUris;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.HashMap;
import java.util.Map;

/** What the phone brings to the server's "Quellen" page: the calendars on it (Google, Samsung). Read only. */
final class EddieData {
    private EddieData() {
    }

    /* ----- what the server asks ("phone.data") ----- */

    static JSONObject perform(Context c, JSONObject p) throws Exception {
        if ("calendar".equals(p.optString("what"))) return calendar(c, p.optInt("days", 14));
        throw new IllegalStateException("Unbekannte Anfrage");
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
