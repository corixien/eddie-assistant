package app.buddy.assistant;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.speech.tts.TextToSpeech;

import java.util.Locale;

/**
 * Speaking to Eddie: Voiceo when it's installed (its intent returns the text), otherwise Buddy's recognition.
 * The words are shown first and sent by the user. Reading aloud uses the phone's voice.
 */
final class EddieVoice {
    static final int REQUEST = 7311;

    interface Result {
        void text(String text, boolean done);

        void error(String message);
    }

    private static TextToSpeech tts;
    private static boolean ttsReady;

    private final Activity activity;
    private final Result result;
    private boolean listening;
    private Voice.Listener listener;
    /** What was in the box when the dictation began: the words go after it. */
    private String typed = "";

    EddieVoice(Activity activity, Result result) {
        this.activity = activity;
        this.result = result;
    }

    boolean listening() {
        return listening;
    }

    private boolean voiceo() {
        return new Intent("dev.voiceo.action.DICTATE").setPackage("dev.voiceo.app")
                .resolveActivity(activity.getPackageManager()) != null && EddiePrefs.flag(activity, "voiceo", true);
    }

    private String after(String words) {
        return words == null || words.isEmpty() || typed.isEmpty() ? words : typed + " " + words;
    }

    void start(String alreadyTyped) {
        if (listening) {
            stop();
            return;
        }
        typed = alreadyTyped.trim();
        stopSpeaking();
        if (voiceo()) {
            try {
                listening = true;
                // only the text back, nothing inserted by Voiceo itself (older versions ignore this)
                activity.startActivityForResult(new Intent("dev.voiceo.action.DICTATE").setPackage("dev.voiceo.app")
                        .putExtra("insert", false), REQUEST);
                return;
            } catch (ActivityNotFoundException | SecurityException e) {
                listening = false;
            }
        }
        if (activity.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, REQUEST);
            return;
        }
        listener = new Voice.Listener() {
            @Override
            public void onPartial(String text) {
                result.text(after(text), false);
            }

            @Override
            public void onFinal(String text) {
                listening = false;
                result.text(after(text), true);
            }

            @Override
            public void onEnd(String message) {
                listening = false;
                if (message != null) result.error(message);
                else result.text(null, true);
            }
        };
        listening = true;
        String error = Voice.listen(activity, listener);
        if (error != null) {
            listening = false;
            result.error(error);
        }
    }

    void stop() {
        if (!listening) return;
        if (voiceo()) {
            try {
                activity.startActivity(new Intent("dev.voiceo.action.STOP").setPackage("dev.voiceo.app"));
            } catch (ActivityNotFoundException | SecurityException ignored) {
            }
        } else {
            Voice.finishListening();
        }
    }

    /** Voiceo's answer (the activity passes onActivityResult on). */
    boolean onResult(int request, int code, Intent data) {
        if (request != REQUEST) return false;
        listening = false;
        if (code == Activity.RESULT_OK && data != null) {
            result.text(after(data.getStringExtra("text")), true);
        } else {
            String error = data == null ? null : data.getStringExtra("error");
            if (error != null) result.error(error);
            else result.text(null, true);
        }
        return true;
    }

    void release() {
        if (listener != null && listening) Voice.cancel(listener);
        listening = false;
    }

    static void speak(android.content.Context c, String text) {
        String plain = text.replaceAll("[*_`#>]", "").replaceAll("https?://\\S+", "");
        if (tts == null) {
            tts = new TextToSpeech(c.getApplicationContext(), status -> {
                ttsReady = status == TextToSpeech.SUCCESS;
                if (ttsReady) {
                    tts.setLanguage(Locale.getDefault());
                    tts.speak(plain, TextToSpeech.QUEUE_FLUSH, null, "eddie");
                }
            });
        } else if (ttsReady) {
            tts.speak(plain, TextToSpeech.QUEUE_FLUSH, null, "eddie");
        }
    }

    static void stopSpeaking() {
        if (tts != null) tts.stop();
    }
}
