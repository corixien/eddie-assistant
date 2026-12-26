package app.buddy.assistant;

import android.app.Activity;
import android.os.Bundle;
import android.widget.Toast;

/** The mode shortcuts ("Eddie: Schule" …): sets the mode and closes right away, without a screen of its own. */
public class EddieModeActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        String mode = String.valueOf(getIntent().getStringExtra("mode"));
        if (mode.equals("none")) mode = EddieModes.NONE;
        if (mode.equals(EddieModes.NONE) || mode.equals(EddieModes.SCHOOL) || mode.equals(EddieModes.NIGHT) || mode.equals(EddieModes.HOME)) {
            EddieModes.set(this, mode, "shortcut");
            EddieService.start(this);
            Toast.makeText(this, "Eddie: " + label(mode), Toast.LENGTH_SHORT).show();
        }
        finish();
    }

    static String label(String mode) {
        switch (mode) {
            case EddieModes.SCHOOL:
                return "Schule, ich bin still";
            case EddieModes.NIGHT:
                return "Nacht, ich bin still";
            case EddieModes.HOME:
                return "Zuhause, ich melde mich";
            default:
                return "Kein Modus, die Ruhezeiten gelten";
        }
    }
}
