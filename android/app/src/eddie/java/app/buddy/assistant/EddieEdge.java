package app.buddy.assistant;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Display;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Eddie at the edge of the display. A tap brings him out and spreads his actions around him; a tap on him once he is
 * out opens the chat. Pulled out and held, the actions open under the finger and letting go on one runs it. Pulled
 * further, or up and down, he comes loose as a drop ({@link EddieDrop}), can be thrown to either edge and is sucked
 * onto it.
 */
final class EddieEdge implements EddieDrop.Watch {
    private static EddieEdge current;
    /** "Schließen": gone until the app is opened again. */
    static boolean dismissed;
    /** Our own screens in front: he doesn't stand over his own buttons. */
    private static int screens;

    private static final int FIGURE = 54, PEEK_W = 40, PEEK_H = 104, OUT_W = 104, OUT_H = 148, LOOSE = 76;
    /** The bay he is stuck in while he only peeks: depth and height. */
    private static final int REST_DEPTH = 36, REST_HEIGHT = 62;
    private static final int TAP = 0, PULL = 1, CARRY = 2, HELD = 3;

    private final Context context;
    private final WindowManager windows;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final EddieRadialMenu menu;
    private final int type;
    private Bay bay;
    private EddieFigure figure;
    private WindowManager.LayoutParams params;
    private ValueAnimator motion;
    /** The window over the whole screen while he is loose. */
    private EddieDrop drop;
    private boolean left;
    /** How far down the screen he sits, as a share of its height. */
    private float at;
    /** 0 peeking, 1 out of the edge. */
    private float out, downX, downY, downOut, lastX, lastY, stillX, stillY;
    private int gesture;
    /** Off the edge, in the hand or in the air. */
    private boolean loose;
    /** The menu shows him in its middle: the handle draws nothing meanwhile. */
    private boolean bare;
    /** The finger's last moments: time, x, y — for the throw. */
    private final ArrayDeque<float[]> trail = new ArrayDeque<>();
    private final Runnable hold = this::onHold;
    private final Runnable still = this::onStill;
    private final Runnable retract = this::retract;

    private EddieEdge(Context context, int type) {
        this.context = context;
        this.type = type;
        windows = context.getSystemService(WindowManager.class);
        menu = new EddieRadialMenu(context, windows, type);
        left = EddiePrefs.flag(context, "edgeLeft", false);
        at = EddiePrefs.sp(context).getFloat("edgeAt", 0.4f);
    }

    static boolean screenShown() {
        return screens > 0;
    }

    /** From the app's start on: away while one of our screens shows, back when it is gone. */
    static void watch(Application app) {
        app.registerActivityLifecycleCallbacks(new Application.ActivityLifecycleCallbacks() {
            @Override
            public void onActivityStarted(Activity a) {
                if (screens++ == 0) remove();
            }

            @Override
            public void onActivityStopped(Activity a) {
                if (--screens == 0) {
                    EddieLauncher.apply(a.getApplicationContext());
                    refresh(a.getApplicationContext());
                }
            }

            @Override
            public void onActivityCreated(Activity a, Bundle state) {
            }

            @Override
            public void onActivityResumed(Activity a) {
            }

            @Override
            public void onActivityPaused(Activity a) {
            }

            @Override
            public void onActivitySaveInstanceState(Activity a, Bundle out) {
            }

            @Override
            public void onActivityDestroyed(Activity a) {
            }
        });
    }

