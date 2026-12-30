package app.buddy.assistant;

import android.content.Context;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** Shared pieces of Eddie's screens. */
final class EddieViews {
    private EddieViews() {
    }

    /** A screen's root column that keeps clear of the status bar, the navigation bar and the keyboard. */
    static LinearLayout screen(Context c) {
        LinearLayout root = Ui.column(c);
        root.setBackgroundColor(Ui.BG);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
        return root;
    }

    /** A card with a question and Ja / Nein, as on the PC. */
    static View approval(Context c, String title, String detail, java.util.function.Consumer<Boolean> answer) {
        LinearLayout card = Ui.column(c);
        card.setBackground(Ui.outlined(c, Ui.CARD, 16, 0x73FF9F5A, 1));
        card.setPadding(Ui.dp(c, 14), Ui.dp(c, 12), Ui.dp(c, 14), Ui.dp(c, 12));
        card.addView(Ui.title(c, title, 15));
        TextView d = Ui.monoText(c, detail, 12, Ui.TEXT2);
        d.setTextColor(Ui.CODE_TEXT);
        d.setPadding(Ui.dp(c, 10), Ui.dp(c, 8), Ui.dp(c, 10), Ui.dp(c, 8));
        // a long detail scrolls: nothing is cut off, and Ja / Nein stay on screen
        ScrollView inside = atMost(c, d, Ui.dp(c, 112));
        inside.setBackground(Ui.rounded(c, Ui.CODE, 8));
        LinearLayout.LayoutParams lp = Ui.full();
        lp.topMargin = Ui.dp(c, 8);
        card.addView(inside, lp);
        LinearLayout row = Ui.row(c);
        row.setGravity(Gravity.END);
        Button no = Ui.button(c, "Nein", false), yes = Ui.button(c, "Ja", true);
        no.setOnClickListener(v -> answer.accept(false));
        yes.setOnClickListener(v -> answer.accept(true));
        row.addView(no);
        LinearLayout.LayoutParams yp = Ui.wrap();
        yp.setMarginStart(Ui.dp(c, 8));
        row.addView(yes, yp);
        LinearLayout.LayoutParams rp = Ui.full();
        rp.topMargin = Ui.dp(c, 10);
        card.addView(row, rp);
        return card;
    }

    /** A pill button: drawn {@code high} dp tall, as round as the fields, and tappable over a full 48 dp. */
    static Button pill(Context c, String label, boolean primary, int high) {
        Button b = Ui.button(c, label, primary);
        int inset = Ui.dp(c, 48 - high) / 2;
        b.setBackground(new android.graphics.drawable.InsetDrawable(
                Ui.rounded(c, primary ? Ui.TEXT : Ui.CARD2, high / 2), 0, inset, 0, inset));
        b.setMinHeight(Ui.dp(c, 48));
        b.setMinimumHeight(Ui.dp(c, 48));
        b.setPadding(Ui.dp(c, 16), 0, Ui.dp(c, 16), 0); // after the background, which brings its own
        return b;
    }

    static final int EDDIE = 0, CODE = 1;

    /**
     * The switch above the chat: Eddie, Claude Code on this phone, and Fragen, which opens a new chat in the Claude
     * app. One pill with three equal parts, each a finger wide. {@code choose} hears which chat was tapped.
     */
    static LinearLayout ways(android.app.Activity a, java.util.function.IntConsumer choose) {
        LinearLayout pill = Ui.row(a);
        pill.setBackground(Ui.rounded(a, Ui.CARD, 24));
        pill.setPadding(Ui.dp(a, 4), 0, Ui.dp(a, 4), 0);
        String[] names = {"Eddie", "Claude Code", "Fragen"};
        for (int i = 0; i < names.length; i++) {
            final int way = i;
            TextView part = Ui.text(a, names[i], 14, Ui.MUTED);
            part.setGravity(Gravity.CENTER);
            part.setSingleLine(true);
            part.setOnClickListener(v -> {
                if (way == 2) EddieClaude.ask(a, "");
                else choose.accept(way);
            });
            pill.addView(part, new LinearLayout.LayoutParams(0, Ui.dp(a, 48), 1));
        }
        paintWays(a, pill, EDDIE);
        return pill;
    }

    static void paintWays(Context c, LinearLayout pill, int here) {
        for (int i = 0; i < pill.getChildCount(); i++) {
            TextView part = (TextView) pill.getChildAt(i);
            boolean on = i == here;
            part.setTextColor(on ? Ui.TEXT : Ui.MUTED);
            part.setTypeface(Ui.sans(c, on ? 600 : 500));
            part.setSelected(on);
            // each part is tappable over the full height, its surface keeps 4 dp from the pill's edge
            android.graphics.drawable.Drawable chosen = new android.graphics.drawable.InsetDrawable(
                    Ui.rounded(c, on ? Ui.CARD2 : 0x00000000, 20), 0, Ui.dp(c, 4), 0, Ui.dp(c, 4));
            android.graphics.drawable.Drawable shape = new android.graphics.drawable.InsetDrawable(
                    Ui.rounded(c, 0xFFFFFFFF, 20), 0, Ui.dp(c, 4), 0, Ui.dp(c, 4));
            part.setBackground(new android.graphics.drawable.RippleDrawable(
                    android.content.res.ColorStateList.valueOf(Theme.withAlpha(Ui.TEXT, 0x22)), chosen, shape));
            part.setPadding(0, 0, 0, 0);
        }
    }

    /** {@code child} at its own height up to {@code most} pixels, then scrolling. */
    static ScrollView atMost(Context c, View child, int most) {
        ScrollView scroll = new ScrollView(c) {
            @Override
            protected void onMeasure(int w, int h) {
                super.onMeasure(w, MeasureSpec.makeMeasureSpec(most, MeasureSpec.AT_MOST));
            }
        };
        scroll.addView(child);
        return scroll;
    }

    static LinearLayout.LayoutParams margins(Context c, ViewGroup.LayoutParams base, int left, int top, int right, int bottom) {
        LinearLayout.LayoutParams lp = base instanceof LinearLayout.LayoutParams ? (LinearLayout.LayoutParams) base
                : new LinearLayout.LayoutParams(base);
        lp.setMargins(Ui.dp(c, left), Ui.dp(c, top), Ui.dp(c, right), Ui.dp(c, bottom));
        return lp;
    }
}
