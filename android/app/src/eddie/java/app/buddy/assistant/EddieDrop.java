package app.buddy.assistant;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.os.SystemClock;
import android.view.Gravity;
import android.widget.FrameLayout;

/**
 * Eddie off the edge: a free drop over the whole screen that follows the finger on a spring, stretches the way he
 * flies and, near an edge, grows a neck towards it until he is sucked on. The same shapes and springs as the dock on
 * the computer (desktop/src/renderer/dock.tsx). Positions inside are in dp.
 */
final class EddieDrop extends FrameLayout {
    /** His middle is this far from the edge once he is stuck to it; also the drop's radius there. */
    static final float STUCK = 42;
    private static final float FREE = 34, REACH = 70, FIGURE = 54;

    /** Told in screen pixels where the drop is and where it came to rest. */
    interface Watch {
        void moved(float x, float y);

        void landed(boolean left, float y);
    }

    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path shape = new Path();
    private final RectF oval = new RectF();
    private final Runnable tick = this::tick;
    private final EddieFigure figure;
    private final Watch watch;
    private final float density, width, height;
    private float x, y, vx, vy, offX, offY, fingerX, fingerY, aimX, aimY;
    private boolean flying, aimLeft, done;
    private long last, since;
    /** Run once, as soon as the first picture is up. */
    private Runnable shown;

    EddieDrop(Context c, int screenWidth, int screenHeight, Watch watch) {
        super(c);
        this.watch = watch;
        density = c.getResources().getDisplayMetrics().density;
        width = screenWidth / density;
        height = screenHeight / density;
        setWillNotDraw(false);
        figure = new EddieFigure(c);
        figure.mood(EddieFigure.HAPPY);
        addView(figure, new LayoutParams(Math.round(px(FIGURE)), Math.round(px(FIGURE)), Gravity.TOP | Gravity.LEFT));
    }

    /** Off the edge: starts where Eddie sits and is drawn to the finger. Screen pixels. */
    void lift(float fromX, float fromY, float toFingerX, float toFingerY, Runnable onShown) {
        x = fromX / density;
        y = fromY / density;
        shown = onShown;
        grab(toFingerX, toFingerY);
        place();
    }

    /** Taken (again) by the finger, also in mid-air. */
    void grab(float atX, float atY) {
        hold(atX, atY);
        offX = x - fingerX;
        offY = y - fingerY;
        flying = false;
    }

    void hold(float atX, float atY) {
        fingerX = atX / density;
        fingerY = atY / density;
    }

    /** Let go with the finger's speed (pixels per second): to the edge he was thrown at, or the nearer one. */
    void fly(float throwX, float throwY) {
        float tx = throwX / density, ty = throwY / density;
        if (Math.abs(tx) > Math.abs(vx)) vx = tx;
        if (Math.abs(ty) > Math.abs(vy)) vy = ty;
        aimLeft = Math.abs(tx) > 450 ? tx < 0 : x < width / 2;
        aimX = aimLeft ? STUCK : width - STUCK;
        aimY = Math.max(90, Math.min(height - 90, y + ty * 0.12f));
        flying = true;
        since = SystemClock.uptimeMillis();
    }

    private void tick() {
        if (done) return;
        long now = SystemClock.uptimeMillis();
        float rest = Math.min(now - last, 48) / 1000f;
        last = now;
        while (rest > 0) {
            float dt = Math.min(rest, 1 / 240f);
            rest -= dt;
            if (flying) {
                vx += (150 * (aimX - x) - 19 * vx) * dt;
                vy += (150 * (aimY - y) - 21 * vy) * dt;
            } else {
                float fade = (float) Math.exp(-dt * 9);
                offX *= fade;
                offY *= fade;
                vx += (900 * (fingerX + offX - x) - 46 * vx) * dt;
                vy += (900 * (fingerY + offY - y) - 46 * vy) * dt;
            }
            x += vx * dt;
            y += vy * dt;
            if (flying) { // against the wall, not through it
                float near = aimLeft ? STUCK - 6 : width - STUCK + 6;
                if (aimLeft ? x < near : x > near) {
                    x = near;
                    vx *= -0.2f;
                }
            }
        }
        place();
        watch.moved(x * density, y * density);
        if (flying && (!ValueAnimator.areAnimatorsEnabled() || now - since > 2500
                || Math.abs(x - aimX) < 0.8f && Math.abs(y - aimY) < 0.8f && Math.hypot(vx, vy) < 14)) {
            done = true;
            watch.landed(aimLeft, aimY * density);
            return;
        }
        postOnAnimation(tick);
    }

    private void place() {
        figure.setTranslationX(px(x - FIGURE / 2));
        figure.setTranslationY(px(y - FIGURE / 2));
        invalidate();
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        last = SystemClock.uptimeMillis();
        postOnAnimation(tick);
    }

    @Override
    protected void onDetachedFromWindow() {
        done = true;
        removeCallbacks(tick);
        super.onDetachedFromWindow();
    }

    private float px(float dp) {
        return dp * density;
    }

    /** {@code u} counts from the nearer edge inwards, so that one path serves both sides. */
    private float side(boolean left, float u) {
        return px(left ? u : width - u);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        fill.setColor(Ui.CARD);
        fill.setShadowLayer(px(6), 0, px(2), 0x55000000);
        boolean left = x < width / 2;
        float u = left ? x : width - x;
        float attach = Math.max(0, Math.min(1, 1 - (u - STUCK) / REACH));
        float r = FREE + (STUCK - FREE) * attach;
        if (attach <= 0) { // free: round, stretched the way he flies
            float stretch = Math.min((float) Math.hypot(vx, vy) * 0.00012f, 0.22f);
            float rx = px(r * (1 + stretch)), ry = px(r * (1 - stretch * 0.6f));
            canvas.save();
            canvas.rotate((float) Math.toDegrees(Math.atan2(vy, vx)), px(x), px(y));
            oval.set(px(x) - rx, px(y) - ry, px(x) + rx, px(y) + ry);
            canvas.drawOval(oval, fill);
            canvas.restore();
        } else { // near the edge: a neck reaches for it and widens into the bay
            double phi = 0.35 + (Math.PI / 2 - 0.35) * attach;
            float base = (float) (3 + (r + 17) * Math.pow(attach, 1.6));
            float from = u - r * (float) Math.cos(phi);
            float high = r * (float) Math.sin(phi);
            float pull = Math.max(Math.min(from, r) * 0.55f, 0);
            float tx = -(float) Math.sin(phi) * pull, ty = (float) Math.cos(phi) * pull;
            float angle = (float) Math.toDegrees(phi);
            shape.reset();
            shape.moveTo(side(left, -2), px(y - base));
            shape.cubicTo(side(left, 0), px(y - base * 0.45f), side(left, from + tx), px(y - high + ty), side(left, from), px(y - high));
            oval.set(px(x - r), px(y - r), px(x + r), px(y + r));
            shape.arcTo(oval, left ? 180 + angle : -angle, left ? 360 - 2 * angle : 2 * angle - 360, false);
            shape.cubicTo(side(left, from + tx), px(y + high - ty), side(left, 0), px(y + base * 0.45f), side(left, -2), px(y + base));
            shape.close();
            canvas.drawPath(shape, fill);
        }
        if (shown != null) {
            post(shown);
            shown = null;
        }
    }
}
