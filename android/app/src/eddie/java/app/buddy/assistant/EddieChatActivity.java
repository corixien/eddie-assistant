package app.buddy.assistant;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.InputMethodManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * The app's screen: the chat with Eddie on the server, and under it a bar to everything else (today, brain, remote
 * control and more), which are the PC app's views in a page. "Lokal Claude" opens the agent on this phone.
 */
public final class EddieChatActivity extends Activity implements EddieLink.Listener, EddieWeb.Host {
    static final String EXTRA_TALK = "talk", EXTRA_TEXT = "text", EXTRA_IMAGE = "image", EXTRA_VIA = "via";
    private static final int PICK = 7;

    /** A cropped picture from EddieCropActivity, waiting for this screen. Set only from inside the app. */
    private static String handImage, handText, handVia;
    private static boolean handSend;

    static void handOver(String image, String text, String via, boolean send) {
        handImage = image;
        handText = text;
        handVia = via;
        handSend = send;
    }

    private void takeHanded() {
        if (handImage == null) return;
        select(CHAT);
        attach(handImage);
        if (handText != null && !handText.isEmpty()) input.setText(handText);
        via = handVia == null ? "screen" : handVia;
        boolean now = handSend;
        handImage = handText = handVia = null;
        handSend = false;
        if (now) send();
    }

    private EddieFigure figure;
    private TextView status, streamingView, activityView;
    private LinearLayout messages, approvals, attachment;
    private ScrollView scroll;
    private EditText input;
    private ImageButton mic;
    private EddieVoice voice;
    private final Set<Integer> shownIds = new HashSet<>();
    private final Map<String, View> questions = new LinkedHashMap<>();
    private StringBuilder streaming = new StringBuilder();
    private boolean busy, byVoice;
    private String image, via = "text";
    /** The server and pairing the shown messages came from: after pairing anew their ids start over. */
    private String loadedFrom = "";