    /** Show or remove the handle as the settings and permissions say. */
    static void refresh(Context c) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            new Handler(Looper.getMainLooper()).post(() -> refresh(c));
            return;
        }
        remove();
        if (screens > 0 || dismissed || !EddiePrefs.flag(c, "edge", true)) return;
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
        EddieEdge gone = current;
        current = null;
        gone.main.removeCallbacksAndMessages(null);
        if (gone.motion != null) gone.motion.cancel();
        gone.menu.close(false);
        gone.clearDrop();
        if (gone.bay != null && gone.bay.isAttachedToWindow()) gone.windows.removeView(gone.bay);
    }

    private void clearDrop() {
        if (drop != null && drop.isAttachedToWindow()) windows.removeView(drop);
        drop = null;
    }

    private int dp(float v) {
        return Math.round(v * context.getResources().getDisplayMetrics().density);
    }

    private Rect screen() {
        return windows.getMaximumWindowMetrics().getBounds();
    }

    /** His height on the screen, kept clear of the top and the bottom. */
    private int centreY() {
        int h = screen().height();
        return Math.round(Math.max(dp(90), Math.min(h - dp(90), at * h)));
    }

    /**
     * The window at the edge: a small one while Eddie only peeks out, a larger one while he is out, a round one while
     * he is loose. At the edge it draws the bay he sits in, grown out of the edge with soft shoulders.
     */
    private final class Bay extends FrameLayout {
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path shape = new Path();

        Bay() {
            super(context);
            setWillNotDraw(false);
            setContentDescription("Eddie");
            figure = new EddieFigure(context);
            addView(figure, new FrameLayout.LayoutParams(dp(FIGURE), dp(FIGURE), Gravity.TOP | Gravity.LEFT));
        }

        @Override
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            super.onLayout(changed, l, t, r, b);
            // without this, pulling from the edge would be Android's back gesture
            setSystemGestureExclusionRects(Collections.singletonList(new Rect(0, 0, r - l, b - t)));
            place();
        }

        @Override
        protected void onConfigurationChanged(Configuration config) {
            super.onConfigurationChanged(config);
            // turned or folded: back to the same side and height
            post(() -> {
                if (current == EddieEdge.this && !loose) dock(params.width);
            });
        }

        /** Where Eddie is for the current progress: half behind the edge at 0, in his bay at 1, in the middle when loose. */
        void place() {
            if (loose) {
                figure.setTranslationX((getWidth() - dp(FIGURE)) / 2f);
            } else {
                float inward = dp(4) + out * dp(38);
                figure.setTranslationX((left ? inward : getWidth() - inward) - dp(FIGURE) / 2f);
            }
            figure.setTranslationY((getHeight() - dp(FIGURE)) / 2f);
            // peeking, he looks into the screen and leans a little
            float peeking = loose ? 0 : Math.max(0, 1 - out);
            figure.look((left ? 9 : -9) * peeking);
            figure.setRotation((left ? 14 : -14) * peeking);
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            if (bare || loose) return; // loose, the drop draws him
            fill.setColor(Ui.CARD);
            fill.setShadowLayer(dp(6), 0, dp(2), 0x55000000);
            float cy = getHeight() / 2f;
            // stuck to the edge even while he only peeks
            float depth = dp(REST_DEPTH) + out * dp(82 - REST_DEPTH);
            float half = (dp(REST_HEIGHT) + Math.min(out, 1) * dp(92 - REST_HEIGHT)) / 2f, shoulder = Math.min(dp(20), depth / 2);
            float top = cy - half, bottom = cy + half;
            float corner = Math.max(0, Math.min(half, depth - shoulder));
            shape.reset();
            // u counts from the edge inwards, so that one path serves both sides
            moveTo(0, top - shoulder);
            quad(0, top, shoulder, top);
            line(depth - corner, top);
            curve(depth - corner * 0.45f, top, depth, top + corner * 0.45f, depth, top + corner);
            line(depth, bottom - corner);
            curve(depth, bottom - corner * 0.45f, depth - corner * 0.45f, bottom, depth - corner, bottom);
            line(shoulder, bottom);
            quad(0, bottom, 0, bottom + shoulder);
            shape.close();
            canvas.drawPath(shape, fill);
        }

        private float x(float u) {
            return left ? u : getWidth() - u;
        }

        private void moveTo(float u, float y) {
            shape.moveTo(x(u), y);
        }

        private void line(float u, float y) {
            shape.lineTo(x(u), y);
        }

        private void quad(float cu, float cy, float u, float y) {
            shape.quadTo(x(cu), cy, x(u), y);
        }

        private void curve(float au, float ay, float bu, float by, float u, float y) {
            shape.cubicTo(x(au), ay, x(bu), by, x(u), y);
        }
    }

    private void showHandle() {
        bay = new Bay();
        params = new WindowManager.LayoutParams(dp(PEEK_W), dp(PEEK_H), type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        // positions are screen coordinates, bars and cutout included: the finger and the window agree
        params.gravity = Gravity.TOP | Gravity.LEFT;
        params.setFitInsetsTypes(0);
        params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        params.x = left ? 0 : screen().width() - params.width;
        params.y = centreY() - params.height / 2;
        bay.setOnTouchListener(this::touch);
        windows.addView(bay, params);
        // once, so people find the menu: it pops halfway out
        if (!EddiePrefs.flag(context, "edgeHint2", false)) {
            main.postDelayed(() -> {
                if (current != this || menu.isOpen() || out > 0 || loose) return;
                EddiePrefs.setFlag(context, "edgeHint2", true);
                settle(1);
                main.postDelayed(() -> {
                    if (current != this || menu.isOpen()) return;
                    menu.peek(menuX(), centreY(), !left, actions());
                }, 400);
            }, 900);
        }
    }

    /** Put the window at its edge in the given width (small or large). */
    private void dock(int width) {
        boolean large = width >= dp(OUT_W);
        params.width = dp(large ? OUT_W : PEEK_W);
        params.height = dp(large ? OUT_H : PEEK_H);
        params.x = left ? 0 : screen().width() - params.width;
        params.y = centreY() - params.height / 2;
        windows.updateViewLayout(bay, params);
        bay.place();
    }

    private void grow(boolean large) {
        if (!loose && params.width != dp(large ? OUT_W : PEEK_W)) dock(dp(large ? OUT_W : PEEK_W));
    }

    private void track(float x, float y) {
        float now = SystemClock.uptimeMillis();
        trail.addLast(new float[]{now, x, y});
        while (trail.size() > 2 && now - trail.peekFirst()[0] > 110) trail.removeFirst();
        lastX = x;
        lastY = y;
    }

    private boolean touch(View view, MotionEvent e) {
        float x = e.getRawX(), y = e.getRawY();
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_OUTSIDE:
                if (!menu.isOpen() && !loose) settle(0);
                return false;
            case MotionEvent.ACTION_DOWN:
                if (motion != null) motion.cancel();
                main.removeCallbacks(retract);
                downX = x;
                downY = y;
                downOut = out;
                trail.clear();
                track(x, y);
                figure.animate().scaleX(1.1f).scaleY(1.1f).setDuration(140).start();
                if (loose) { // caught in the air
                    gesture = CARRY;
                    if (drop != null) drop.grab(x, y);
                    return true;
                }
                gesture = TAP;
                main.postDelayed(hold, ViewConfiguration.getLongPressTimeout());
                return true;
            case MotionEvent.ACTION_MOVE: {
                track(x, y);
                float dx = x - downX, dy = y - downY, inward = left ? dx : -dx;
                if (gesture == HELD) {
                    // far beyond the actions he comes loose again; otherwise the finger picks one
                    if (Math.hypot(x - menuX(), y - centreY()) > dp(290)) {
                        menu.close(false);
                        carry(x, y);
                    } else {
                        menu.hover(x, y);
                    }
                    return true;
                }
                if (gesture == TAP) {
                    if (Math.hypot(dx, dy) <= ViewConfiguration.get(context).getScaledTouchSlop()) return true;
                    main.removeCallbacks(hold);
                    if (Math.abs(dx) > Math.abs(dy) && (inward > 0 || downOut > 0.5f)) {
                        gesture = PULL;
                        stillX = x;
                        stillY = y;
                        main.postDelayed(still, 260);
                    } else {
                        carry(x, y);
                    }
                }
                if (gesture == PULL) {
                    if (inward > dp(130) || Math.abs(dy) > dp(56)) {
                        carry(x, y);
                        return true;
                    }
                    grow(true);
                    out = Math.max(0, Math.min(1.12f, downOut + inward / dp(64)));
                    bay.place();
                    if (Math.hypot(x - stillX, y - stillY) > ViewConfiguration.get(context).getScaledTouchSlop()) {
                        stillX = x;
                        stillY = y;
                        main.removeCallbacks(still);
                        main.postDelayed(still, 260);
                    }
                } else if (gesture == CARRY && drop != null) {
                    drop.hold(x, y);
                }
                return true;
            }
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL: {
                main.removeCallbacks(hold);
                main.removeCallbacks(still);
                figure.animate().scaleX(1f).scaleY(1f).setDuration(140).start();
                boolean up = e.getActionMasked() == MotionEvent.ACTION_UP;
                if (gesture == HELD) {
                    if (up) menu.release();
                } else if (gesture == CARRY) {
                    fling();
                } else if (gesture == PULL) {
                    settle(out > (downOut > 0.5f ? 0.65f : 0.35f) ? 1 : 0);
                } else if (up) {
                    // a tap: out he opens the chat, peeking he comes out with his actions
                    if (downOut > 0.5f) {
                        chat();
                        settle(0);
                    } else {
                        settle(1);
                        openMenu();
                    }
                }
                return true;
            }
            default:
                return false;
        }
    }

    /** Pulled out and held still: the actions open under the finger. */
    private void onStill() {
        if (gesture != PULL || out < 0.6f) return;
        gesture = HELD;
        figure.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
        settle(1);
        openMenu();
        menu.hover(lastX, lastY);
    }

    private void onHold() {
        if (gesture != TAP) return;
        gesture = HELD;
        figure.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
        if (out < 1) settle(1);
        openMenu();
    }

    /** Off the edge and into the hand. */
    private void carry(float x, float y) {
        main.removeCallbacks(hold);
        main.removeCallbacks(still);
        main.removeCallbacks(retract);
        if (motion != null) motion.cancel();
        float inward = dp(4) + out * dp(38); // where his middle is right now
        clearDrop();
        Rect s = screen();
        drop = new EddieDrop(context, s.width(), s.height(), this);
        drop.lift(left ? inward : s.width() - inward, centreY(), x, y, () -> {
            // the bay goes only once the drop is up, or he would blink
            if (current != this || !loose) return;
            bare = true;
            figure.setAlpha(0f);
            bay.invalidate();
            params.width = params.height = dp(LOOSE);
        });
        try {
            windows.addView(drop, sky());
        } catch (RuntimeException e) { // the overlay permission or the service went away meanwhile
            drop = null;
            return;
        }
        gesture = CARRY;
        loose = true;
        out = 0;
        figure.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
    }

    /** The whole screen, for looking only: touches go to the handle below. */
    private WindowManager.LayoutParams sky() {
        Rect s = screen();
        WindowManager.LayoutParams p = new WindowManager.LayoutParams(s.width(), s.height(), type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        p.gravity = Gravity.TOP | Gravity.LEFT;
        p.setFitInsetsTypes(0);
        p.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        return p;
    }

    /** The handle, unseen, stays under the drop, so that he can be caught in the air. */
    @Override
    public void moved(float x, float y) {
        if (current != this || !loose || !bare) return;
        params.x = Math.round(x - params.width / 2f);
        params.y = Math.round(y - params.height / 2f);
        windows.updateViewLayout(bay, params);
    }

    /** Let go in the air: the drop flies on with the finger's speed. */
    private void fling() {
        float vx = 0, vy = 0;
        float[] first = trail.peekFirst(), last = trail.peekLast();
        if (first != null && last != null && last[0] > first[0] && SystemClock.uptimeMillis() - last[0] < 120) {
            vx = (last[1] - first[1]) / (last[0] - first[0]) * 1000;
            vy = (last[2] - first[2]) / (last[0] - first[0]) * 1000;
        }
        if (drop != null) drop.fly(vx, vy);
    }

    /** Sucked onto the edge: the bay takes over from the drop, then draws in until he only peeks. */
    @Override
    public void landed(boolean toLeft, float y) {
        if (current != this || !loose) return;
        loose = false;
        left = toLeft;
        at = y / screen().height();
        EddiePrefs.sp(context).edit().putFloat("edgeAt", at).putBoolean("edgeLeft", left).apply();
        bare = false;
        figure.setAlpha(1f);
        out = 1;
        dock(dp(OUT_W));
        bay.invalidate();
        bay.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
        EddieDrop gone = drop; // a moment longer, until the bay is drawn
        if (gone != null) gone.postDelayed(() -> {
            if (drop == gone) clearDrop();
        }, 48);
        main.postDelayed(retract, 550);
    }

    /** He slips back, unless his menu is open. */
    private void retract() {
        if (!menu.isOpen()) settle(0);
    }

    /** Eddie's centre once he is out, across the screen. */
    private int menuX() {
        return left ? dp(42) : screen().width() - dp(42);
    }

    private List<EddieRadialMenu.Action> actions() {
        List<EddieRadialMenu.Action> list = new ArrayList<>();
        list.add(new EddieRadialMenu.Action(R.drawable.ic_eddie, "Eddie", EddiePrefs.avatarColor(context), ways(EddieViews.EDDIE)));
        List<EddieRadialMenu.Action> code = ways(EddieViews.CODE);
        // the sessions on the PC, carried on from the phone in the Claude app
        code.add(new EddieRadialMenu.Action(R.drawable.ms_devices, "Am PC", 0xFFF0C27C, () -> EddieClaude.code(context)));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_terminal, "Claude Code", 0xFFFF8A14, code));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_ask, "Fragen", 0xFF2E90FF, asking()));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_close, "Schließen", 0xFFA3A3AD, () -> {
            dismissed = true;
            remove();
        }));
        return list;
    }

    /** "Fragen": a new chat in the Claude app, spoken, or about a part of the screen. */
    private List<EddieRadialMenu.Action> asking() {
        List<EddieRadialMenu.Action> list = new ArrayList<>();
        list.add(new EddieRadialMenu.Action(R.drawable.ms_mic, "Sprechen", 0xFFF23FB6, () -> start(EddieAskActivity.talk(context))));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_forum, "Chat", 0xFF2E90FF, () -> EddieClaude.ask(context, "")));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_crop, "Ausschnitt", 0xFF86E01E, () -> look(EddieCropActivity.ASK)));
        return list;
    }

    /** What can be done with Eddie or Claude Code: the outer ring. */
    private List<EddieRadialMenu.Action> ways(int way) {
        List<EddieRadialMenu.Action> list = new ArrayList<>();
        list.add(new EddieRadialMenu.Action(R.drawable.ms_mic, "Sprechen", 0xFFF23FB6,
                () -> start(chatOf(way).putExtra(EddieChatActivity.EXTRA_TALK, true))));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_forum, "Chat", 0xFF2E90FF, () -> start(chatOf(way))));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_crop, "Ausschnitt", 0xFF86E01E, () -> look(way)));
        return list;
    }

    private Intent chatOf(int way) {
        return way == EddieViews.CODE ? EddieChatActivity.code(context) : new Intent(context, EddieChatActivity.class);
    }

    private void openMenu() {
        grow(true);
        bare = true;
        figure.setAlpha(0f);
        bay.invalidate();
        menu.open(menuX(), centreY(), !left, actions(), this::chat, () -> {
            bare = false;
            if (current != this) return;
            figure.setAlpha(1f);
            bay.invalidate();
            settle(0);
        });
    }

    /** Spring to peeking (0) or out (1). */
    private void settle(float to) {
        main.removeCallbacks(retract);
        if (motion != null) motion.cancel();
        if (loose) return;
        if (to > 0) grow(true);
        float from = out;
        motion = ValueAnimator.ofFloat(0f, 1f);
        motion.setDuration(to > from ? 340 : 220);
        motion.setInterpolator(to > from ? new OvershootInterpolator(1.4f) : new DecelerateInterpolator(1.6f));
        motion.addUpdateListener(a -> {
            if (current != this || loose) return;
            out = Math.max(0, from + (to - from) * (float) a.getAnimatedValue());
            bay.place();
            if (a.getAnimatedFraction() >= 1f) {
                if (out <= 0.02f) grow(false);
                else main.postDelayed(retract, 6000);
            }
        });
        motion.start();
    }

    private void start(Intent intent) {
        try {
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        } catch (RuntimeException e) {
            Toast.makeText(context, "Das ging nicht: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void chat() {
        start(new Intent(context, EddieChatActivity.class));
    }

    /** "Ausschnitt": a picture of what's on the screen, to mark a part of and ask about. */
    private void look(int to) {
        if (!EddiePhone.available()) {
            Toast.makeText(context, "Dafür braucht Eddie die Bedienungshilfe", Toast.LENGTH_LONG).show();
            start(new Intent(context, EddiePairActivity.class));
            return;
        }
        if (bay != null) bay.setVisibility(View.INVISIBLE);
        main.postDelayed(() -> new Thread(() -> {
            try {
                EddieCropActivity.open(context, EddiePhone.grab(), "screen", null, to);
            } catch (Exception e) {
                main.post(() -> Toast.makeText(context, e.getMessage(), Toast.LENGTH_LONG).show());
            }
            main.post(() -> {
                if (bay != null) bay.setVisibility(View.VISIBLE);
            });
        }, "eddie-look").start(), 320);
    }
}
