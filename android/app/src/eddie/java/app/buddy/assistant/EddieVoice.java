package app.buddy.assistant;

import android.app.Activity;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Speaking to Eddie, all inside the app: the bar with level, time and the buttons to finish or discard is Eddie's own.
 * Voiceo does the writing (its model, cleanup and dictionary) through its content provider, without any screen of its
 * own. Without that, the phone's recognition listens. The words are shown first and sent by the user.
 */
final class EddieVoice {
    static final int REQUEST = 7311;
    private static final Uri VOICEO = Uri.parse("content://dev.voiceo.app.transcribe");
    private static final int RATE = 16000, LIMIT_SECONDS = 180;

    interface Result {
        /** The finished words (or, while the phone's own recognition listens, the words so far). */
        void text(String all);

        /** The bar appeared or went away: the field and its buttons make room. */
        void active(boolean on);

        void error(String message);
    }

    private final Activity activity;
    private final Result result;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final LinearLayout bar;
    private final Wave wave;
    private final TextView middle, time;
    private final ImageButton done;

    private boolean active;
    private Voice.Listener listener;
    private volatile AudioRecord recorder;
    private volatile ByteArrayOutputStream pcm;
    private Thread reading;
    private long started;
    /** Counts the dictations: a late answer to a discarded one is dropped. */
    private int round;
    /** What was in the box when the dictation began: the words go after it. */
    private String typed = "";

    EddieVoice(Activity activity, Result result) {
        this.activity = activity;
        this.result = result;
        bar = Ui.row(activity);
        bar.setBackground(Ui.outlined(activity, Ui.CARD, 26, Theme.withAlpha(Ui.ACCENT, 0xA6), 1));
        bar.setPadding(Ui.dp(activity, 4), Ui.dp(activity, 4), Ui.dp(activity, 5), Ui.dp(activity, 4));
        bar.setGravity(Gravity.CENTER_VERTICAL);
        ImageButton discard = Ui.iconButton(activity, R.drawable.ms_close, "Diktat verwerfen");
        discard.setOnClickListener(v -> cancel());
        bar.addView(discard);
        wave = new Wave(activity);
        bar.addView(wave, new LinearLayout.LayoutParams(0, Ui.dp(activity, 32), 1));
        middle = Ui.text(activity, "", 14, Ui.MUTED);
        middle.setMaxLines(2);
        middle.setVisibility(View.GONE);
        bar.addView(middle, EddieViews.margins(activity, Ui.weight1(), 8, 0, 8, 0));
        time = Ui.text(activity, "0:00", 13, Ui.MUTED);
        bar.addView(time, EddieViews.margins(activity, Ui.wrap(), 8, 0, 8, 0));
        done = Ui.iconButton(activity, R.drawable.ms_check, "Diktat beenden", Ui.ON_ACCENT);
        done.setBackground(Ui.rounded(activity, Ui.ACCENT, 22));
        done.setOnClickListener(v -> finish());
        bar.addView(done, new LinearLayout.LayoutParams(Ui.dp(activity, 44), Ui.dp(activity, 44)));
        bar.setVisibility(View.GONE);
    }

    /** The recording bar, for the screen to put where its field is. */
    View bar() {
        return bar;
    }

    boolean listening() {
        return active;
    }

    private String after(String words) {
        return typed.isEmpty() ? words : typed + " " + words;
    }

    private void show(boolean on) {
        active = on;
        bar.setVisibility(on ? View.VISIBLE : View.GONE);
        result.active(on);
    }

    /** Whether the installed Voiceo writes down a recording handed to it. */
    private static boolean voiceoWrites(Context c) {
        if (!EddiePrefs.flag(c, "voiceo", true)) return false;
        try {
            Bundle answer = c.getContentResolver().call(VOICEO, "ping", null, null);
            String[] features = answer == null ? null : answer.getStringArray("features");
            if (features != null) for (String f : features) if ("transcribe".equals(f)) return true;
            return answer != null && answer.getBoolean("ok") && features == null;
        } catch (RuntimeException e) {
            return false; // not installed, or a version without it
        }
    }