    private static final String CHAT = "chat";
    private static final String[][] TABS = {{CHAT, "Chat"}, {"today", "Heute"}, {"brain", "Gehirn"}, {"remote", "Remote"}, {"more", "Mehr"}};
    private static final int[] TAB_ICONS = {R.drawable.ms_forum, R.drawable.ms_schedule, R.drawable.ms_memory, R.drawable.ms_devices, R.drawable.ic_eddie_grid};
    private final ImageView[] tabIcons = new ImageView[TABS.length];
    private final TextView[] tabLabels = new TextView[TABS.length];
    private FrameLayout pages;
    private LinearLayout chatPage, bar;
    private View barLine;
    private EddieWeb web;
    private String tab = CHAT;
    private boolean resumed, full;
    private OnBackInvokedCallback back;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Theme.apply(this);
        build();
        EddieLink.get().listen(this);
        EddieService.start(this);
        take(getIntent());
    }

    private void build() {
        LinearLayout root = Ui.column(this);

        LinearLayout head = Ui.row(this);
        head.setPadding(Ui.dp(this, 14), Ui.dp(this, 8), Ui.dp(this, 6), Ui.dp(this, 8));
        figure = new EddieFigure(this);
        head.addView(figure, new LinearLayout.LayoutParams(Ui.dp(this, 36), Ui.dp(this, 36)));
        LinearLayout names = Ui.column(this);
        names.addView(Ui.title(this, "Eddie", 18));
        status = Ui.text(this, "", 12, Ui.MUTED);
        names.addView(status);
        head.addView(names, EddieViews.margins(this, Ui.weight1(), 10, 0, 0, 0));
        Button local = Ui.button(this, "Lokal Claude", false);
        local.setTextSize(13);
        local.setMinHeight(Ui.dp(this, 32));
        local.setMinimumHeight(Ui.dp(this, 32));
        local.setPadding(Ui.dp(this, 12), 0, Ui.dp(this, 12), 0);
        local.setOnClickListener(v -> startActivity(new Intent(this, MainActivity.class)));
        head.addView(local);
        ImageButton setup = Ui.iconButton(this, R.drawable.ms_tune, "Einstellungen");
        setup.setOnClickListener(v -> startActivity(new Intent(this, EddiePairActivity.class)));
        head.addView(setup);
        root.addView(head, Ui.full());

        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        messages = Ui.column(this);
        messages.setPadding(Ui.dp(this, 14), Ui.dp(this, 8), Ui.dp(this, 14), Ui.dp(this, 8));
        messages.setGravity(Gravity.BOTTOM);
        scroll.addView(messages);
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        approvals = Ui.column(this);
        approvals.setPadding(Ui.dp(this, 14), 0, Ui.dp(this, 14), 0);
        root.addView(approvals, Ui.full());

        attachment = Ui.row(this);
        attachment.setPadding(Ui.dp(this, 18), Ui.dp(this, 4), Ui.dp(this, 14), 0);
        attachment.setVisibility(View.GONE);
        root.addView(attachment, Ui.full());

        // one surface for everything, like the PC: only its border answers to focus
        LinearLayout composer = Ui.row(this);
        composer.setBackground(Ui.outlined(this, Ui.CARD, 26, Ui.OUTLINE, 1));
        composer.setPadding(Ui.dp(this, 8), Ui.dp(this, 4), Ui.dp(this, 5), Ui.dp(this, 4));
        input = new EditText(this);
        input.setHint("Nachricht an Eddie");
        input.setBackground(null);
        input.setTextColor(Ui.TEXT);
        input.setHintTextColor(Ui.MUTED);
        input.setTextSize(16);
        input.setMaxLines(6);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setOnFocusChangeListener((v, focused) -> composer.setBackground(Ui.outlined(this, Ui.CARD, 26,
                focused ? Theme.withAlpha(Ui.ACCENT, 0xA6) : Ui.OUTLINE, 1)));
        composer.addView(input, Ui.weight1());
        ImageButton picture = Ui.iconButton(this, R.drawable.ms_image, "Bild anhängen");
        picture.setOnClickListener(v -> startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).setType("image/*")
                .addCategory(Intent.CATEGORY_OPENABLE), PICK));
        composer.addView(picture);
        mic = Ui.iconButton(this, R.drawable.ms_mic, "Diktieren");
        mic.setOnClickListener(v -> voice.start(input.getText().toString()));
        composer.addView(mic);
        ImageButton send = Ui.iconButton(this, R.drawable.ms_arrow_upward, "Senden", Ui.ON_ACCENT);
        send.setBackground(Ui.rounded(this, Ui.ACCENT, 22));
        send.setOnClickListener(v -> send());
        composer.addView(send, new LinearLayout.LayoutParams(Ui.dp(this, 44), Ui.dp(this, 44)));
        root.addView(composer, EddieViews.margins(this, Ui.full(), 10, 6, 10, 10));
        // dictating happens in the app: while it runs, its bar takes the field's place
        voice = new EddieVoice(this, new EddieVoice.Result() {
            @Override
            public void text(String text) {
                input.setText(text);
                input.setSelection(input.length());
                byVoice = true;
            }

            @Override
            public void active(boolean on) {
                composer.setVisibility(on ? View.GONE : View.VISIBLE);
                figure.mood(on ? EddieFigure.LISTENING : busy ? EddieFigure.THINKING : mood());
            }

            @Override
            public void error(String message) {
                Toast.makeText(EddieChatActivity.this, message, Toast.LENGTH_LONG).show();
            }
        });
        root.addView(voice.bar(), EddieViews.margins(this, Ui.full(), 10, 6, 10, 10));
        chatPage = root;

        LinearLayout screen = Ui.column(this);
        screen.setBackgroundColor(Ui.BG);
        pages = new FrameLayout(this);
        pages.addView(chatPage, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        screen.addView(pages, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        barLine = new View(this);
        barLine.setBackgroundColor(Ui.OUTLINE);
        screen.addView(barLine, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 1));
        bar = tabBar();
        screen.addView(bar, Ui.full());
        // clear of the system bars and the keyboard; with the keyboard up the bar makes room
        screen.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets edges = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
            v.setPadding(edges.left, edges.top, edges.right, edges.bottom);
            int shown = full || insets.isVisible(WindowInsets.Type.ime()) ? View.GONE : View.VISIBLE;
            bar.setVisibility(shown);
            barLine.setVisibility(shown);
            return insets;
        });
        setContentView(screen);
        paintTabs(tab);
    }

    private LinearLayout tabBar() {
        LinearLayout row = Ui.row(this);
        row.setPadding(Ui.dp(this, 4), Ui.dp(this, 6), Ui.dp(this, 4), Ui.dp(this, 4));
        for (int i = 0; i < TABS.length; i++) {
            String id = TABS[i][0];
            LinearLayout item = Ui.column(this);
            item.setGravity(Gravity.CENTER_HORIZONTAL);
            item.setContentDescription(TABS[i][1]);
            item.setOnClickListener(v -> select(id));
            tabIcons[i] = new ImageView(this);
            tabIcons[i].setImageResource(TAB_ICONS[i]);
            tabIcons[i].setScaleType(ImageView.ScaleType.CENTER);
            item.addView(tabIcons[i], new LinearLayout.LayoutParams(Ui.dp(this, 56), Ui.dp(this, 30)));
            tabLabels[i] = Ui.text(this, TABS[i][1], 11, Ui.MUTED);
            tabLabels[i].setGravity(Gravity.CENTER_HORIZONTAL);
            item.addView(tabLabels[i], Ui.wrap());
            row.addView(item, Ui.weight1());
        }
        return row;
    }

    /** Everything that is not one of the bar's own views belongs to "Mehr". */
    private void paintTabs(String view) {
        int chosen = TABS.length - 1;
        for (int i = 0; i < TABS.length; i++) if (TABS[i][0].equals(view)) chosen = i;
        for (int i = 0; i < TABS.length; i++) {
            boolean on = i == chosen;
            tabIcons[i].setBackground(on ? Ui.rounded(this, Theme.withAlpha(Ui.ACCENT, 0x33), 15) : null);
            tabIcons[i].setImageTintList(android.content.res.ColorStateList.valueOf(on ? Ui.ACCENT_TEXT : Ui.MUTED));
            tabLabels[i].setTextColor(on ? Ui.TEXT : Ui.MUTED);
        }
    }

    /** Browser and remote control can take the whole screen: no bar, no system bars, turned sideways if wanted. */
    @Override
    public void fullscreen(boolean on, boolean landscape) {
        full = on;
        bar.setVisibility(on ? View.GONE : View.VISIBLE);
        barLine.setVisibility(on ? View.GONE : View.VISIBLE);
        android.view.WindowInsetsController system = getWindow().getInsetsController();
        if (system != null) {
            system.setSystemBarsBehavior(android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            if (on) system.hide(WindowInsets.Type.systemBars());
            else system.show(WindowInsets.Type.systemBars());
        }
        setRequestedOrientation(on && landscape ? android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        if (on) getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private void select(String next) {
        if (full && !next.equals(tab)) fullscreen(false, false);
        if (!next.equals(CHAT) && !EddiePrefs.paired(this)) {
            startActivity(new Intent(this, EddiePairActivity.class));
            return;
        }
        tab = next;
        if (!next.equals(CHAT)) {
            InputMethodManager keyboard = getSystemService(InputMethodManager.class);
            keyboard.hideSoftInputFromWindow(pages.getWindowToken(), 0);
            if (web == null) {
                web = new EddieWeb(this, this, next);
                pages.addView(web.view(), new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            } else {
                web.show(next);
            }
        }
        chatPage.setVisibility(next.equals(CHAT) ? View.VISIBLE : View.GONE);
        if (web != null) web.view().setVisibility(next.equals(CHAT) ? View.GONE : View.VISIBLE);
        EddieService.chatVisible = resumed && next.equals(CHAT);
        paintTabs(next);
        catchBack(!next.equals(CHAT));
    }

    @Override
    public void viewShown(String view) {
        if (!tab.equals(CHAT)) {
            tab = view;
            paintTabs(view);
        }
    }

    @Override
    public void openChat() {
        select(CHAT);
    }

    /** Back: from a page under "Mehr" to "Mehr", from any other view to the chat. */
    private void goBack() {
        if (full && web != null) {
            web.exitFullscreen();
            fullscreen(false, false);
            return;
        }
        String shown = web == null ? CHAT : web.shown();
        if (shown.equals("browser") || shown.equals("sources") || shown.equals("settings") || shown.equals("logs")) select("more");
        else select(CHAT);
    }

    private void catchBack(boolean on) {
        if (android.os.Build.VERSION.SDK_INT < 33 || on == (back != null)) return;
        if (on) {
            back = this::goBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back);
        } else {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(back);
            back = null;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (tab.equals(CHAT)) super.onBackPressed();
        else goBack();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        select(CHAT);
        take(intent);
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK || result != RESULT_OK || data == null || data.getData() == null) return;
        android.net.Uri uri = data.getData();
        String text = input.getText().toString();
        new Thread(() -> {
            try {
                android.graphics.Bitmap bitmap = android.graphics.ImageDecoder.decodeBitmap(
                        android.graphics.ImageDecoder.createSource(getContentResolver(), uri), (decoder, info, source) -> {
                            int width = info.getSize().getWidth(), height = info.getSize().getHeight();
                            float scale = Math.min(1f, 2400f / Math.max(width, height));
                            decoder.setTargetSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
                            decoder.setAllocator(android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE);
                        });
                EddieCropActivity.open(this, bitmap, "share", text);
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, "Das Bild lässt sich nicht lesen", Toast.LENGTH_LONG).show());
            }
        }, "eddie-pick").start();
    }

    private void take(Intent intent) {
        // something to say, show or hear belongs in the chat
        if (intent.hasExtra(EXTRA_TEXT) || intent.hasExtra(EXTRA_IMAGE) || intent.hasExtra(EXTRA_TALK)) select(CHAT);
        String text = intent.getStringExtra(EXTRA_TEXT);
        if (text != null) input.setText(text);
        String next = intent.getStringExtra(EXTRA_IMAGE);
        if (next != null) attach(next);
        if (intent.getStringExtra(EXTRA_VIA) != null) via = intent.getStringExtra(EXTRA_VIA);
        if (intent.getBooleanExtra(EXTRA_TALK, false)) {
            input.post(() -> voice.start(input.getText().toString()));
        }
        intent.removeExtra(EXTRA_TALK);
        intent.removeExtra(EXTRA_IMAGE);
        intent.removeExtra(EXTRA_TEXT);
    }

    private void attach(String base64) {
        image = base64;
        attachment.removeAllViews();
        byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
        android.widget.ImageView preview = new android.widget.ImageView(this);
        preview.setImageBitmap(android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length));
        preview.setAdjustViewBounds(true);
        attachment.addView(preview, new LinearLayout.LayoutParams(Ui.dp(this, 64), Ui.dp(this, 96)));
        Button remove = Ui.button(this, "Bild entfernen", false);
        remove.setOnClickListener(v -> {
            image = null;
            attachment.setVisibility(View.GONE);
        });
        attachment.addView(remove, EddieViews.margins(this, Ui.wrap(), 10, 0, 0, 0));
        attachment.setVisibility(View.VISIBLE);
    }

    private int mood() {
        return EddieLink.get().state() == EddieLink.ONLINE ? EddieFigure.IDLE : EddieFigure.ASLEEP;
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        takeHanded();
        // the task switcher shows him as he looks now, too
        setTaskDescription(new android.app.ActivityManager.TaskDescription("Eddie", EddieFigure.picture(this, 192, null, 0, 0, false)));
        EddieService.chatVisible = tab.equals(CHAT);
        EddieService.start(this);
        if (EddieEdge.dismissed) {
            EddieEdge.dismissed = false;
            EddieEdge.refresh(this);
        }
        onState(EddieLink.get().state());
        if (EddieLink.get().state() == EddieLink.ONLINE) load();
    }

    @Override
    protected void onPause() {
        resumed = false;
        EddieService.chatVisible = false;
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        EddieLink.get().unlisten(this);
        voice.release();
        if (web != null) web.destroy();
        super.onDestroy();
    }

    @Override
    public void onState(int state) {
        figure.mood(busy ? EddieFigure.THINKING : mood());
        if (!EddiePrefs.paired(this)) {
            status.setText("Noch nicht verbunden: Einstellungen öffnen");
        } else {
            status.setText(state == EddieLink.ONLINE ? "Verbunden" : state == EddieLink.REJECTED ? "In den Einstellungen neu koppeln" : "Verbinde …");
        }
        if (state == EddieLink.ONLINE) load();
    }

    private void load() {
        String server = EddiePrefs.url(this) + " " + EddiePrefs.sp(this).getString("token", "");
        if (!server.equals(loadedFrom)) {
            loadedFrom = server;
            shownIds.clear();
            messages.removeAllViews();
            streaming = new StringBuilder();
            streamingView = null;
            activityView = null;
        }
        try {
            EddieLink.get().call("chat.history", new JSONObject().put("limit", 80), (result, error) -> {
                if (!(result instanceof JSONArray)) return;
                JSONArray list = (JSONArray) result;
                for (int i = 0; i < list.length(); i++) add(list.optJSONObject(i), false);
                bottom();
            });
        } catch (JSONException ignored) {
        }
        EddieLink.get().call("today.get", null, (result, error) -> {
            if (!(result instanceof JSONObject)) return;
            JSONArray list = ((JSONObject) result).optJSONArray("approvals");
            approvals.removeAllViews();
            questions.clear();
            for (int i = 0; list != null && i < list.length(); i++) ask(list.optJSONObject(i));
            JSONArray calls = ((JSONObject) result).optJSONArray("calls");
            for (int i = 0; calls != null && i < calls.length(); i++) offer(calls.optJSONObject(i));
        });
    }

    private void add(JSONObject m, boolean fresh) {
        if (m == null || !shownIds.add(m.optInt("id"))) return;
        String role = m.optString("role"), text = m.optString("text");
        removeTail();
        messages.addView(bubble(role, text), bubbleParams(role));
        addTail();
    }

    private TextView bubble(String role, String text) {
        TextView t = Ui.text(this, "", 15, "system".equals(role) ? 0xFFFFB454 : Ui.TEXT);
        t.setText("eddie".equals(role) ? Ui.markdown(text, null) : text);
        t.setTextIsSelectable(true);
        t.setBackground(Ui.rounded(this, "user".equals(role) ? Ui.USER : Ui.CARD, 18));
        t.setPadding(Ui.dp(this, 13), Ui.dp(this, 9), Ui.dp(this, 13), Ui.dp(this, 9));
        return t;
    }

    private LinearLayout.LayoutParams bubbleParams(String role) {
        LinearLayout.LayoutParams lp = Ui.wrap();
        lp.gravity = "user".equals(role) ? Gravity.END : Gravity.START;
        lp.topMargin = Ui.dp(this, 8);
        lp.setMarginStart("user".equals(role) ? Ui.dp(this, 48) : 0);
        lp.setMarginEnd("user".equals(role) ? 0 : Ui.dp(this, 32));
        return lp;
    }

    /** The answer being written and what Eddie is doing stay below the last message. */
    private void removeTail() {
        if (streamingView != null) messages.removeView(streamingView);
        if (activityView != null) messages.removeView(activityView);
    }

    private void addTail() {
        if (!busy) return;
        if (streaming.length() > 0) {
            if (streamingView == null) streamingView = bubble("eddie", "");
            streamingView.setText(streaming.toString());
            messages.addView(streamingView, bubbleParams("eddie"));
        }
        if (activityView == null) activityView = Ui.text(this, "denkt nach …", 13, Ui.MUTED);
        messages.addView(activityView, bubbleParams("eddie"));
    }

    private void bottom() {
        scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
    }

    private void ask(JSONObject a) {
        if (a == null || questions.containsKey(a.optString("id"))) return;
        String id = a.optString("id");
        View card = EddieViews.approval(this, a.optString("title"), a.optString("detail"), allow -> {
            try {
                EddieLink.get().call("approvals.answer", new JSONObject().put("id", id).put("allow", allow), null);
            } catch (JSONException ignored) {
            }
        });
        questions.put(id, card);
        approvals.addView(card, EddieViews.margins(this, Ui.full(), 0, 6, 0, 0));
    }

    /** A call that rang and wasn't taken stays here until it is. */
    private void offer(JSONObject call) {
        if (call == null) return;
        String state = call.optString("state"), key = "call:" + call.optInt("id");
        if (questions.containsKey(key) || !("ringing".equals(state) || "waiting".equals(state) || "missed".equals(state))) return;
        LinearLayout card = Ui.row(this);
        card.setBackground(Ui.outlined(this, Ui.CARD, 16, Theme.withAlpha(EddiePrefs.avatarColor(this), 0x66), 1));
        card.setPadding(Ui.dp(this, 14), Ui.dp(this, 10), Ui.dp(this, 10), Ui.dp(this, 10));
        card.addView(Ui.title(this, "Eddie hat angerufen", 15), Ui.weight1());
        Button take = Ui.button(this, "Annehmen", true);
        take.setOnClickListener(v -> {
            View shown = questions.remove(key);
            if (shown != null) approvals.removeView(shown);
            startActivity(new Intent(this, EddieCallActivity.class).setAction("accept")
                    .putExtra("id", call.optInt("id")).putExtra("text", call.optString("text")));
        });
        card.addView(take);
        questions.put(key, card);
        approvals.addView(card, EddieViews.margins(this, Ui.full(), 0, 6, 0, 0));
    }

    @Override
    public void onEvent(String name, Object data) {
        JSONObject d = data instanceof JSONObject ? (JSONObject) data : new JSONObject();
        switch (name) {
            case "chat.message":
                if (!"user".equals(d.optString("role"))) streaming = new StringBuilder();
                add(d, true);
                bottom();
                break;
            case "chat.delta":
                streaming.append(d.optString("text"));
                removeTail();
                addTail();
                bottom();
                break;
            case "chat.activity":
                if (activityView != null) activityView.setText(d.isNull("label") ? "denkt nach …" : d.optString("label") + " …");
                break;
            case "chat.busy":
                busy = d.optBoolean("busy");
                removeTail();
                if (!busy) {
                    streaming = new StringBuilder();
                    streamingView = null;
                    activityView = null;
                }
                addTail();
                figure.mood(busy ? EddieFigure.THINKING : mood());
                bottom();
                break;
            case "approval.new":
                ask(d);
                break;
            case "call.stop":
            case "changed":
                if ("call.stop".equals(name) || "today".equals(d.optString("what"))) load();
                break;
            case "approval.resolved": {
                View card = questions.remove(d.optString("id"));
                if (card != null) approvals.removeView(card);
                break;
            }
            default:
        }
    }

    private void send() {
        String text = input.getText().toString().trim();
        if (text.isEmpty() && image == null) return;
        if (!EddiePrefs.paired(this)) {
            startActivity(new Intent(this, EddiePairActivity.class));
            return;
        }
        try {
            JSONObject p = new JSONObject().put("text", text.isEmpty() ? "Was siehst du hier?" : text)
                    .put("via", byVoice ? "voice" : via);
            if (image != null) p.put("images", new JSONArray().put(new JSONObject().put("data", image).put("mediaType", "image/jpeg")));
            String sentImage = image;
            EddieLink.get().call("chat.send", p, (result, error) -> {
                if (error != null) {
                    Toast.makeText(this, error, Toast.LENGTH_LONG).show();
                    input.setText(text);
                    if (sentImage != null) attach(sentImage);
                }
            });
            input.setText("");
            image = null;
            via = "text";
            byVoice = false;
            attachment.setVisibility(View.GONE);
        } catch (JSONException ignored) {
        }
    }

    /** eddie://pair links go on to the setup screen. */
    static boolean isPairLink(Uri uri) {
        return uri != null && "eddie".equals(uri.getScheme()) && "pair".equals(uri.getHost());
    }
}
