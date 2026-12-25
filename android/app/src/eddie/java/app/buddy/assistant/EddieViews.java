package app.buddy.assistant;

import android.content.Context;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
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
        d.setBackground(Ui.rounded(c, Ui.CODE, 8));
        d.setTextColor(Ui.CODE_TEXT);
        d.setPadding(Ui.dp(c, 10), Ui.dp(c, 8), Ui.dp(c, 10), Ui.dp(c, 8));
        d.setMaxLines(8);
        LinearLayout.LayoutParams lp = Ui.full();
        lp.topMargin = Ui.dp(c, 8);
        card.addView(d, lp);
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

    static LinearLayout.LayoutParams margins(Context c, ViewGroup.LayoutParams base, int left, int top, int right, int bottom) {
        LinearLayout.LayoutParams lp = base instanceof LinearLayout.LayoutParams ? (LinearLayout.LayoutParams) base
                : new LinearLayout.LayoutParams(base);
        lp.setMargins(Ui.dp(c, left), Ui.dp(c, top), Ui.dp(c, right), Ui.dp(c, bottom));
        return lp;
    }
}