    void start(String alreadyTyped) {
        if (active) {
            finish();
            return;
        }
        if (activity.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, REQUEST);
            return;
        }
        typed = alreadyTyped.trim();
        round++;
        wave.clear();
        time.setText("0:00");
        done.setEnabled(true);
        show(true);
        if (voiceoWrites(activity)) record();
        else listen();
    }

    /* ----- with Voiceo: Eddie records, Voiceo writes ----- */

    private void record() {
        middle.setVisibility(View.GONE);
        wave.setVisibility(View.VISIBLE);
        time.setVisibility(View.VISIBLE);
        int size = Math.max(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), RATE / 5);
        AudioRecord mic;
        try {
            mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, size * 2);
            mic.startRecording();
        } catch (SecurityException | IllegalArgumentException | IllegalStateException e) {
            show(false);
            result.error("Das Mikrofon ist gerade nicht verfügbar.");
            return;
        }
        ByteArrayOutputStream sound = new ByteArrayOutputStream();
        recorder = mic;
        pcm = sound;
        started = SystemClock.elapsedRealtime();
        int mine = round;
        reading = new Thread(() -> {
            byte[] block = new byte[RATE / 14 * 2]; // about 70 ms
            while (recorder == mic) {
                int read = mic.read(block, 0, block.length);
                if (read <= 0) break;
                sound.write(block, 0, read);
                double sum = 0;
                for (int i = 0; i + 1 < read; i += 2) {
                    short s = (short) ((block[i] & 0xff) | block[i + 1] << 8);
                    sum += (double) s * s;
                }
                float level = (float) Math.min(1, Math.sqrt(Math.sqrt(sum / Math.max(1, read / 2)) / 32768) * 2.2);
                main.post(() -> {
                    if (mine != round || recorder != mic) return;
                    wave.add(level);
                    long seconds = (SystemClock.elapsedRealtime() - started) / 1000;
                    time.setText(seconds / 60 + ":" + (seconds % 60 < 10 ? "0" : "") + seconds % 60);
                    if (seconds >= LIMIT_SECONDS) finish();
                });
            }
        }, "eddie-dictation");
        reading.start();
    }

    /** Stops the microphone and waits for the last block. */
    private void stopRecording() {
        AudioRecord mic = recorder;
        if (mic == null) return;
        recorder = null;
        try {
            mic.stop();
            if (reading != null) reading.join(500);
        } catch (IllegalStateException | InterruptedException ignored) {
        }
        mic.release();
    }

    private static void wav(OutputStream out, byte[] data) throws IOException {
        ByteBuffer head = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
        head.put("RIFF".getBytes("US-ASCII")).putInt(36 + data.length).put("WAVEfmt ".getBytes("US-ASCII"))
                .putInt(16).putShort((short) 1).putShort((short) 1).putInt(RATE).putInt(RATE * 2)
                .putShort((short) 2).putShort((short) 16).put("data".getBytes("US-ASCII")).putInt(data.length);
        out.write(head.array());
        out.write(data);
    }

    private void write() {
        stopRecording();
        byte[] sound = pcm.toByteArray();
        pcm = null;
        wave.setVisibility(View.GONE);
        time.setVisibility(View.GONE);
        middle.setText("wird geschrieben …");
        middle.setVisibility(View.VISIBLE);
        done.setEnabled(false);
        int mine = round;
        Context context = activity.getApplicationContext();
        new Thread(() -> {
            File file = new File(context.getCacheDir(), "dictation.wav");
            String text = null, error = "Voiceo konnte das nicht abschreiben.";
            try {
                try (OutputStream out = new FileOutputStream(file)) {
                    wav(out, sound);
                }
                try (ParcelFileDescriptor audio = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)) {
                    Bundle extras = new Bundle();
                    extras.putParcelable("audio", audio);
                    Bundle answer = context.getContentResolver().call(VOICEO, "transcribe", null, extras);
                    if (answer != null && answer.getBoolean("ok")) text = answer.getString("text", "");
                    else if (answer != null && answer.getString("error") != null) error = answer.getString("error");
                }
            } catch (IOException | RuntimeException e) {
                android.util.Log.w("eddie", "Diktat: " + e.getMessage());
            } finally {
                file.delete();
            }
            String words = text, failed = error;
            main.post(() -> {
                if (mine != round) return;
                show(false);
                if (words == null) result.error(failed);
                else if (!words.isEmpty()) result.text(after(words));
            });
        }, "eddie-transcribe").start();
    }

    /* ----- without: the phone's recognition ----- */

    private void listen() {
        wave.setVisibility(View.GONE);
        time.setVisibility(View.GONE);
        middle.setText("Ich höre zu …");
        middle.setVisibility(View.VISIBLE);
        int mine = round;
        listener = new Voice.Listener() {
            @Override
            public void onPartial(String text) {
                if (mine == round && !text.isEmpty()) middle.setText(text);
            }

            @Override
            public void onFinal(String text) {
                if (mine != round) return;
                show(false);
                if (!text.isEmpty()) result.text(after(text));
            }

            @Override
            public void onEnd(String message) {
                if (mine != round) return;
                show(false);
                if (message != null) result.error(message);
            }
        };
        String error = Voice.listen(activity, listener);
        if (error != null) {
            show(false);
            result.error(error);
        }
    }

    /* ----- both ----- */

    void finish() {
        if (!active) return;
        if (recorder != null) write();
        else if (pcm == null && listener != null) Voice.finishListening();
    }

    void cancel() {
        if (!active) return;
        round++;
        if (recorder != null) {
            stopRecording();
            pcm = null;
        } else if (listener != null) {
            Voice.cancel(listener);
        }
        show(false);
    }

    void release() {
        cancel();
    }

    /** The level over the last seconds, newest on the right. */
    private static final class Wave extends View {
        private final float[] levels = new float[64];
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private int at;

        Wave(Context c) {
            super(c);
            paint.setColor(Ui.ACCENT);
            paint.setStrokeCap(Paint.Cap.ROUND);
        }

        void add(float level) {
            levels[at = (at + 1) % levels.length] = level;
            invalidate();
        }

        void clear() {
            java.util.Arrays.fill(levels, 0);
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float step = Ui.dp(getContext(), 5), width = Ui.dp(getContext(), 3), middle = getHeight() / 2f;
            paint.setStrokeWidth(width);
            int count = Math.min(levels.length, (int) (getWidth() / step));
            for (int i = 0; i < count; i++) {
                float level = levels[(at - i + levels.length) % levels.length];
                float half = width / 4 + level * (getHeight() - width) / 2f;
                float x = getWidth() - width - i * step;
                canvas.drawLine(x, middle - half, x, middle + half, paint);
            }
        }
    }
}
