package app.buddy.assistant;

import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * "Claude Code": the agent on this phone (Claude Code in the app's own Linux, on Buddy's engine), as a plain chat in
 * Eddie's style. Only what a chat needs: the messages and steps, the questions before something is done, stop, earlier
 * chats and a new one. Everything else of Buddy's interface is gone.
 */
public final class EddieLocalActivity extends Screen implements ChatHub.Listener, Account.Listener, EddieComposer.Chat {
    private static final String AGENT = "claude", CHAT = "localChat";
    /** Messages shown at first; "Frühere anzeigen" adds as many again. */
    private static final int PAGE = 60;

    /** A message's view, and what it was drawn from: drawn again only when that changes. */
    private static final class Shown {
        View view;
        int stamp;
    }

    private ChatHub hub;
    private Sessions.Session ses;
    private LinearLayout messages, approval, setup;
    private ScrollView scroll;
    private LinearLayout root;
    /** "Verlauf" is a page of its own; non-null while it is shown */
    private View past;
    private android.window.OnBackInvokedCallback backCall;
    private TextView status;
    private EddieFigure figure;
    private EddieComposer composer;
    private final Map<Sessions.Msg, Shown> shown = new IdentityHashMap<>();
    /** The first step of each run of steps the user unfolded. */
    private final Set<Sessions.Msg> unfolded = Collections.newSetFromMap(new IdentityHashMap<>());
    private int limit = PAGE;
    private boolean following = true, resumed, listening, drawing, replacing;
    private String asked, setupShown;
    private Cards.Card askedCard;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        hub = ChatHub.get(this);
        if (!Prefs.onboarded(this)) Prefs.setOnboarded(this, true); // Buddy's first-run guide is gone
        build();
        open(pick(getIntent()));
        take(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        closeHistory();
        if (intent.getStringExtra("id") != null) open(pick(intent));
        take(intent);
    }

    /** The chat an intent names (a notification's), else the one shown last, else the newest, else a new one. */
    private Sessions.Session pick(Intent intent) {
        Sessions.Session s = intent == null ? null : hub.sessions.find(intent.getStringExtra("id"));
        if (s == null) s = hub.sessions.find(EddiePrefs.sp(this).getString(CHAT, ""));
        if (s != null) return s;
        for (Sessions.Session other : hub.sessions.all) {
            if (other.parent.isEmpty() && !other.archived && !other.incognito && AGENT.equals(other.backend)) return other;
        }
        return hub.create(AGENT, true);
    }

    private void open(Sessions.Session next) {
        Sessions.Session before = ses;
        ses = next; // first: what the hub tells below must already find the new one
        if (before != null && resumed) watch(before, false);
        hub.select(next);
        EddiePrefs.sp(this).edit().putString(CHAT, next.id).apply();
        if (resumed) watch(next, true);
        shown.clear();
        unfolded.clear();
        messages.removeAllViews();
        limit = PAGE;
        following = true;
        asked = null;
        askedCard = null;
        approval.removeAllViews();
        render();
    }

    private void watch(Sessions.Session s, boolean on) {
        hub.setViewing(s, on);
        hub.setOnScreen(s, on);
    }

    /** The shown chat was deleted: on to another one. Making that one tells the listeners again, hence the guard. */
    private void replaceGone() {
        if (replacing || hub.sessions.find(ses.id) != null) return;
        replacing = true;
        try {
            open(pick(null));
        } finally {
            replacing = false;
        }
    }

    private void take(Intent intent) {
        String text = intent.getStringExtra(EddieChatActivity.EXTRA_TEXT);
        if (text != null) composer.setText(text);
        String listen = intent.getStringExtra(ChatActivity.LISTEN);
        if (intent.getBooleanExtra(EddieChatActivity.EXTRA_TALK, false) || listen != null) composer.talk();
        intent.removeExtra(EddieChatActivity.EXTRA_TEXT);
        intent.removeExtra(EddieChatActivity.EXTRA_TALK);
        intent.removeExtra(ChatActivity.LISTEN);
    }

