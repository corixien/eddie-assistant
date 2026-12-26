package app.buddy.assistant;

import android.animation.ValueAnimator;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.OvershootInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/**
 * Buddy's hold menu in Eddie's style (after Buddy's RadialMenu, Apache 2.0): the actions fan out around Eddie in an
 * arc towards the middle of the screen, joined to him by glowing lines, with a pulse ring. Slide onto one and let go,
 * or let go and tap; a tap on Eddie in the middle opens the chat.
 */
final class EddieRadialMenu {
    static final class Action {
        final int icon, color;
        final String label;
        final Runnable run;

        Action(int icon, String label, int color, Runnable run) {
            this.icon = icon;
            this.label = label;
            this.color = color;
            this.run = run;
        }
    }

    private final Context c;
    private final WindowManager wm;
    private final int type;
    private FrameLayout win;
    private Glow glow;
    private final List<View> items = new ArrayList<>();
    private final List<float[]> targets = new ArrayList<>(); // item centres in the window
    private List<Action> actions;
    private int originX, originY, size, hovered = -1;
    private Runnable onClosed;

    EddieRadialMenu(Context c, WindowManager wm, int type) {
        this.c = c;
        this.wm = wm;
        this.type = type;
    }

    boolean isOpen() {
        return win != null;
    }

