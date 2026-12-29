package app.buddy.assistant;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;

/**
 * "Fragen" by voice: a small sheet over what you were doing. The words are yours to check, then they open as a new chat
 * in the Claude app. Eddie keeps none of it. With {@link #EXTRA_OPEN} it only opens the new chat and is gone again (the
 * launcher shortcut).
 */
public final class EddieAskActivity extends Activity {
    static final String EXTRA_TALK = EddieChatActivity.EXTRA_TALK, EXTRA_OPEN = "open";

    private EditText input;
    private EddieVoice voice;
    private LinearLayout buttons;
    private boolean talkOnResume;

    static Intent talk(Context c) {
        return new Intent(c, EddieAskActivity.class).putExtra(EXTRA_TALK, true);
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (getIntent().getBooleanExtra(EXTRA_OPEN, false)) {
            EddieClaude.ask(this, "");
            finish();
            return;
        }
        Theme.load(this);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        build();
        talkOnResume = state == null && getIntent().getBooleanExtra(EXTRA_TALK, false);
    }

    private void build() {
        FrameLayout scrim = new FrameLayout(this);
        scrim.setBackgroundColor(0x99000000);
        scrim.setOnClickListener(v -> finish());

        LinearLayout sheet = Ui.column(this);
        GradientDrawable back = Ui.corners(this, Ui.BG, 24, 24, 0, 0);
        sheet.setBackground(back);
        sheet.setClickable(true); // a tap on the sheet stays on it

        LinearLayout head = Ui.row(this);
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.ms_ask);
        mark.setScaleType(ImageView.ScaleType.CENTER);
        mark.setImageTintList(ColorStateList.valueOf(0xFF2E90FF));
        mark.setBackground(Ui.rounded(this, 0x2E2E90FF, 12));
        head.addView(mark, new LinearLayout.LayoutParams(Ui.dp(this, 40), Ui.dp(this, 40)));
        head.addView(Ui.title(this, "Fragen", 18), EddieViews.margins(this, Ui.weight1(), 12, 0, 8, 0));
        ImageButton close = Ui.iconButton(this, R.drawable.ms_close, "Schließen");
        close.setOnClickListener(v -> finish());
        head.addView(close);
        sheet.addView(head, EddieViews.margins(this, Ui.full(), 16, 12, 4, 0));

        input = new EditText(this);
        input.setHint("Was willst du wissen?");
        input.setTextColor(Ui.TEXT);
        input.setHintTextColor(Ui.MUTED);
        input.setTextSize(16);
        input.setMinLines(2);
        input.setMaxLines(6);
        input.setGravity(Gravity.TOP);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setBackground(Ui.outlined(this, Ui.CARD, 16, Ui.OUTLINE, 1));
        input.setPadding(Ui.dp(this, 16), Ui.dp(this, 12), Ui.dp(this, 16), Ui.dp(this, 12));
        Ui.caret(input);
        sheet.addView(input, EddieViews.margins(this, Ui.full(), 16, 12, 16, 0));

        buttons = Ui.row(this);
        ImageButton mic = Ui.iconButton(this, R.drawable.ms_mic, "Diktieren");
        mic.setBackground(Ui.rounded(this, Ui.CARD, 24));
        buttons.addView(mic);
        buttons.addView(new View(this), new LinearLayout.LayoutParams(0, 1, 1)); // a plain view would take all the height
        Button go = Ui.button(this, "In Claude öffnen", true);
        go.setMinHeight(Ui.dp(this, 48));
        go.setMinimumHeight(Ui.dp(this, 48));
        go.setBackground(Ui.rounded(this, Ui.TEXT, 24));
        go.setPadding(Ui.dp(this, 20), 0, Ui.dp(this, 20), 0);
        go.setOnClickListener(v -> {
            if (EddieClaude.ask(this, input.getText().toString())) finish();
        });
        buttons.addView(go);
        sheet.addView(buttons, EddieViews.margins(this, Ui.full(), 16, 12, 16, 0));

        voice = new EddieVoice(this, new EddieVoice.Result() {
            @Override
            public void text(String text) {
                input.setText(text);
                input.setSelection(input.length());
            }

            @Override
            public void active(boolean on) {
                buttons.setVisibility(on ? View.GONE : View.VISIBLE);
            }

            @Override
            public void error(String message) {
                android.widget.Toast.makeText(EddieAskActivity.this, message, android.widget.Toast.LENGTH_LONG).show();
            }
        });
        mic.setOnClickListener(v -> voice.start(input.getText().toString()));
        sheet.addView(voice.bar(), EddieViews.margins(this, Ui.full(), 16, 12, 16, 0));

        android.widget.TextView note = Ui.text(this, "Neuer Chat in der Claude-App. Abschicken tust du dort.", 12, Ui.MUTED);
        note.setGravity(Gravity.CENTER_HORIZONTAL);
        sheet.addView(note, EddieViews.margins(this, Ui.full(), 16, 12, 16, 16));

        FrameLayout.LayoutParams bottom = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        scrim.addView(sheet, bottom);
        // the sheet's surface reaches under the navigation bar, its content stays above it and the keyboard
        scrim.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets edges = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
            v.setPadding(edges.left, edges.top, edges.right, 0);
            sheet.setPadding(0, 0, 0, edges.bottom);
            return insets;
        });
        setContentView(scrim);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (input == null) return;
        if (talkOnResume) {
            talkOnResume = false;
            input.post(() -> voice.start(input.getText().toString()));
        } else if (!voice.listening()) {
            input.requestFocus();
            input.postDelayed(() -> getSystemService(InputMethodManager.class).showSoftInput(input, 0), 150);
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request == EddieVoice.REQUEST && results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
            voice.start(input.getText().toString());
        }
    }

    @Override
    protected void onDestroy() {
        if (voice != null) voice.release();
        super.onDestroy();
    }
}