    private void build() {
        root = Ui.column(this);
        root.setBackgroundColor(Ui.BG);

        LinearLayout head = Ui.row(this);
        head.setPadding(Ui.dp(this, 4), Ui.dp(this, 8), Ui.dp(this, 6), Ui.dp(this, 8)); // as Eddie's header
        ImageButton back = Ui.iconButton(this, R.drawable.ms_arrow_back, "Zurück");
        back.setOnClickListener(v -> finish());
        head.addView(back);
        figure = new EddieFigure(this);
        head.addView(figure, new LinearLayout.LayoutParams(Ui.dp(this, 32), Ui.dp(this, 32)));
        LinearLayout names = Ui.column(this);
        names.addView(Ui.single(Ui.title(this, "Claude Code", 17)));
        status = Ui.text(this, "", 12, Ui.MUTED);
        status.setSingleLine(true);
        status.setEllipsize(android.text.TextUtils.TruncateAt.END);
        names.addView(status);
        head.addView(names, EddieViews.margins(this, Ui.weight1(), 10, 0, 8, 0));
        ImageButton claude = Ui.iconButton(this, R.drawable.ms_open_in_new, "In Claude öffnen");
        claude.setOnClickListener(v -> toClaude());
        head.addView(claude);
        ImageButton past = Ui.iconButton(this, R.drawable.ms_history, "Verlauf");
        past.setOnClickListener(v -> history());
        head.addView(past);
        ImageButton more = Ui.iconButton(this, R.drawable.ms_add, "Neuer Chat");
        more.setOnClickListener(v -> fresh());
        head.addView(more);
        root.addView(head, Ui.full());
        root.addView(EddieViews.ways(this, EddieViews.CODE), EddieViews.margins(this, Ui.full(), 14, 0, 14, 8));

        setup = Ui.column(this);
        root.addView(setup, Ui.full());

        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        messages = Ui.column(this);
        messages.setPadding(Ui.dp(this, 14), Ui.dp(this, 8), Ui.dp(this, 14), Ui.dp(this, 8));
        messages.setGravity(Gravity.BOTTOM);
        scroll.addView(messages);
        scroll.setOnScrollChangeListener((v, x, y, ox, oy) -> following = atEnd());
        root.addView(scroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        approval = Ui.column(this);
        approval.setPadding(Ui.dp(this, 10), 0, Ui.dp(this, 10), 0);
        root.addView(approval, Ui.full());

        composer = new EddieComposer(this, this, "Aufgabe für dieses Handy");
        root.addView(composer.view(), Ui.full());

        root.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets edges = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
            v.setPadding(edges.left, edges.top, edges.right, edges.bottom);
            if (following) toEnd();
            return insets;
        });
        setContentView(root);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (isFinishing()) return;
        resumed = true;
        hub.addListener(this);
        Account.addListener(this);
        replaceGone();
        watch(ses, true);
        Account.of(ses.backend).refreshIfStale(this);
        if (EddieComposer.handed(this)) composer.takeHanded();
        setupShown = null;
        render();
    }

    @Override
    protected void onPause() {
        resumed = false;
        hub.removeListener(this);
        Account.removeListener(this);
        watch(ses, false);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        composer.release();
        super.onDestroy();
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        composer.onActivityResult(request, result, data);
    }

    @Override
    public void onChatsChanged() {
        replaceGone();
        redraw();
    }

    @Override
    public void onMessage(Sessions.Session s, Sessions.Msg msg) {
        if (s == ses) redraw();
    }

    @Override
    public void onAccountChanged() {
        redraw();
    }

    /** Many changes in a moment (an answer growing) become one drawing. */
    private void redraw() {
        if (drawing) return;
        drawing = true;
        messages.postDelayed(() -> {
            drawing = false;
            if (!isFinishing() && !isDestroyed()) render();
        }, 80);
    }

    private boolean atEnd() {
        View content = scroll.getChildCount() > 0 ? scroll.getChildAt(0) : null;
        return content == null || scroll.getScrollY() + scroll.getHeight() >= content.getHeight() - Ui.dp(this, 120);
    }

    private void toEnd() {
        scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
    }

    /* ----- the messages ----- */

    private void render() {
        boolean end = following;
        List<View> want = views();
        boolean same = want.size() == messages.getChildCount();
        for (int i = 0; same && i < want.size(); i++) same = messages.getChildAt(i) == want.get(i);
        if (!same) {
            messages.removeAllViews();
            for (View v : want) {
                if (v.getParent() instanceof ViewGroup) ((ViewGroup) v.getParent()).removeView(v);
                messages.addView(v, v.getLayoutParams());
            }
        }
        composer.setBusy(ses.running);
        status.setText(!ses.running ? "Auf diesem Handy" : ses.status.isEmpty() ? "arbeitet …" : ses.status);
        if (!listening) figure.mood(ses.running ? EddieFigure.THINKING : EddieFigure.IDLE);
        renderSetup();
        renderApproval();
        if (end) toEnd();
    }

    private List<View> views() {
        List<View> out = new ArrayList<>();
        List<Sessions.Msg> all = ses.messages;
        int from = Math.max(0, all.size() - limit);
        if (from > 0) out.add(line("Frühere anzeigen", v -> {
            limit += PAGE;
            following = false;
            render();
        }));
        List<Sessions.Msg> steps = new ArrayList<>();
        for (int i = from; i < all.size(); i++) {
            Sessions.Msg m = all.get(i);
            if (m.thought != null) { // only that he is thinking, and only while he is
                if (m.thinking && ses.running) {
                    flush(out, steps);
                    out.add(line("denkt nach …", null));
                }
                continue;
            }
            if (m.kind == Kind.STEP) {
                if (!m.text.isEmpty() || !m.files.isEmpty()) steps.add(m);
                continue;
            }
            flush(out, steps);
            out.add(view(m));
        }
        flush(out, steps);
        if (out.isEmpty()) out.add(empty());
        return out;
    }

    /** A run of steps: the last two, the ones before them folded into one line. */
    private void flush(List<View> out, List<Sessions.Msg> steps) {
        if (steps.isEmpty()) return;
        Sessions.Msg first = steps.get(0);
        int hidden = unfolded.contains(first) ? 0 : Math.max(0, steps.size() - 2);
        if (hidden > 1) out.add(line(hidden + " Schritte davor", v -> {
            unfolded.add(first);
            following = false;
            render();
        }));
        else hidden = 0;
        for (int i = hidden; i < steps.size(); i++) out.add(view(steps.get(i)));
        steps.clear();
    }

    private View line(String text, View.OnClickListener tap) {
        TextView t = Ui.text(this, text, 13, tap == null ? Ui.MUTED : Ui.ACCENT_TEXT);
        t.setPadding(Ui.dp(this, 4), Ui.dp(this, 6), Ui.dp(this, 4), Ui.dp(this, 2));
        if (tap != null) t.setOnClickListener(tap);
        t.setLayoutParams(Ui.wrap());
        return t;
    }

    private View view(Sessions.Msg m) {
        Shown s = shown.get(m);
        int stamp = Objects.hash(m.text, m.files.size(), m.notDone);
        if (s == null) shown.put(m, s = new Shown());
        else if (s.stamp == stamp) return s.view;
        s.stamp = stamp;
        s.view = draw(m);
        return s.view;
    }

    private View draw(Sessions.Msg m) {
        if (m.kind == Kind.STEP || m.kind == Kind.NOTE) {
            TextView t = Ui.text(this, m.text, 13, m.notDone ? Ui.ERR : Ui.MUTED);
            t.setMaxLines(m.kind == Kind.STEP ? 2 : 8);
            t.setEllipsize(android.text.TextUtils.TruncateAt.END);
            t.setPadding(Ui.dp(this, 4), Ui.dp(this, 4), Ui.dp(this, 4), 0);
            LinearLayout column = Ui.column(this);
            column.addView(t);
            pictures(column, m.files);
            column.setLayoutParams(Ui.full());
            return column;
        }
        boolean mine = m.kind == Kind.USER, failed = m.kind == Kind.ERROR;
        LinearLayout bubble = Ui.column(this);
        bubble.setBackground(Ui.rounded(this, mine ? Ui.USER : failed ? Ui.ERR_SOFT : Ui.CARD, 18));
        bubble.setPadding(Ui.dp(this, 13), Ui.dp(this, 9), Ui.dp(this, 13), Ui.dp(this, 9));
        pictures(bubble, m.files);
        if (!m.text.isEmpty()) {
            TextView t = Ui.text(this, "", 15, failed ? Ui.ERR : Ui.TEXT);
            t.setText(m.kind == Kind.BUDDY ? Ui.markdown(m.text, null) : m.text);
            t.setTextIsSelectable(true);
            bubble.addView(t);
        }
        LinearLayout.LayoutParams lp = Ui.wrap();
        lp.gravity = mine ? Gravity.END : Gravity.START;
        lp.topMargin = Ui.dp(this, 8);
        lp.setMarginStart(mine ? Ui.dp(this, 48) : 0);
        lp.setMarginEnd(mine ? 0 : Ui.dp(this, 24));
        bubble.setLayoutParams(lp);
        return bubble;
    }

    private void pictures(LinearLayout into, List<String> files) {
        for (String id : files) {
            Bitmap thumb = Attachments.isImage(id) ? Attachments.thumb(this, id, Ui.dp(this, 160)) : null;
            if (thumb != null) {
                ImageView picture = new ImageView(this);
                picture.setImageBitmap(thumb);
                picture.setAdjustViewBounds(true);
                picture.setMaxWidth(Ui.dp(this, 220));
                picture.setMaxHeight(Ui.dp(this, 220));
                picture.setContentDescription(Attachments.name(id));
                into.addView(picture, EddieViews.margins(this, Ui.wrap(), 0, 2, 0, 4));
                continue;
            }
            LinearLayout file = Ui.row(this);
            file.addView(Ui.icon(this, R.drawable.ms_description, Ui.ACCENT_TEXT, 18));
            file.addView(Ui.text(this, Attachments.name(id), 14, Ui.TEXT), EddieViews.margins(this, Ui.wrap(), 6, 0, 0, 0));
            into.addView(file, EddieViews.margins(this, Ui.wrap(), 0, 2, 0, 4));
        }
    }

    /** Nothing yet: what this chat is for, with something to tap. */
    private View empty() {
        LinearLayout box = Ui.column(this);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(0, 0, 0, Ui.dp(this, 24));
        TextView t = Ui.text(this, "Claude läuft hier direkt auf dem Handy.\nWas soll es tun?", 15, Ui.MUTED);
        t.setGravity(Gravity.CENTER_HORIZONTAL);
        t.setPadding(0, 0, 0, Ui.dp(this, 8));
        box.addView(t);
        for (String example : new String[]{"Was liegt in meinen Downloads?", "Stell einen Wecker für 7 Uhr", "Schreib ein kleines Python-Skript"}) {
            Button chip = EddieViews.pill(this, example, false, 40);
            chip.setTextSize(13);
            chip.setOnClickListener(v -> composer.setText(example));
            box.addView(chip, Ui.wrap()); // 48 dp each with 40 drawn: 8 dp between them
        }
        box.setLayoutParams(Ui.full());
        return box;
    }

    /* ----- setting it up: Linux and Claude Code, then the sign-in ----- */

    private void renderSetup() {
        Account account = Account.of(ses.backend);
        boolean ready = SetupState.signedIn(this, ses.backend);
        String key = ready ? "" : account.step + " " + account.detail;
        if (key.equals(setupShown)) return;
        setupShown = key;
        setup.removeAllViews();
        if (ready) return;
        LinearLayout card = card();
        String title, text = "", action = null;
        Runnable run = null;
        boolean wait = false;
        switch (account.step) {
            case NEED_INSTALL:
                title = "Claude auf dem Handy einrichten";
                text = "Lädt einmalig ein kleines Linux und Claude Code (etwa 230 MB).";
                action = "Einrichten";
                run = () -> account.install(this);
                break;
            case INSTALLING:
            case REMOVING:
                title = "Wird eingerichtet";
                text = account.detail;
                wait = true;
                break;
            case SIGNED_OUT:
            case WAITING_BROWSER:
            case FINISHING:
                title = "Bei Claude anmelden";
                text = "Mit deinem Claude-Abo, einmalig.";
                action = "Anmelden";
                run = () -> signIn();
                break;
            case ERROR:
                title = "Das hat nicht geklappt";
                text = account.detail;
                action = "Noch einmal";
                run = () -> account.refresh(this);
                break;
            default:
                title = "Prüfe …";
                wait = true;
        }
        card.addView(Ui.title(this, title, 15));
        if (!text.isEmpty()) card.addView(Ui.text(this, text, 13, Ui.MUTED), EddieViews.margins(this, Ui.full(), 0, 4, 0, 0));
        if (wait) {
            ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
            bar.setIndeterminate(true);
            bar.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Ui.ACCENT));
            card.addView(bar, EddieViews.margins(this, Ui.full(), 0, 8, 0, 0));
        }
        if (action != null) {
            Button b = Ui.button(this, action, true);
            Runnable then = run;
            b.setOnClickListener(v -> then.run());
            card.addView(b, EddieViews.margins(this, Ui.full(), 0, 10, 0, 0));
        }
        setup.addView(card, EddieViews.margins(this, Ui.full(), 10, 0, 10, 6));
    }

    private void signIn() {
        startActivity(new Intent(this, SignInActivity.class).putExtra("agent", ses.backend));
    }

    private LinearLayout card() {
        LinearLayout card = Ui.column(this);
        card.setPadding(Ui.dp(this, 16), Ui.dp(this, 14), Ui.dp(this, 16), Ui.dp(this, 14));
        card.setBackground(Ui.outlined(this, Ui.CARD, 20, Theme.withAlpha(Ui.ACCENT, 0x73), 1));
        return card;
    }

    /* ----- the question before something is done (as Buddy's card: allow, change, deny) ----- */

    private boolean here(Cards cards) {
        if (cards.pendingChat() == ses) return true;
        return cards instanceof InlineCards && cards.currentCard() != null && cards.pendingChat() == null;
    }

    private boolean stillWaiting() {
        Cards cards = BuddyCore.get().cards();
        return askedCard != null && askedCard == cards.currentCard() && here(cards);
    }

    private void renderApproval() {
        Cards cards = BuddyCore.get().cards();
        String ask = here(cards) ? cards.pendingConfirmText() : null;
        Cards.Card step = ask == null ? cards.handOff(ses) : null;
        if (step != null) ask = step.text;
        List<String> options = ask == null || step != null ? null : cards.pendingOptions();
        Cards.Card current = step != null ? step : ask == null ? null : cards.currentCard();
        if (current == askedCard && Objects.equals(ask, asked)) return;
        askedCard = current;
        asked = ask;
        approval.removeAllViews();
        if (ask == null) return;
        closeHistory(); // a question for you belongs to the chat: back there
        LinearLayout card = card();
        LinearLayout head = Ui.row(this);
        head.addView(Ui.icon(this, step != null ? R.drawable.ms_open_in_new : R.drawable.ms_shield_person, Ui.ACCENT_TEXT, 18));
        TextView label = Ui.title(this, step != null ? cards.label(step, "Du bist dran") : cards.label(options != null ? "Frage" : "Braucht dein Ja"), 12);
        label.setTextColor(Ui.ACCENT_TEXT);
        head.addView(label, EddieViews.margins(this, Ui.wrap(), 8, 0, 0, 0));
        card.addView(head);
        TextView what = Ui.text(this, ask, 14, Ui.TEXT);
        what.setPadding(Ui.dp(this, 12), Ui.dp(this, 10), Ui.dp(this, 12), Ui.dp(this, 10));
        final int most = (int) (getResources().getDisplayMetrics().heightPixels * 0.3f);
        ScrollView inside = new ScrollView(this) { // long texts scroll, so the buttons stay on screen
            @Override
            protected void onMeasure(int w, int h) {
                super.onMeasure(w, MeasureSpec.makeMeasureSpec(most, MeasureSpec.AT_MOST));
            }
        };
        inside.setBackground(Ui.rounded(this, Ui.BG, 12));
        inside.addView(what);
        card.addView(inside, EddieViews.margins(this, Ui.full(), 0, 10, 0, 12));
        approval.addView(card, EddieViews.margins(this, Ui.full(), 0, 4, 0, 0));
        if (step != null) {
            LinearLayout row = Ui.row(this);
            Button cancel = Ui.button(this, "Abbrechen", false);
            Button go = Ui.button(this, "Weiter", true);
            cancel.setOnClickListener(v -> {
                cards.cancelHandOff(step);
                renderApproval();
            });
            go.setOnClickListener(v -> {
                go.setEnabled(false);
                startActivity(step.handOff);
            });
            row.addView(cancel, Ui.weight1());
            row.addView(go, EddieViews.margins(this, Ui.weight1(), 10, 0, 0, 0));
            card.addView(row, Ui.full());
            return;
        }
        if (options != null) {
            for (String option : options) {
                Button b = Ui.button(this, option, false);
                b.setSingleLine(false);
                b.setOnClickListener(v -> {
                    if (stillWaiting()) cards.pickFromApp(option);
                    renderApproval();
                });
                card.addView(b, EddieViews.margins(this, Ui.full(), 0, 0, 0, 8));
            }
        }
        long[] countdown = cards.countdown();
        if (options == null && countdown[0] > 0) {
            long seconds = Math.max(1, (countdown[0] - SystemClock.elapsedRealtime() + 999) / 1000);
            TextView t = Ui.text(this, "Läuft in " + seconds + " s von selbst – antippen zum Anhalten", 13, Ui.MUTED);
            t.setOnClickListener(v -> {
                if (stillWaiting()) cards.stopCountdown();
                t.setVisibility(View.GONE);
            });
            card.addView(t, EddieViews.margins(this, Ui.full(), 0, 0, 0, 10));
        }
        LinearLayout row = Ui.row(this);
        Button deny = Ui.button(this, options != null ? "Überspringen" : "Ablehnen", false);
        if (options == null) deny.setTextColor(Ui.ERR);
        deny.setOnClickListener(v -> answer(false));
        row.addView(deny, Ui.weight1());
        Button change = Ui.button(this, options != null ? "Eigene Antwort" : "Ändern", false);
        row.addView(change, EddieViews.margins(this, Ui.weight1(), 8, 0, 0, 0));
        if (options == null) {
            Button ok = Ui.button(this, "Erlauben", true);
            ok.setOnClickListener(v -> answer(true));
            row.addView(ok, EddieViews.margins(this, Ui.weight1(), 8, 0, 0, 0));
        }
        change.setOnClickListener(v -> write(card, row, options != null));
        card.addView(row, Ui.full());
    }

    private void answer(boolean yes) {
        Cards cards = BuddyCore.get().cards();
        if (stillWaiting()) cards.answerFromApp(yes);
        renderApproval();
    }

    /** What to change, or an answer of one's own: the agent gets the words instead of a yes or no. */
    private void write(LinearLayout card, LinearLayout buttons, boolean answering) {
        if (!stillWaiting()) return;
        BuddyCore.get().cards().stopCountdown();
        buttons.setVisibility(View.GONE);
        EditText what = new EditText(this);
        what.setHint(answering ? "Deine Antwort" : "Was soll anders sein?");
        what.setHintTextColor(Ui.MUTED);
        what.setTextColor(Ui.TEXT);
        what.setTextSize(15);
        what.setMaxLines(5);
        what.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        what.setPadding(Ui.dp(this, 12), Ui.dp(this, 10), Ui.dp(this, 12), Ui.dp(this, 10));
        what.setBackground(Ui.rounded(this, Ui.BG, 12));
        card.addView(what, Ui.full());
        LinearLayout row = Ui.row(this);
        Button back = Ui.button(this, "Zurück", false);
        Button send = Ui.button(this, "Senden", true);
        back.setOnClickListener(v -> {
            card.removeView(what);
            card.removeView(row);
            buttons.setVisibility(View.VISIBLE);
        });
        send.setOnClickListener(v -> {
            String text = what.getText().toString().trim();
            if (text.isEmpty()) return;
            if (stillWaiting()) BuddyCore.get().cards().changeFromApp(text);
            renderApproval();
        });
        row.addView(back, Ui.weight1());
        row.addView(send, EddieViews.margins(this, Ui.weight1(), 8, 0, 0, 0));
        card.addView(row, EddieViews.margins(this, Ui.full(), 0, 8, 0, 0));
        what.requestFocus();
        what.postDelayed(() -> getSystemService(InputMethodManager.class).showSoftInput(what, 0), 150);
    }

    /** This chat as a new one in the Claude app: filled in there, the user sends it. */
    private void toClaude() {
        StringBuilder text = new StringBuilder();
        for (Sessions.Msg m : ses.messages) {
            if (m.thought != null || m.text.isEmpty() || (m.kind != Kind.USER && m.kind != Kind.BUDDY)) continue;
            text.append(text.length() > 0 ? "\n\n" : "").append(m.kind == Kind.USER ? "Ich: " : "Claude: ").append(m.text);
        }
        if (text.length() == 0) {
            Toast.makeText(this, "Noch nichts zu übergeben", Toast.LENGTH_SHORT).show();
            return;
        }
        String all = text.substring(Math.max(0, text.length() - 12_000));
        Intent share = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, all);
        try {
            startActivity(new Intent(share).setPackage("com.anthropic.claude"));
        } catch (android.content.ActivityNotFoundException e) {
            startActivity(Intent.createChooser(share, "Chat teilen"));
        }
    }

    /* ----- earlier chats ----- */

    private void fresh() {
        if (!ses.messages.isEmpty()) open(hub.create(AGENT, true));
        composer.setText("");
    }

    /** The earlier chats on a page of their own, the way back top left. */
    private void history() {
        getSystemService(android.view.inputmethod.InputMethodManager.class).hideSoftInputFromWindow(root.getWindowToken(), 0);
        LinearLayout page = Ui.column(this);
        page.setBackgroundColor(Ui.BG);
        LinearLayout head = Ui.row(this);
        head.setPadding(Ui.dp(this, 4), Ui.dp(this, 8), Ui.dp(this, 6), Ui.dp(this, 8));
        ImageButton leave = Ui.iconButton(this, R.drawable.ms_arrow_back, "Zurück zum Chat");
        leave.setOnClickListener(v -> closeHistory());
        head.addView(leave);
        head.addView(Ui.single(Ui.title(this, "Verlauf", 17)), EddieViews.margins(this, Ui.weight1(), 10, 0, 8, 0));
        page.addView(head, Ui.full());

        LinearLayout list = Ui.column(this);
        list.setPadding(Ui.dp(this, 10), Ui.dp(this, 4), Ui.dp(this, 10), Ui.dp(this, 14));
        int count = 0;
        for (Sessions.Session s : new ArrayList<>(hub.sessions.all)) {
            if (!s.parent.isEmpty() || s.archived || s.incognito || s.messages.isEmpty()) continue;
            if (++count > 40) break;
            list.addView(entry(s), EddieViews.margins(this, Ui.full(), 0, 0, 0, 4));
        }
        if (count == 0) {
            TextView none = Ui.text(this, "Noch nichts im Verlauf.", 14, Ui.MUTED);
            none.setGravity(Gravity.CENTER_HORIZONTAL);
            list.addView(none, EddieViews.margins(this, Ui.full(), 0, 32, 0, 0));
        }
        Button account = Ui.button(this, "Claude-Anmeldung", false);
        account.setOnClickListener(v -> {
            closeHistory();
            signIn();
        });
        list.addView(account, EddieViews.margins(this, Ui.full(), 4, 16, 4, 0));
        ScrollView frame = new ScrollView(this);
        frame.addView(list);
        page.addView(frame, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        page.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets edges = insets.getInsets(WindowInsets.Type.systemBars());
            v.setPadding(edges.left, edges.top, edges.right, edges.bottom);
            return insets;
        });
        past = page;
        setContentView(page);
        catchBack(true);
    }

    private View entry(Sessions.Session s) {
        String name = s.title.isEmpty() ? "Chat" : s.title;
        LinearLayout row = Ui.row(this);
        row.setBackground(Ui.rounded(this, s == ses ? Ui.CARD2 : Ui.CARD, 16));
        LinearLayout words = Ui.column(this);
        words.setPadding(Ui.dp(this, 16), Ui.dp(this, 12), Ui.dp(this, 8), Ui.dp(this, 12));
        words.addView(Ui.single(Ui.title(this, name, 15)));
        words.addView(Ui.single(Ui.text(this, s.messages.get(s.messages.size() - 1).preview(), 12, Ui.MUTED)));
        words.setOnClickListener(v -> {
            closeHistory();
            open(s);
        });
        row.addView(words, Ui.weight1());
        ImageButton gone = Ui.iconButton(this, R.drawable.ms_delete, "Aus dem Verlauf löschen", Ui.MUTED);
        gone.setOnClickListener(v -> Ui.confirmSheet(this, "Chat löschen?", name, "Löschen", true, () -> {
            hub.delete(s);
            replaceGone();
            if (past != null) history();
        }));
        row.addView(gone, EddieViews.margins(this, Ui.wrap(), 0, 0, 6, 0));
        return row;
    }

    private void closeHistory() {
        if (past == null) return;
        past = null;
        setContentView(root);
        root.requestApplyInsets();
        catchBack(false);
        if (following) toEnd();
    }

    /** While the page is shown, "back" leads to the chat and not out of the screen. */
    private void catchBack(boolean on) {
        if (android.os.Build.VERSION.SDK_INT < 33 || on == (backCall != null)) return;
        if (on) {
            backCall = this::closeHistory;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, backCall);
        } else {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCall);
            backCall = null;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() { // Android 11 and 12
        if (past != null) closeHistory();
        else super.onBackPressed();
    }

    /* ----- what the input bar asks of this chat: files go into the engine's own store ----- */

    @Override
    public void prepare(EddieComposer.Item item, java.util.function.Consumer<String> say) throws Exception {
        if (item.id != null) return;
        say.accept("wird übernommen");
        item.id = Attachments.importUri(getApplicationContext(), item.uri);
        if (item.kind.equals("audio") || item.kind.equals("video")) {
            say.accept("wird abgeschrieben");
            item.transcript = EddieMedia.transcribe(this, item.uri);
        }
    }

    @Override
    public void send(String text, List<EddieComposer.Item> items, String via, Runnable restore) {
        if (!SetupState.signedIn(this, ses.backend)) {
            restore.run();
            setupShown = null;
            render();
            Toast.makeText(this, "Erst oben einrichten und anmelden", Toast.LENGTH_LONG).show();
            return;
        }
        List<String> ids = new ArrayList<>();
        StringBuilder full = new StringBuilder(text);
        try {
            for (EddieComposer.Item item : items) {
                if (item.id == null && item.data != null) item.id = keep(item.data);
                if (item.id != null) ids.add(item.id);
                if (item.transcript != null) full.append(full.length() > 0 ? "\n\n" : "").append("Abschrift von ").append(item.name).append(":\n").append(item.transcript);
            }
        } catch (Exception e) {
            restore.run();
            Toast.makeText(this, e.getMessage(), Toast.LENGTH_LONG).show();
            return;
        }
        String error = hub.send(ses, full.toString(), ids);
        if (error != null) {
            restore.run();
            Toast.makeText(this, error, Toast.LENGTH_LONG).show();
            return;
        }
        following = true;
        redraw();
    }

    /** A cut-out picture, as a file of the engine's. */
    private String keep(String base64) throws java.io.IOException {
        File shot = new File(getCacheDir(), "ausschnitt.jpg");
        try (OutputStream out = new FileOutputStream(shot)) {
            out.write(android.util.Base64.decode(base64, android.util.Base64.DEFAULT));
        }
        return Attachments.importFile(this, shot);
    }

    @Override
    public void stop() {
        hub.stop(ses);
    }

    @Override
    public void listening(boolean on) {
        listening = on;
        figure.mood(on ? EddieFigure.LISTENING : ses.running ? EddieFigure.THINKING : EddieFigure.IDLE);
    }
}
