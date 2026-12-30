package app.buddy.assistant;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.InputMethodManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import android.widget.Button;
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
 * control and more), which are the PC app's views in a page. The switch at the top puts Claude Code on this phone
 * ({@link EddieCode}) in the chat's place; header, switch and bar stay. "Fragen" goes to the Claude app.
 */
public final class EddieChatActivity extends Screen implements EddieLink.Listener, EddieWeb.Host, EddieComposer.Chat {
    static final String EXTRA_TALK = "talk", EXTRA_TEXT = "text";
    private static final String WAY = "way";

    /**
     * Opens the app with Claude Code in front: one of the engine's screen names, which only this app can start, so no
     * other app can put words before the agent on this phone.
     */
    static Intent code(android.content.Context c) {
        return new Intent(c, ChatActivity.class);
    }

    private EddieFigure figure;
    private TextView title, status, streamingView, activityView;
    private LinearLayout messages, approvals;
    private ScrollView scroll;
    private EddieComposer composer;
    private final Set<Integer> shownIds = new HashSet<>();
    private final Map<String, View> questions = new LinkedHashMap<>();
    private StringBuilder streaming = new StringBuilder();
    private boolean busy;
    /** What he is doing within the answer, and what he does beside the talk (a summary): both are shown. */
    private String doing, work;
    private View emptyView;
    private ImageButton setup;
    /** The server and pairing the shown messages came from: after pairing anew their ids start over. */
    private String loadedFrom = "";

    private static final String CHAT = "chat";
    private static final String[][] TABS = {{CHAT, "Chat"}, {"today", "Heute"}, {"sources", "Quellen"}, {"brain", "Gehirn"}, {"remote", "Remote"}, {"more", "Mehr"}};
    private static final int[] TAB_ICONS = {R.drawable.ms_forum, R.drawable.ms_schedule, R.drawable.ms_notifications, R.drawable.ms_memory, R.drawable.ms_devices, R.drawable.ic_eddie_grid};
    private final ImageView[] tabIcons = new ImageView[TABS.length];
    private final TextView[] tabLabels = new TextView[TABS.length];
    private FrameLayout pages;
    /** The latest summary's message, and under it what it proposes. */
    private View summaryBubble;
    private LinearLayout suggestions;
    private LinearLayout chatPage, bar;
    private View barLine;
    private EddieWeb web;
    private String tab = CHAT;
    private boolean resumed, full;
    private OnBackInvokedCallback back;

