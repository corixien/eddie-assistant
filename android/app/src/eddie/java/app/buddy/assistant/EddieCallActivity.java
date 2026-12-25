package app.buddy.assistant;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

/** Eddie calls: accept and read what he says, then answer by voice (shown first, then sent) or by typing. */
public final class EddieCallActivity extends Activity {
    private static EddieCallActivity shown;

    private EddieFigure figure;
    private LinearLayout body;
    private TextView heading;
    private int id;
    private String message = "";
    private boolean accepted, byVoice;
    private EddieVoice voice;
    private EditText answer;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Theme.apply(this);
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        shown = this;

        LinearLayout root = EddieViews.screen(this);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        figure = new EddieFigure(this);
        figure.mood(EddieFigure.LISTENING);
        root.addView(figure, EddieViews.margins(this, new LinearLayout.LayoutParams(Ui.dp(this, 128), Ui.dp(this, 128)), 0, 56, 0, 16));
        heading = Ui.title(this, "Eddie ruft an", 24);
        heading.setGravity(Gravity.CENTER);
        root.addView(heading, Ui.full());
        ScrollView scroll = new ScrollView(this);
        body = Ui.column(this);
        body.setPadding(Ui.dp(this, 24), Ui.dp(this, 16), Ui.dp(this, 24), Ui.dp(this, 24));
        scroll.addView(body);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);
        take(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        take(intent);
    }

    private void take(Intent intent) {
        int next = intent.getIntExtra("id", 0);
        // another call rings while this one is being answered: keep what is being written, the other one rings again
        if (accepted && next != id && !"accept".equals(intent.getAction())) return;
        if (next != id) accepted = false;
        id = next;
        message = intent.getStringExtra("text") == null ? "" : intent.getStringExtra("text");
        if ("accept".equals(intent.getAction())) accept();
        else if (!accepted) ringing();
    }

    private void ringing() {
        heading.setText("Eddie ruft an");
        body.removeAllViews();
        LinearLayout row = Ui.row(this);
        row.setGravity(Gravity.CENTER);
        Button decline = Ui.button(this, "Ablehnen", false), take = Ui.button(this, "Annehmen", false);
        decline.setBackground(Ui.rounded(this, 0xFFE5484D, 28));
        take.setBackground(Ui.rounded(this, 0xFF30A46C, 28));
        decline.setTextColor(0xFFFFFFFF);
        take.setTextColor(0xFFFFFFFF);
        decline.setOnClickListener(v -> {
            send("calls.decline", null);
            EddieService.stopRinging(this);
            finish();
        });
        take.setOnClickListener(v -> accept());
        row.addView(decline, new LinearLayout.LayoutParams(0, Ui.dp(this, 56), 1));
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0, Ui.dp(this, 56), 1);
        tp.setMarginStart(Ui.dp(this, 16));
        row.addView(take, tp);
        body.addView(row, EddieViews.margins(this, Ui.full(), 0, 40, 0, 0));
    }

    private void accept() {
        accepted = true;
        EddieService.stopRinging(this);
        send("calls.accept", null);
        figure.mood(EddieFigure.IDLE);
        heading.setText("Eddie");
        body.removeAllViews();

        TextView text = Ui.text(this, message, 19, Ui.TEXT);
        text.setTextIsSelectable(true);
        text.setBackground(Ui.rounded(this, Ui.CARD, 20));
        text.setPadding(Ui.dp(this, 18), Ui.dp(this, 16), Ui.dp(this, 18), Ui.dp(this, 16));
        body.addView(text, Ui.full());

        answer = new EditText(this);
        answer.setHint("Antwort");
        answer.setTextColor(Ui.TEXT);
        answer.setHintTextColor(Ui.MUTED);
        answer.setTextSize(16);
        answer.setBackground(Ui.outlined(this, Ui.CARD, 16, Ui.OUTLINE, 1));
        answer.setPadding(Ui.dp(this, 14), Ui.dp(this, 12), Ui.dp(this, 14), Ui.dp(this, 12));
        LinearLayout writing = Ui.row(this); // send stays beside the field, above the keyboard
        writing.addView(answer, Ui.weight1());
        android.widget.ImageButton reply = Ui.iconButton(this, R.drawable.ms_arrow_upward, "Senden", Ui.ACCENT_TEXT);
        writing.addView(reply);
        body.addView(writing, EddieViews.margins(this, Ui.full(), 0, 16, 0, 0));

        voice = new EddieVoice(this, new EddieVoice.Result() {
            @Override
            public void text(String t, boolean done) {
                if (t != null && !t.isEmpty()) {
                    answer.setText(t);
                    answer.setSelection(answer.length());
                    byVoice = true;
                }
                if (done) figure.mood(EddieFigure.IDLE);
            }

            @Override
            public void error(String m) {
                figure.mood(EddieFigure.IDLE);
                Toast.makeText(EddieCallActivity.this, m, Toast.LENGTH_LONG).show();
            }
        });

        Button speak = Ui.button(this, "Per Sprache antworten", true);
        speak.setOnClickListener(v -> {
            figure.mood(EddieFigure.LISTENING);
            voice.start(answer.getText().toString());
        });
        body.addView(speak, EddieViews.margins(this, Ui.full(), 0, 12, 0, 0));

        reply.setOnClickListener(v -> {
            String said = answer.getText().toString().trim();
            if (said.isEmpty()) return;
            send("calls.reply", said);
            Toast.makeText(this, "Gesendet", Toast.LENGTH_SHORT).show();
            finish();
        });

        LinearLayout more = Ui.row(this);
        Button read = Ui.button(this, "Vorlesen", false), close = Ui.button(this, "Fertig", false);
        read.setOnClickListener(v -> EddieVoice.speak(this, message));
        close.setOnClickListener(v -> finish());
        more.addView(read, Ui.weight1());
        LinearLayout.LayoutParams cp = Ui.weight1();
        cp.setMarginStart(Ui.dp(this, 8));
        more.addView(close, cp);
        body.addView(more, EddieViews.margins(this, Ui.full(), 0, 8, 0, 0));
    }

    private void send(String method, String text) {
        try {
            JSONObject p = new JSONObject().put("id", id);
            if (text != null) p.put("text", text).put("via", byVoice ? "voice" : "text");
            android.content.Context app = getApplicationContext();
            EddieLink.get().call(method, p, (result, error) -> {
                if (error != null) Toast.makeText(app, error, Toast.LENGTH_LONG).show();
            });
        } catch (JSONException ignored) {
        }
    }

    /** The server stopped ringing (no one answered, or another device did). */
    static void stopped(int callId) {
        EddieCallActivity a = shown;
        if (a != null && a.id == callId && !a.accepted) a.finish();
    }

    @Override
    protected void onActivityResult(int request, int code, Intent data) {
        if (voice != null && voice.onResult(request, code, data)) return;
        super.onActivityResult(request, code, data);
    }

    @Override
    protected void onDestroy() {
        if (shown == this) shown = null;
        if (voice != null) voice.release();
        EddieVoice.stopSpeaking();
        super.onDestroy();
    }
}
