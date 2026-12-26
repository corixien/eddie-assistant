package app.buddy.assistant;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.service.notification.StatusBarNotification;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * The phone's modes (school, night, home). They reach Eddie three ways: a shortcut that a Samsung routine opens when the
 * mode starts, the mode's own notification (with notification access), or a tap in Eddie's settings. The latest wins.
 *
 * <p>A mode that was not set by hand also ends without being told: when "do not disturb", which it switched on, goes off
 * again; when its notification goes away; and after some hours at the latest.
 */
final class EddieModes {
    static final String NONE = "", SCHOOL = "school", NIGHT = "night", HOME = "home";

    /** Apps that announce a running mode. */
    private static final Pattern SOURCES = Pattern.compile("com\\.samsung\\.android\\.app\\.routines|com\\.google\\.android\\.apps\\.wellbeing|com\\.samsung\\.android\\.forest");
    private static final Pattern SCHOOL_WORDS = Pattern.compile("schule|school|unterricht");
    private static final Pattern NIGHT_WORDS = Pattern.compile("schlaf|nacht|sleep|night|bedtime");
    private static final Pattern HOME_WORDS = Pattern.compile("zuhause|zu hause|\\bhome\\b|daheim");

    private EddieModes() {
    }

    static String get(Context c) {
        String mode = EddiePrefs.sp(c).getString("mode", NONE);
        return expired(c, mode) ? NONE : mode;
    }

    static void set(Context c, String mode, String source) {
        EddiePrefs.sp(c).edit().putString("mode", mode).putString("mode_source", source)
                .putLong("mode_since", System.currentTimeMillis()).putBoolean("mode_dnd", false)
                .putBoolean("mode_noticed", "notice".equals(source)).apply();
        EddieService.modeChanged();
        // the routine that opened the shortcut switches "do not disturb" on around now: look once it has
        Context app = c.getApplicationContext();
        if (!NONE.equals(mode)) new Handler(Looper.getMainLooper()).postDelayed(() -> disturbChanged(app), 8000);
    }

    private static boolean expired(Context c, String mode) {
        if (NONE.equals(mode) || "manual".equals(EddiePrefs.sp(c).getString("mode_source", ""))) return false;
        long since = EddiePrefs.sp(c).getLong("mode_since", 0);
        long most = (SCHOOL.equals(mode) ? 10 : 12) * 3_600_000L;
        return since > 0 && System.currentTimeMillis() - since > most;
    }

    /** "Do not disturb" went on or off: a mode that switched it on is over when it goes off. */
    static void disturbChanged(Context c) {
        String mode = get(c);
        if (NONE.equals(mode)) return;
        int filter = c.getSystemService(NotificationManager.class).getCurrentInterruptionFilter();
        boolean dnd = filter == NotificationManager.INTERRUPTION_FILTER_NONE
                || filter == NotificationManager.INTERRUPTION_FILTER_PRIORITY
                || filter == NotificationManager.INTERRUPTION_FILTER_ALARMS;
        if (dnd) EddiePrefs.sp(c).edit().putBoolean("mode_dnd", true).apply();
        else if (filter == NotificationManager.INTERRUPTION_FILTER_ALL && EddiePrefs.sp(c).getBoolean("mode_dnd", false)
                && !"manual".equals(EddiePrefs.sp(c).getString("mode_source", ""))) set(c, NONE, "dnd");
    }

    static boolean quiet(Context c) {
        String mode = get(c);
        return SCHOOL.equals(mode) || NIGHT.equals(mode);
    }

    /** What a notification says about the mode, or null. */
    static String of(String text) {
        String t = text.toLowerCase(Locale.ROOT);
        if (SCHOOL_WORDS.matcher(t).find()) return SCHOOL;
        if (NIGHT_WORDS.matcher(t).find()) return NIGHT;
        if (HOME_WORDS.matcher(t).find()) return HOME;
        return null;
    }

    /** From the notification listener: a mode's notification appeared or went away. */
    static void notice(Context c, StatusBarNotification sbn, boolean posted) {
        if (sbn.getPackageName() == null || !SOURCES.matcher(sbn.getPackageName()).matches()
                || !EddiePrefs.flag(c, "mode_notices", true)) return;
        Notification n = sbn.getNotification();
        String mode = of(n.extras.getCharSequence(Notification.EXTRA_TITLE, "") + " "
                + n.extras.getCharSequence(Notification.EXTRA_TEXT, ""));
        if (mode == null) return;
        if (posted) {
            if (!mode.equals(get(c))) set(c, mode, "notice");
            else EddiePrefs.sp(c).edit().putBoolean("mode_noticed", true).apply();
        } else if (mode.equals(get(c)) && EddiePrefs.sp(c).getBoolean("mode_noticed", false)
                && !"manual".equals(EddiePrefs.sp(c).getString("mode_source", ""))) {
            set(c, NONE, "notice");
        }
    }
}
