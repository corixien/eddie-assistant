package app.buddy.assistant;

import android.app.Notification;
import android.content.Context;
import android.service.notification.StatusBarNotification;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * The phone's modes (school, night, home). They reach Eddie three ways: a shortcut that a Samsung routine opens when the
 * mode starts, the mode's own notification (with notification access), or a tap in Eddie's settings. The latest wins.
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
        return EddiePrefs.sp(c).getString("mode", NONE);
    }

    static void set(Context c, String mode, String source) {
        EddiePrefs.sp(c).edit().putString("mode", mode).putString("mode_source", source).apply();
        EddieService.modeChanged();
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
        } else if (mode.equals(get(c)) && "notice".equals(EddiePrefs.sp(c).getString("mode_source", ""))) {
            set(c, NONE, "notice");
        }
    }
}