    /** The chat shown under the switch: Eddie's or Claude Code (EddieViews). */
    private int way = EddieViews.EDDIE;
    /** Built when first shown. */
    private EddieCode code;
    private LinearLayout ways, eddiePane;
    private FrameLayout chats;
    private View[] codeButtons;
    /** A page over the chat, above the bar: Claude Code's earlier chats. */
    private View page;
    /** Claude Code was chosen at the switch: "back" leads to Eddie again, not out of the app. */
    private boolean backToEddie;
    private boolean listening;
    private String eddieStatus = "";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        build();
        EddieLink.get().listen(this);
        EddieService.start(this);
        if (state == null) take(getIntent());
        else choose(state.getInt(WAY, EddieViews.EDDIE));
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putInt(WAY, way);
    }

    /** The engine is only Claude Code's business. */
    @Override
    boolean engine() {
        return way == EddieViews.CODE;
    }

    private void build() {
        LinearLayout root = Ui.column(this);

        LinearLayout head = Ui.row(this);
        head.setPadding(Ui.dp(this, 12), Ui.dp(this, 8), Ui.dp(this, 6), Ui.dp(this, 8));
        figure = new EddieFigure(this);
        head.addView(figure, new LinearLayout.LayoutParams(Ui.dp(this, 36), Ui.dp(this, 36)));
        LinearLayout names = Ui.column(this);
        title = Ui.single(Ui.title(this, "Eddie", 18));
        names.addView(title);
        status = Ui.single(Ui.text(this, "", 12, Ui.MUTED));
        names.addView(status);
        head.addView(names, EddieViews.margins(this, Ui.weight1(), 10, 0, 0, 0));
        ImageButton claude = Ui.iconButton(this, R.drawable.ms_open_in_new, "In Claude öffnen");
        claude.setOnClickListener(v -> code.toClaude());
        ImageButton past = Ui.iconButton(this, R.drawable.ms_history, "Verlauf");
        past.setOnClickListener(v -> code.history());
        ImageButton more = Ui.iconButton(this, R.drawable.ms_add, "Neuer Chat");
        more.setOnClickListener(v -> code.fresh());
        codeButtons = new View[]{claude, past, more};
        for (View button : codeButtons) {
            button.setVisibility(View.GONE);
            head.addView(button);
        }
        setup = Ui.iconButton(this, R.drawable.ms_tune, "Einstellungen");
        setup.setOnClickListener(v -> startActivity(new Intent(this, EddiePairActivity.class)));
        head.addView(setup);
        root.addView(head, Ui.full());
        ways = EddieViews.ways(this, next -> {
            backToEddie = next == EddieViews.CODE;
            choose(next);
        });
        root.addView(ways, EddieViews.margins(this, Ui.full(), 12, 0, 12, 8));
        eddiePane = Ui.column(this);

        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        messages = Ui.column(this);
        messages.setPadding(Ui.dp(this, 12), Ui.dp(this, 8), Ui.dp(this, 12), Ui.dp(this, 8));
        messages.setGravity(Gravity.BOTTOM);
        scroll.addView(messages);
        eddiePane.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        approvals = Ui.column(this);
        approvals.setPadding(Ui.dp(this, 12), 0, Ui.dp(this, 12), 0);
        eddiePane.addView(EddieViews.atMost(this, approvals, (int) (getResources().getDisplayMetrics().heightPixels * 0.3f)), Ui.full());

        composer = new EddieComposer(this, this, "Nachricht an Eddie", EddieViews.EDDIE);
        eddiePane.addView(composer.view(), Ui.full());
        chats = new FrameLayout(this);
        chats.addView(eddiePane, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(chats, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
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
            if (code != null) code.resized();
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

    /** Which chat stands under the switch. Only the chat and what the header says about it change. */
    private void choose(int next) {
        closePage();
        if (next == EddieViews.CODE && code == null) {
            code = new EddieCode(this);
            chats.addView(code.view(), new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        }
        if (next != way) {
            if (way == EddieViews.CODE && code != null) code.hush();
            else composer.hush();
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(chats.getWindowToken(), 0);
            way = next;
            EddieViews.paintWays(this, ways, way);
            if (way == EddieViews.CODE && resumed) wake();
        }
        sync();
    }

    /** Show what belongs to the chosen way, and tell each side whether it is in front. */
    private void sync() {
        boolean chat = tab.equals(CHAT), coding = way == EddieViews.CODE && code != null;
        eddiePane.setVisibility(coding ? View.GONE : View.VISIBLE);
        if (code != null) {
            code.view().setVisibility(coding ? View.VISIBLE : View.GONE);
            if (resumed && chat && coding) code.shown();
            else code.hidden();
        }
        EddieService.chatVisible = resumed && chat && !coding;
        paintHead();
        updateBack();
    }

    /** The header is the chosen chat's: its name, how it is doing, and Claude Code's own buttons. */
    void paintHead() {
        boolean coding = way == EddieViews.CODE && code != null;
        title.setText(coding ? "Claude Code" : "Eddie");
        status.setText(coding ? code.status() : eddieStatus);
        figure.mood(coding ? code.mood() : listening ? EddieFigure.LISTENING : busy || work != null ? EddieFigure.THINKING : mood());
        for (View button : codeButtons) button.setVisibility(coding ? View.VISIBLE : View.GONE);
        // four buttons would cut "Claude Code" off on a narrow phone; the settings are under "Mehr" too
        setup.setVisibility(coding ? View.GONE : View.VISIBLE);
    }

    void showPage(View next) {
        if (page != null) pages.removeView(page);
        page = next;
        pages.addView(page, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        chatPage.setVisibility(View.GONE);
        updateBack();
    }

    void closePage() {
        if (page == null) return;
        pages.removeView(page);
        page = null;
        chatPage.setVisibility(tab.equals(CHAT) ? View.VISIBLE : View.GONE);
        updateBack();
    }

    boolean hasPage() {
        return page != null;
    }

    private void select(String next) {
        closePage();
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
        if (web != null) {
            web.view().setVisibility(next.equals(CHAT) ? View.GONE : View.VISIBLE);
        }
        paintTabs(next);
        sync();
    }

    @Override
    public void viewShown(String view) {
        if (!tab.equals(CHAT)) {
            tab = view;
            paintTabs(view);
        }
    }

    @Override
    public void openChat(String words) {
        choose(EddieViews.EDDIE);
        select(CHAT);
        if (words != null) composer.setText(words);
    }

    @Override
    public void openCode() {
        backToEddie = true;
        choose(EddieViews.CODE);
        select(CHAT);
    }

    /** Back: from a page under "Mehr" to "Mehr", from any other view to the chat, from Claude Code to Eddie. */
    private void goBack() {
        if (full && web != null) {
            web.exitFullscreen();
            fullscreen(false, false);
            return;
        }
        if (tab.equals(CHAT)) {
            if (page != null) closePage();
            else {
                backToEddie = false;
                choose(EddieViews.EDDIE);
            }
            return;
        }
        if (web != null && web.back()) return;
        String shown = web == null ? CHAT : web.shown();
        if (shown.equals("settings") || shown.equals("logs")) select("more");
        else select(CHAT);
    }

    /** Whether "back" still has somewhere to go within the app. */
    private boolean goesBack() {
        return full || !tab.equals(CHAT) || page != null || (way == EddieViews.CODE && backToEddie);
    }

    private void updateBack() {
        catchBack(goesBack());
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
        if (goesBack()) goBack();
        else super.onBackPressed();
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
        if (way == EddieViews.CODE && code != null) code.onActivityResult(request, result, data);
        else composer.onActivityResult(request, result, data);
    }

    /** Claude Code is meant: opened under one of the engine's screen names (see {@link #code}, notifications). */
    private static boolean forCode(Intent intent) {
        android.content.ComponentName to = intent.getComponent();
        String name = to == null ? "" : to.getClassName();
        return name.endsWith(".MainActivity") || name.endsWith(".ChatActivity");
    }

    private void take(Intent intent) {
        if (forCode(intent)) {
            if (way != EddieViews.CODE) backToEddie = false;
            select(CHAT);
            choose(EddieViews.CODE);
            code.take(intent);
            return;
        }
        // its icon brings the app back as it was left; anything else that opens this screen is about Eddie
        if (!intent.hasCategory(Intent.CATEGORY_LAUNCHER)) choose(EddieViews.EDDIE);
        // something to say, show or hear belongs in the chat
        if (intent.hasExtra(EXTRA_TEXT) || intent.hasExtra(EXTRA_TALK) || EddieComposer.handed(EddieViews.EDDIE)) select(CHAT);
        String text = intent.getStringExtra(EXTRA_TEXT);
        if (text != null) composer.setText(text);
        if (intent.getBooleanExtra(EXTRA_TALK, false)) composer.talk();
        intent.removeExtra(EXTRA_TALK);
        intent.removeExtra(EXTRA_TEXT);
    }

    /* ----- what the input bar asks of this chat: pictures go along, everything else is uploaded first ----- */

    @Override
    public void prepare(EddieComposer.Item item, java.util.function.Consumer<String> say) throws Exception {
        if (item.kind.equals("image")) {
            if (item.data == null) item.data = EddieMedia.jpeg(EddieMedia.picture(this, item.uri, 1600));
            return;
        }
        say.accept("lädt hoch");
        item.id = EddieUpload.send(this, item.uri, item.name, share -> say.accept("lädt hoch " + share + " %"));
        if (item.kind.equals("video")) {
            item.frames = EddieMedia.frames(this, item.uri);
        }
        if (item.kind.equals("audio") || item.kind.equals("video")) {
            say.accept("wird abgeschrieben");
            item.transcript = EddieMedia.transcribe(this, item.uri);
        }
    }

    @Override
    public void send(String text, java.util.List<EddieComposer.Item> items, String via, Runnable restore) {
        if (!EddiePrefs.paired(this)) {
            restore.run();
            startActivity(new Intent(this, EddiePairActivity.class));
            return;
        }
        try {
            JSONArray images = new JSONArray(), files = new JSONArray();
            for (EddieComposer.Item item : items) {
                if (item.data != null) images.put(new JSONObject().put("data", item.data).put("mediaType", "image/jpeg"));
                if (item.frames != null) for (String frame : item.frames) images.put(new JSONObject().put("data", frame).put("mediaType", "image/jpeg"));
                if (item.id != null) files.put(new JSONObject().put("id", item.id).putOpt("transcript", item.transcript));
            }
            JSONObject p = new JSONObject().put("text", text.isEmpty() && files.length() == 0 ? "Was siehst du hier?" : text).put("via", via);
            if (images.length() > 0) p.put("images", images);
            if (files.length() > 0) p.put("files", files);
            EddieLink.get().call("chat.send", p, (result, error) -> {
                if (error == null) return;
                Toast.makeText(this, error, Toast.LENGTH_LONG).show();
                restore.run();
            });
        } catch (JSONException ignored) {
        }
    }

    @Override
    public void stop() {
        EddieLink.get().call("chat.stop", null, null);
    }

    @Override
    public void listening(boolean on) {
        listening = on;
        paintHead();
    }

    private int mood() {
        return EddieLink.get().state() == EddieLink.ONLINE ? EddieFigure.IDLE : EddieFigure.ASLEEP;
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (EddieComposer.handed(EddieViews.EDDIE)) {
            choose(EddieViews.EDDIE);
            select(CHAT);
            composer.takeHanded();
        }
        // the task switcher shows him as he looks now, too
        setTaskDescription(new android.app.ActivityManager.TaskDescription("Eddie", EddieFigure.picture(this, 192, null, 0, 0, false)));
        sync();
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
        sync();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        EddieLink.get().unlisten(this);
        composer.release();
        if (code != null) code.release();
        if (web != null) web.destroy();
        super.onDestroy();
    }

    @Override
    public void onState(int state) {
        if (!EddiePrefs.paired(this)) {
            eddieStatus = "Noch nicht verbunden: Einstellungen öffnen";
        } else {
            eddieStatus = state == EddieLink.ONLINE ? "Verbunden" : state == EddieLink.REJECTED ? "In den Einstellungen neu koppeln" : "Verbinde …";
        }
        paintHead();
        if (state == EddieLink.ONLINE) load();
    }

    private void load() {
        String server = EddiePrefs.url(this) + " " + EddiePrefs.sp(this).getString("token", "");
        if (!server.equals(loadedFrom)) {
            loadedFrom = server;
            shownIds.clear();
            messages.removeAllViews();
            summaryBubble = null;
            suggestions = null;
            streaming = new StringBuilder();
            streamingView = null;
            activityView = null;
            emptyView = null;
        }
        try {
            EddieLink.get().call("chat.history", new JSONObject().put("limit", 80), (result, error) -> {
                if (!(result instanceof JSONArray)) return;
                JSONArray list = (JSONArray) result;
                for (int i = 0; i < list.length(); i++) add(list.optJSONObject(i), false);
                if (shownIds.isEmpty()) showEmpty();
                bottom();
            });
        } catch (JSONException ignored) {
        }
        // whoever looks only now still sees that he is at work
        EddieLink.get().call("chat.state", null, (result, error) -> {
            if (!(result instanceof JSONObject)) return;
            JSONObject now = (JSONObject) result;
            removeTail();
            busy = now.optBoolean("busy");
            doing = now.isNull("activity") ? null : now.optString("activity");
            work = now.isNull("work") ? null : now.optString("work");
            streaming = new StringBuilder(now.optString("streaming"));
            composer.setBusy(busy);
            addTail();
            paintHead();
            bottom();
        });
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
        hideEmpty();
        removeTail();
        TextView bubble = bubble(role, text);
        messages.addView(bubble, bubbleParams(role));
        if ("summary".equals(m.optString("kind"))) {
            summaryBubble = bubble;
            suggest();
        }
        addTail();
    }

    /** One tap sends the order to Eddie; before sending or deleting anything he still asks. */
    private void suggest() {
        EddieLink.get().call("summary.get", null, (result, error) -> {
            if (suggestions != null) messages.removeView(suggestions);
            suggestions = null;
            if (!(result instanceof JSONObject) || summaryBubble == null || messages.indexOfChild(summaryBubble) < 0) return;
            JSONObject summary = ((JSONObject) result).optJSONObject("summary");
            JSONArray parts = summary == null ? null : summary.optJSONArray("parts");
            LinearLayout box = new LinearLayout(this);
            box.setOrientation(LinearLayout.VERTICAL);
            for (int i = 0; parts != null && i < parts.length(); i++) {
                JSONArray list = parts.optJSONObject(i).optJSONArray("suggestions");
                for (int k = 0; list != null && k < list.length(); k++) {
                    JSONObject s = list.optJSONObject(k);
                    boolean done = s.optBoolean("done");
                    Button b = Ui.button(this, (done ? "✓ " : "") + s.optString("label"), false);
                    b.setAllCaps(false);
                    // a long order wraps instead of being cut off
                    b.setSingleLine(false);
                    b.setMaxLines(3);
                    b.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
                    b.setEnabled(!done);
                    b.setAlpha(done ? 0.5f : 1f);
                    b.setOnClickListener(v -> {
                        b.setEnabled(false);
                        try {
                            EddieLink.get().call("summary.take", new JSONObject().put("id", s.optString("id")), (r, e) -> suggest());
                        } catch (JSONException ignored) {
                        }
                    });
                    box.addView(b, EddieViews.margins(this, Ui.wrap(), 0, 6, 0, 0));
                }
            }
            if (box.getChildCount() == 0) return;
            suggestions = box;
            messages.addView(box, messages.indexOfChild(summaryBubble) + 1, EddieViews.margins(this, Ui.wrap(), 0, 0, 32, 0));
            bottom();
        });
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
        if (!busy && work == null) return;
        hideEmpty();
        if (busy && streaming.length() > 0) {
            if (streamingView == null) streamingView = bubble("eddie", "");
            streamingView.setText(streaming.toString());
            messages.addView(streamingView, bubbleParams("eddie"));
        }
        if (activityView == null) activityView = Ui.text(this, "", 13, Ui.MUTED);
        activityView.setText((doing != null ? doing : work != null ? work : "denkt nach") + " …");
        messages.addView(activityView, bubbleParams("eddie"));
    }

    /** Nothing said yet: what this chat is for, with something to tap (as in Claude Code's). */
    private void showEmpty() {
        if (emptyView != null || busy || work != null) return;
        LinearLayout box = Ui.column(this);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(0, 0, 0, Ui.dp(this, 24));
        TextView t = Ui.text(this, "Was steht an?", 15, Ui.MUTED);
        t.setGravity(Gravity.CENTER_HORIZONTAL);
        t.setPadding(0, 0, 0, Ui.dp(this, 8));
        box.addView(t);
        for (String example : new String[]{"Was ist heute wichtig?", "Erinnere mich um 18 Uhr an Latein", "Was weißt du über mich?"}) {
            Button chip = EddieViews.pill(this, example, false, 40);
            chip.setTextSize(13);
            chip.setOnClickListener(v -> composer.setText(example));
            box.addView(chip, Ui.wrap());
        }
        emptyView = box;
        messages.addView(box, Ui.full());
    }

    private void hideEmpty() {
        if (emptyView == null) return;
        messages.removeView(emptyView);
        emptyView = null;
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
                doing = d.isNull("label") ? null : d.optString("label");
                removeTail();
                addTail();
                break;
            case "chat.work":
                work = d.isNull("label") ? null : d.optString("label");
                removeTail();
                addTail();
                paintHead();
                bottom();
                break;
            case "chat.busy":
                busy = d.optBoolean("busy");
                composer.setBusy(busy);
                removeTail();
                if (!busy) {
                    doing = null;
                    streaming = new StringBuilder();
                    streamingView = null;
                }
                addTail();
                paintHead();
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

    /** eddie://pair links go on to the setup screen. */
    static boolean isPairLink(Uri uri) {
        return uri != null && "eddie".equals(uri.getScheme()) && "pair".equals(uri.getHost());
    }
}