    private int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics());
    }

    /** Open around a screen point (Eddie's centre); onRight: he sits on the right edge. */
    void open(int cx, int cy, boolean onRight, List<Action> list, Runnable centre, Runnable closed) {
        close(false);
        actions = list;
        onClosed = closed;
        size = dp(344); // the lowest action's label must stay inside the window
        // near the top or the bottom the whole fan moves in, so that no action is off the screen
        int height = wm.getMaximumWindowMetrics().getBounds().height();
        cy = Math.max(dp(176), Math.min(height - dp(176), cy));
        originX = cx - size / 2;
        originY = cy - size / 2;
        win = new FrameLayout(c);
        win.setClipChildren(false);
        glow = new Glow(c);
        win.addView(glow, new FrameLayout.LayoutParams(size, size));
        int n = list.size();
        float radius = dp(n > 4 ? 112 : 100);
        float span = Math.min(170f, 44f * (n - 1));
        float mid = onRight ? 180f : 0f;
        items.clear();
        targets.clear();
        for (int i = 0; i < n; i++) {
            // the first one on top on either side
            float step = n == 1 ? 0 : -span / 2 + span * i / (n - 1);
            double rad = Math.toRadians(mid + step);
            float tx = size / 2f + (float) (Math.cos(rad) * radius), ty = size / 2f + (float) (Math.sin(rad) * radius);
            if (onRight) ty = size - ty; // mirrored: angles past 180° would count from the bottom
            targets.add(new float[]{tx, ty});
            View item = item(list.get(i));
            int w = dp(84), h = dp(92);
            win.addView(item, new FrameLayout.LayoutParams(w, h));
            item.setX(size / 2f - w / 2f);
            item.setY(size / 2f - dp(26));
            item.setScaleX(0.2f);
            item.setScaleY(0.2f);
            item.setAlpha(0f);
            final int index = i;
            item.setOnClickListener(v -> pick(index));
            items.add(item);
            item.animate().x(tx - w / 2f).y(ty - dp(26)).scaleX(1f).scaleY(1f).alpha(1f)
                    .setStartDelay(25L * i).setDuration(320).setInterpolator(new OvershootInterpolator(1.6f))
                    .setUpdateListener(an -> glow.invalidate()).start();
        }
        EddieFigure middle = new EddieFigure(c);
        middle.mood(EddieFigure.HAPPY);
        middle.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_YES);
        middle.setContentDescription("Chat öffnen");
        middle.setOnClickListener(v -> {
            close(true);
            if (centre != null) centre.run();
        });
        win.addView(middle, new FrameLayout.LayoutParams(dp(60), dp(60), Gravity.CENTER));
        win.setOnTouchListener((v, e) -> { // a tap outside the actions closes it
            if (e.getActionMasked() == MotionEvent.ACTION_OUTSIDE || e.getActionMasked() == MotionEvent.ACTION_DOWN) close(true);
            return false;
        });
        WindowManager.LayoutParams p = new WindowManager.LayoutParams(size, size, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        p.gravity = Gravity.TOP | Gravity.LEFT;
        p.x = originX;
        p.y = originY;
        p.setFitInsetsTypes(0); // screen coordinates, like the handle
        p.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        try {
            wm.addView(win, p);
        } catch (RuntimeException e) { // the overlay permission or the service went away meanwhile
            win = null;
            Runnable r = onClosed;
            onClosed = null;
            if (r != null) r.run();
            return;
        }
        glow.start();
    }

    private View item(Action a) {
        LinearLayout box = new LinearLayout(c);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setContentDescription(a.label);
        ImageView icon = new ImageView(c);
        icon.setImageResource(a.icon);
        icon.setScaleType(ImageView.ScaleType.CENTER);
        icon.setImageTintList(ColorStateList.valueOf(0xFF0A0A0B));
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(a.color);
        icon.setBackground(circle);
        icon.setElevation(dp(10));
        box.addView(icon, new LinearLayout.LayoutParams(dp(52), dp(52)));
        TextView text = Ui.text(c, a.label, 12, Ui.TEXT);
        text.setSingleLine(true);
        text.setGravity(Gravity.CENTER_HORIZONTAL);
        text.setPadding(dp(8), dp(2), dp(8), dp(3));
        text.setBackground(Ui.rounded(c, Ui.CARD, 12));
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        tp.topMargin = dp(4);
        box.addView(text, tp);
        return box;
    }

    /** A hint, not a menu: the actions pop halfway out with "Halt mich" and slide back. Can't be touched. */
    void peek(int cx, int cy, boolean onRight, List<Action> list) {
        if (win != null) return;
        open(cx, cy, onRight, list, null, null);
        if (win == null) return;
        final FrameLayout w = win;
        WindowManager.LayoutParams p = (WindowManager.LayoutParams) w.getLayoutParams();
        p.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        try {
            wm.updateViewLayout(w, p);
        } catch (RuntimeException e) {
            close(false);
            return;
        }
        for (int i = 0; i < items.size(); i++) {
            View it = items.get(i);
            float[] t = targets.get(i);
            float hx = size / 2f + (t[0] - size / 2f) * 0.62f, hy = size / 2f + (t[1] - size / 2f) * 0.62f;
            it.animate().cancel();
            it.animate().x(hx - dp(42)).y(hy - dp(26)).scaleX(0.72f).scaleY(0.72f).alpha(0.9f)
                    .setStartDelay(40L * i).setDuration(360).setInterpolator(new OvershootInterpolator(2f))
                    .setUpdateListener(an -> glow.invalidate()).start();
        }
        TextView hint = Ui.text(c, "Tipp mich", 13, Ui.ON_ACCENT);
        hint.setPadding(dp(10), dp(4), dp(10), dp(4));
        hint.setBackground(Ui.rounded(c, EddiePrefs.avatarColor(c), 12));
        hint.measure(0, 0);
        w.addView(hint, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT));
        float beside = onRight ? size / 2f - dp(36) - hint.getMeasuredWidth() : size / 2f + dp(36);
        hint.setX(beside);
        hint.setY(size / 2f - hint.getMeasuredHeight() / 2f);
        hint.setAlpha(0f);
        hint.animate().alpha(1f).setDuration(300).start();
        w.postDelayed(() -> {
            if (win == w) close(true);
        }, 1900);
    }

    /** The finger moved while held (screen coordinates): highlight what is under it. */
    void hover(float rawX, float rawY) {
        if (win == null) return;
        float x = rawX - originX, y = rawY - originY;
        int best = -1;
        float nearest = dp(40);
        for (int i = 0; i < targets.size(); i++) {
            float d = (float) Math.hypot(x - targets.get(i)[0], y - targets.get(i)[1]);
            if (d < nearest) {
                nearest = d;
                best = i;
            }
        }
        if (best == hovered) return;
        if (hovered >= 0) items.get(hovered).animate().scaleX(1f).scaleY(1f).setStartDelay(0).setDuration(120).start();
        hovered = best;
        if (best >= 0) {
            items.get(best).animate().scaleX(1.22f).scaleY(1.22f).setStartDelay(0).setDuration(140)
                    .setInterpolator(new OvershootInterpolator(3f)).start();
            items.get(best).performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
        }
        glow.invalidate();
    }

    /** The finger was lifted: run what it is on, or stay open for a tap. */
    void release() {
        if (win != null && hovered >= 0) pick(hovered);
    }

    private void pick(int i) {
        Action a = actions.get(i);
        close(true);
        a.run.run();
    }

    void close(boolean animate) {
        if (win == null) return;
        final FrameLayout w = win;
        win = null;
        hovered = -1;
        glow.stop();
        Runnable remove = () -> {
            try {
                wm.removeView(w);
            } catch (RuntimeException ignored) {
            }
        };
        if (animate) {
            for (View it : items) {
                it.animate().x(size / 2f - it.getWidth() / 2f).y(size / 2f - dp(26)).scaleX(0.2f).scaleY(0.2f)
                        .alpha(0f).setStartDelay(0).setDuration(180).start();
            }
            w.animate().alpha(0f).setDuration(200).withEndAction(remove).start();
        } else {
            remove.run();
        }
        Runnable closed = onClosed;
        onClosed = null;
        if (closed != null) closed.run();
    }

    /** The pulse rings around Eddie and the lines to each action. */
    private final class Glow extends View {
        private final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG), line = new Paint(Paint.ANTI_ALIAS_FLAG),
                halo = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final int accent;
        private ValueAnimator pulse;
        private float t;

        Glow(Context c) {
            super(c);
            accent = EddiePrefs.avatarColor(c);
            ring.setStyle(Paint.Style.STROKE);
            ring.setStrokeWidth(dp(2));
            line.setStrokeWidth(dp(1.5f));
            line.setStrokeCap(Paint.Cap.ROUND);
        }

        void start() {
            pulse = ValueAnimator.ofFloat(0f, 1f);
            pulse.setDuration(1400);
            pulse.setRepeatCount(ValueAnimator.INFINITE);
            pulse.addUpdateListener(a -> {
                t = (float) a.getAnimatedValue();
                invalidate();
            });
            pulse.start();
        }

        void stop() {
            if (pulse != null) pulse.cancel();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f;
            halo.setShader(new RadialGradient(cx, cy, dp(160), new int[]{0xB0000000, 0x80000000, 0}, new float[]{0f, 0.6f, 1f}, Shader.TileMode.CLAMP));
            canvas.drawCircle(cx, cy, dp(160), halo); // keeps the labels readable on any app
            halo.setShader(new RadialGradient(cx, cy, dp(120), Theme.withAlpha(accent, 0x55), 0, Shader.TileMode.CLAMP));
            canvas.drawCircle(cx, cy, dp(120), halo);
            for (int k = 0; k < 2; k++) {
                float p = (t + k * 0.5f) % 1f;
                ring.setColor(Theme.withAlpha(accent, (int) (0xAA * (1 - p))));
                canvas.drawCircle(cx, cy, dp(38) + p * dp(70), ring);
            }
            for (int i = 0; i < items.size(); i++) {
                View it = items.get(i);
                float ix = it.getX() + it.getWidth() / 2f, iy = it.getY() + dp(26);
                boolean hot = i == hovered;
                int color = actions.get(i).color;
                line.setColor(Theme.withAlpha(color, (int) ((hot ? 0xFF : 0x77) * it.getAlpha())));
                float dx = ix - cx, dy = iy - cy, length = (float) Math.hypot(dx, dy);
                if (length < dp(40)) continue;
                float sx = cx + dx / length * dp(36), sy = cy + dy / length * dp(36);
                float ex = ix - dx / length * dp(28), ey = iy - dy / length * dp(28);
                canvas.drawLine(sx, sy, ex, ey, line);
                float s = (t * 1.6f + i * 0.17f) % 1f;
                line.setColor(Theme.withAlpha(0xFFFFFFFF, (int) (0xCC * it.getAlpha())));
                canvas.drawCircle(sx + (ex - sx) * s, sy + (ey - sy) * s, dp(hot ? 2.5f : 1.6f), line);
            }
        }
    }
}
