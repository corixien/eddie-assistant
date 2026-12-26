package app.buddy.assistant;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Color;

/**
 * The app's icon follows Eddie's look: the build makes one launcher alias per shape, colour and eyes
 * (build.gradle.kts), and exactly one of them is enabled. Switched only while none of the app's screens shows,
 * since turning off the alias a task was started with can close that task.
 */
final class EddieLauncher {
    private static final String PREFIX = "app.buddy.assistant.icon.";

    private EddieLauncher() {
    }

    private static int nearest(int color) {
        int best = 0;
        long far = Long.MAX_VALUE;
        for (int i = 0; i < EddieShapes.COLORS.length; i++) {
            int other = EddieShapes.COLORS[i];
            long r = Color.red(color) - Color.red(other), g = Color.green(color) - Color.green(other),
                    b = Color.blue(color) - Color.blue(other);
            long d = r * r + g * g + b * b;
            if (d < far) {
                far = d;
                best = i;
            }
        }
        return best;
    }

    private static String known(String[] ids, String id, String standard) {
        for (String one : ids) if (one.equals(id)) return id;
        return standard;
    }

    private static String alias(String shape, int color, String eyes) {
        return PREFIX + shape + "_c" + color + "_" + eyes;
    }

    /** The alias for the look chosen now. */
    private static String wanted(Context c) {
        return alias(known(EddieShapes.SHAPE_IDS, EddiePrefs.avatarShape(c), EddieShapes.DEFAULT_SHAPE),
                nearest(EddiePrefs.avatarColor(c)),
                known(EddieShapes.EYE_IDS, EddiePrefs.avatarEyes(c), EddieShapes.DEFAULT_EYES));
    }

    /** Switch the launcher icon if the look changed. */
    static void apply(Context c) {
        String next = wanted(c);
        String current = EddiePrefs.sp(c).getString("launcher", null);
        if (next.equals(current)) return;
        PackageManager pm = c.getPackageManager();
        String standard = alias(EddieShapes.DEFAULT_SHAPE, nearest(EddieShapes.DEFAULT_COLOR), EddieShapes.DEFAULT_EYES);
        if (current == null && next.equals(standard)) return; // as installed
        try {
            pm.setComponentEnabledSetting(new ComponentName(c, next), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
            String before = current == null ? standard : current;
            if (!before.equals(next)) {
                pm.setComponentEnabledSetting(new ComponentName(c, before), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP);
            }
            EddiePrefs.sp(c).edit().putString("launcher", next).apply();
        } catch (RuntimeException e) { // a build without the aliases
            android.util.Log.w("eddie", "Symbol: " + e.getMessage());
        }
    }
}
