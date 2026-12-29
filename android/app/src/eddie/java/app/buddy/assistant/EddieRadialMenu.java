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
 * Buddy's hold menu in Eddie's style (after Buddy's RadialMenu, Apache 2.0), in two rings: around Eddie the three ways
 * (Eddie, Claude Code, Fragen) and "Schließen"; choosing a way opens a second ring with what to do (chat, speak, a part
 * of the screen, for Claude Code also the PC). Slide onto one and let go, or let go and tap; a tap on Eddie in the
 * middle opens the chat.
 */
final class EddieRadialMenu {
    static final class Action {
        final int icon, color;
        final String label;
        final Runnable run;
        /** The outer ring this one opens, or null if it does something itself. */
        final List<Action> more;

        Action(int icon, String label, int color, Runnable run) {
            this.icon = icon;
            this.label = label;
            this.color = color;
            this.run = run;
            this.more = null;
        }

        Action(int icon, String label, int color, List<Action> more) {
            this.icon = icon;
            this.label = label;
            this.color = color;
            this.run = null;
            this.more = more;
        }
    }

    /** One action on the screen: where it stands, as an angle from the horizontal into the screen (down is positive). */
    private static final class Spot {
        final Action action;
        final View view;
        final float x, y, angle;

        Spot(Action action, View view, float x, float y, float angle) {
            this.action = action;
            this.view = view;
            this.x = x;
            this.y = y;
            this.angle = angle;
        }
    }

    /** Radii of the two rings: far enough apart that neighbours and their labels never touch. */
    private static final int INNER = 112, OUTER = 204;

    private final Context c;
    private final WindowManager wm;
    private final int type;
    private FrameLayout win;
    private Glow glow;
    private final List<Spot> ring = new ArrayList<>(), more = new ArrayList<>();
    /** The inner action whose outer ring is out. */
    private Spot parent, hovered;
    private int originX, originY, size;
    private boolean right;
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
        onClosed = closed;
        right = onRight;
        size = dp(2 * OUTER + 120); // the outer ring and its labels stay inside the window
        // near the top or the bottom the whole fan moves in, so that no action is off the screen
        int height = wm.getMaximumWindowMetrics().getBounds().height();
        cy = Math.max(dp(248), Math.min(height - dp(248), cy));
        originX = cx - size / 2;
        originY = cy - size / 2;
        win = new FrameLayout(c);
        win.setClipChildren(false);
        glow = new Glow(c);
        win.addView(glow, new FrameLayout.LayoutParams(size, size));
        int n = list.size();
        float span = Math.min(150f, 52f * (n - 1));
        for (int i = 0; i < n; i++) {
            // the first one on top on either side
            float angle = n == 1 ? 0 : -span / 2 + span * i / (n - 1);
            ring.add(place(list.get(i), angle, INNER, size / 2f, size / 2f, 25L * i));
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

    /** Put one action at {@code radius} from the middle, flying there from (fromX, fromY). */
    private Spot place(Action action, float angle, int radius, float fromX, float fromY, long delay) {
        double rad = Math.toRadians(angle);
        float x = size / 2f + (float) (Math.cos(rad) * dp(radius)) * (right ? -1 : 1);
        float y = size / 2f + (float) (Math.sin(rad) * dp(radius));
        View item = item(action);
        int w = dp(84), h = dp(92);
        win.addView(item, new FrameLayout.LayoutParams(w, h));
        item.setX(fromX - w / 2f);
        item.setY(fromY - dp(26));
        item.setScaleX(0.2f);
        item.setScaleY(0.2f);
        item.setAlpha(0f);
        Spot spot = new Spot(action, item, x, y, angle);
        item.setOnClickListener(v -> pick(spot));
        item.animate().x(x - w / 2f).y(y - dp(26)).scaleX(1f).scaleY(1f).alpha(1f)
                .setStartDelay(delay).setDuration(320).setInterpolator(new OvershootInterpolator(1.6f))
                .setUpdateListener(an -> glow.invalidate()).start();
        return spot;
    }

    /** The outer ring around one of the inner actions. */
    private void spread(Spot from) {
        if (parent == from || win == null) return;
        fold();
        parent = from;
        // fanned around the one it belongs to, but never so steep that it leaves the screen
        float middle = Math.max(-40f, Math.min(40f, from.angle));
        List<Action> list = from.action.more;
        for (int i = 0; i < list.size(); i++) {
            more.add(place(list.get(i), middle + (i - (list.size() - 1) / 2f) * 34f, OUTER, from.x, from.y, 30L * i));
        }
        for (Spot s : ring) if (s != from) s.view.animate().alpha(0.45f).setStartDelay(0).setDuration(160).start();
        from.view.animate().alpha(1f).setStartDelay(0).setDuration(160).start();
        from.view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
    }

    private void fold() {
        for (Spot s : more) {
            View gone = s.view;
            gone.setOnClickListener(null);
            gone.setClickable(false);
            gone.animate().alpha(0f).scaleX(0.4f).scaleY(0.4f).setStartDelay(0).setDuration(140)
                    .withEndAction(() -> {
                        if (gone.getParent() instanceof FrameLayout) ((FrameLayout) gone.getParent()).removeView(gone);
                    }).start();
        }
        more.clear();
        parent = null;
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
        for (int i = 0; i < ring.size(); i++) {
            View it = ring.get(i).view;
            float hx = size / 2f + (ring.get(i).x - size / 2f) * 0.62f, hy = size / 2f + (ring.get(i).y - size / 2f) * 0.62f;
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
        // past the half-popped actions, so it covers none of them
        float beside = onRight ? size / 2f - dp(112) - hint.getMeasuredWidth() : size / 2f + dp(112);
        hint.setX(beside);
        hint.setY(size / 2f - hint.getMeasuredHeight() / 2f);
        hint.setAlpha(0f);
        hint.animate().alpha(1f).setDuration(300).start();
        w.postDelayed(() -> {
            if (win == w) close(true);
        }, 1900);
    }

    /** The finger moved while held (screen coordinates): highlight what is under it, and open its outer ring. */
    void hover(float rawX, float rawY) {
        if (win == null) return;
        float x = rawX - originX, y = rawY - originY;
        Spot best = null;
        float nearest = dp(42);
        List<Spot> all = new ArrayList<>(ring);
        all.addAll(more);
        for (Spot s : all) {
            float d = (float) Math.hypot(x - s.x, y - s.y);
            if (d < nearest) {
                nearest = d;
                best = s;
            }
        }
        if (best == hovered) return;
        if (hovered != null) hovered.view.animate().scaleX(1f).scaleY(1f).setStartDelay(0).setDuration(120).start();
        hovered = best;
        if (best == null) {
            glow.invalidate();
            return;
        }
        if (ring.contains(best)) {
            if (best.action.more != null) spread(best);
            else fold();
        }
        best.view.animate().scaleX(1.22f).scaleY(1.22f).setStartDelay(0).setDuration(140)
                .setInterpolator(new OvershootInterpolator(3f)).start();
        best.view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
        glow.invalidate();
    }

    /** The finger was lifted: run what it is on, or stay open for a tap. */
    void release() {
        if (win != null && hovered != null && hovered.action.more == null) pick(hovered);
    }

    private void pick(Spot spot) {
        if (spot.action.more != null) {
            spread(spot);
            return;
        }
        close(true);
        spot.action.run.run();
    }

    void close(boolean animate) {
        if (win == null) return;
        final FrameLayout w = win;
        win = null;
        hovered = null;
        parent = null;
        glow.stop();
        Runnable remove = () -> {
            try {
                wm.removeView(w);
            } catch (RuntimeException ignored) {
            }
        };
        List<Spot> all = new ArrayList<>(ring);
        all.addAll(more);
        ring.clear();
        more.clear();
        if (animate) {
            for (Spot s : all) {
                View it = s.view;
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
            float reach = dp(parent == null ? 186 : 266);
            halo.setShader(new RadialGradient(cx, cy, reach, new int[]{0xB8000000, 0x90000000, 0}, new float[]{0f, 0.65f, 1f}, Shader.TileMode.CLAMP));
            canvas.drawCircle(cx, cy, reach, halo); // keeps the labels readable on any app
            halo.setShader(new RadialGradient(cx, cy, dp(120), Theme.withAlpha(accent, 0x55), 0, Shader.TileMode.CLAMP));
            canvas.drawCircle(cx, cy, dp(120), halo);
            for (int k = 0; k < 2; k++) {
                float p = (t + k * 0.5f) % 1f;
                ring.setColor(Theme.withAlpha(accent, (int) (0xAA * (1 - p))));
                canvas.drawCircle(cx, cy, dp(38) + p * dp(70), ring);
            }
            int i = 0;
            for (Spot s : EddieRadialMenu.this.ring) join(canvas, cx, cy, dp(36), s, i++);
            if (parent == null) return;
            float px = parent.view.getX() + parent.view.getWidth() / 2f, py = parent.view.getY() + dp(26);
            for (Spot s : more) join(canvas, px, py, dp(30), s, i++);
        }

        /** A glowing line from one point to an action, with a spark running along it. */
        private void join(Canvas canvas, float fromX, float fromY, float gap, Spot s, int i) {
            View it = s.view;
            float ix = it.getX() + it.getWidth() / 2f, iy = it.getY() + dp(26);
            boolean hot = s == hovered || s == parent;
            line.setColor(Theme.withAlpha(s.action.color, (int) ((hot ? 0xFF : 0x77) * it.getAlpha())));
            float dx = ix - fromX, dy = iy - fromY, length = (float) Math.hypot(dx, dy);
            if (length < gap + dp(34)) return;
            float sx = fromX + dx / length * gap, sy = fromY + dy / length * gap;
            float ex = ix - dx / length * dp(28), ey = iy - dy / length * dp(28);
            canvas.drawLine(sx, sy, ex, ey, line);
            float along = (t * 1.6f + i * 0.17f) % 1f;
            line.setColor(Theme.withAlpha(0xFFFFFFFF, (int) (0xCC * it.getAlpha())));
            canvas.drawCircle(sx + (ex - sx) * along, sy + (ey - sy) * along, dp(hot ? 2.5f : 1.6f), line);
        }
    }
}
