package app.buddy.assistant;

import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.Collections;

/**
 * Eddie at the edge of the display: a small handle that is pulled out into his menu (Sprechen, Chat, Lokal Claude,
 * Schau hier, Schließen). Dragged up or down it moves, dragged across it changes sides.
 */
final class EddieEdge {
    private static EddieEdge current;
    /** "Schließen": gone until the app is opened again. */
    static boolean dismissed;

    private final Context context;
    private final WindowManager windows;
    private final int type;
    private final Handler main = new Handler(Looper.getMainLooper());
    private View handle, panel;
    private boolean left;
    private int y;

    private EddieEdge(Context context, int type) {
        this.context = context;
        this.type = type;
        windows = context.getSystemService(WindowManager.class);
        left = EddiePrefs.flag(context, "edgeLeft", false);
        y = EddiePrefs.sp(context).getInt("edgeY", -dp(80));
    }

    /** Show or remove the handle as the settings and permissions say. */
    static void refresh(Context c) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            new Handler(Looper.getMainLooper()).post(() -> refresh(c));
            return;
        }
        remove();
        if (dismissed || !EddiePrefs.flag(c, "edge", true)) return;
        try {
            EddieEdge edge;
            if (Settings.canDrawOverlays(c)) {
                Display display = c.getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
                int type = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY;
                edge = new EddieEdge(c.getApplicationContext().createDisplayContext(display).createWindowContext(type, null), type);
            } else if (BuddyService.get() != null) {
                edge = new EddieEdge(BuddyService.get(), WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY);
            } else {
                return;
            }
            Theme.load(c);
            edge.showHandle();
            current = edge;
        } catch (RuntimeException e) {
            android.util.Log.w("eddie", "Kante: " + e.getMessage());
        }
    }

    static void remove() {
        if (current == null) return;
        current.take(current.handle);
        current.take(current.panel);
        current = null;
    }

    private int dp(int v) {
        return Math.round(v * context.getResources().getDisplayMetrics().density);
    }

    private void take(View v) {
        if (v != null && v.isAttachedToWindow()) windows.removeView(v);
    }

    private WindowManager.LayoutParams params(int width, int height, int flags) {
        WindowManager.LayoutParams p = new WindowManager.LayoutParams(width, height, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | flags, PixelFormat.TRANSLUCENT);
        p.gravity = (left ? Gravity.LEFT : Gravity.RIGHT) | Gravity.CENTER_VERTICAL;
        return p;
    }

    private void showHandle() {
        FrameLayout touch = new FrameLayout(context) {
            @Override
            protected void onLayout(boolean changed, int l, int t, int r, int b) {
                super.onLayout(changed, l, t, r, b);
                // without this, pulling from the edge would be Android's back gesture
                setSystemGestureExclusionRects(Collections.singletonList(new Rect(0, 0, r - l, b - t)));
            }
        };
        touch.setContentDescription("Eddie öffnen");
        View pill = new View(context);
        pill.setBackground(Ui.rounded(context, Theme.withAlpha(EddieFigure.COLOR, 0xD0), 4));
        touch.addView(pill, new FrameLayout.LayoutParams(dp(6), dp(56), (left ? Gravity.LEFT : Gravity.RIGHT) | Gravity.CENTER_VERTICAL));
        WindowManager.LayoutParams p = params(dp(24), dp(80), 0);
        p.y = y;
        final float[] from = new float[3];
        final boolean[] moved = new boolean[2]; // [0] dragged, [1] pulled open
        touch.setOnTouchListener((v, e) -> {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    from[0] = e.getRawX();
                    from[1] = e.getRawY();
                    from[2] = y;
                    moved[0] = moved[1] = false;
                    pill.animate().scaleX(1.8f).setDuration(120).start();
                    return true;
                case MotionEvent.ACTION_MOVE: {
                    float dx = e.getRawX() - from[0], dy = e.getRawY() - from[1];
                    float inward = left ? dx : -dx;
                    if (!moved[0] && !moved[1] && inward > dp(28) && inward > Math.abs(dy)) {
                        moved[1] = true;
                        open();
                    } else if (!moved[1] && Math.abs(dy) > dp(12)) {
                        moved[0] = true;
                    }
                    if (moved[0]) {
                        int width = windows.getMaximumWindowMetrics().getBounds().width();
                        boolean toLeft = e.getRawX() < width / 2f;
                        y = Math.round(from[2] + dy);
                        p.y = y;
                        if (toLeft != left) {
                            left = toLeft;
                            p.gravity = (left ? Gravity.LEFT : Gravity.RIGHT) | Gravity.CENTER_VERTICAL;
                            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) pill.getLayoutParams();
                            lp.gravity = (left ? Gravity.LEFT : Gravity.RIGHT) | Gravity.CENTER_VERTICAL;
                            pill.setLayoutParams(lp);
                        }
                        windows.updateViewLayout(touch, p);
                    }
                    return true;
                }
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    pill.animate().scaleX(1f).setDuration(120).start();
                    if (moved[0]) {
                        EddiePrefs.sp(context).edit().putInt("edgeY", y).putBoolean("edgeLeft", left).apply();
                    } else if (!moved[1] && e.getActionMasked() == MotionEvent.ACTION_UP) {
                        open();
                    }
                    return true;
                default:
                    return false;
            }
        });
        windows.addView(touch, p);
        handle = touch;
    }

    private void open() {
        if (panel != null) return;
        if (handle != null) handle.setVisibility(View.INVISIBLE);
        FrameLayout scrim = new FrameLayout(context);
        scrim.setBackgroundColor(0x66000000);
        scrim.setAlpha(0f);

        LinearLayout card = Ui.column(context);
        card.setBackground(Ui.outlined(context, Ui.CARD, 24, Ui.OUTLINE, 1));
        card.setPadding(dp(8), dp(14), dp(8), dp(8));
        card.setClickable(true);
        EddieFigure figure = new EddieFigure(context);
        figure.setContentDescription("Mit Eddie sprechen");
        figure.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        figure.setOnClickListener(v -> close(this::talk));
        LinearLayout.LayoutParams fp = new LinearLayout.LayoutParams(dp(68), dp(68));
        fp.gravity = Gravity.CENTER_HORIZONTAL;
        fp.bottomMargin = dp(8);
        card.addView(figure, fp);
        entry(card, R.drawable.ms_mic, "Sprechen", this::talk);
        entry(card, R.drawable.ms_forum, "Chat", () -> start(new Intent(context, EddieChatActivity.class)));
        entry(card, R.drawable.ms_smartphone, "Lokal Claude", () -> start(new Intent(context, MainActivity.class)));
        entry(card, R.drawable.ms_photo_camera, "Schau hier", this::look);
        entry(card, R.drawable.ms_close, "Schließen", () -> {
            dismissed = true;
            remove();
        });
        FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(dp(204), FrameLayout.LayoutParams.WRAP_CONTENT,
                (left ? Gravity.LEFT : Gravity.RIGHT) | Gravity.CENTER_VERTICAL);
        cp.leftMargin = cp.rightMargin = dp(8);
        scrim.addView(card, cp);
        scrim.setOnClickListener(v -> close(null));

        windows.addView(scrim, params(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN));
        panel = scrim;
        scrim.animate().alpha(1f).setDuration(160).start();
        card.setTranslationX(left ? -dp(230) : dp(230));
        card.setScaleY(0.9f);
        card.animate().translationX(0).scaleY(1f).setDuration(320).setInterpolator(new OvershootInterpolator(0.9f)).start();
        for (int i = 1; i < card.getChildCount(); i++) {
            View row = card.getChildAt(i);
            row.setAlpha(0f);
            row.setTranslationX(left ? -dp(24) : dp(24));
            row.animate().alpha(1f).translationX(0).setStartDelay(80 + i * 35L).setDuration(220)
                    .setInterpolator(new DecelerateInterpolator()).start();
        }
    }

    private void entry(LinearLayout card, int icon, String label, Runnable run) {
        LinearLayout row = Ui.row(context);
        row.setPadding(dp(12), 0, dp(12), 0);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackground(new android.graphics.drawable.RippleDrawable(
                android.content.res.ColorStateList.valueOf(Theme.withAlpha(Ui.TEXT, 0x22)), null, Ui.rounded(context, 0xFFFFFFFF, 14)));
        ImageView image = Ui.icon(context, icon, Ui.TEXT, 20);
        row.addView(image);
        TextView text = Ui.text(context, label, 15, Ui.TEXT);
        LinearLayout.LayoutParams tp = Ui.wrap();
        tp.setMarginStart(dp(12));
        row.addView(text, tp);
        row.setOnClickListener(v -> close(run));
        card.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(46)));
    }

    private void close(Runnable then) {
        View open = panel;
        if (open == null) return;
        panel = null;
        open.animate().alpha(0f).setDuration(130).withEndAction(() -> {
            take(open);
            if (handle != null) handle.setVisibility(View.VISIBLE);
            if (then != null) then.run();
        }).start();
    }

    private void start(Intent intent) {
        try {
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        } catch (RuntimeException e) {
            Toast.makeText(context, "Das ging nicht: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void talk() {
        start(new Intent(context, EddieChatActivity.class).putExtra(EddieChatActivity.EXTRA_TALK, true));
    }

    /** "Schau hier": a picture of what's on the screen goes into the chat, to be asked about. */
    private void look() {
        if (!EddiePhone.available()) {
            Toast.makeText(context, "Dafür braucht Eddie die Bedienungshilfe", Toast.LENGTH_LONG).show();
            start(new Intent(context, EddiePairActivity.class));
            return;
        }
        if (handle != null) handle.setVisibility(View.INVISIBLE);
        main.postDelayed(() -> new Thread(() -> {
            try {
                String image = EddiePhone.screenshot().getString("image");
                main.post(() -> start(new Intent(context, EddieChatActivity.class)
                        .putExtra(EddieChatActivity.EXTRA_IMAGE, image).putExtra(EddieChatActivity.EXTRA_VIA, "screen")));
            } catch (Exception e) {
                main.post(() -> Toast.makeText(context, e.getMessage(), Toast.LENGTH_LONG).show());
            }
            main.post(() -> {
                if (handle != null) handle.setVisibility(View.VISIBLE);
            });
        }, "eddie-look").start(), 250);
    }
}
