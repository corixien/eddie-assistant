package app.buddy.assistant;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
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

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Eddie at the edge of the display: he peeks out, is pulled out, and held (or tapped once he is out) he spreads his
 * actions around himself (Sprechen, Chat, Lokal Claude, Schau hier, Schließen). Dragged up or down he moves, dragged
 * across he changes sides.
 */
final class EddieEdge {
    private static EddieEdge current;
    /** "Schließen": gone until the app is opened again. */
    static boolean dismissed;
    /** Our own screens in front: he doesn't stand over his own buttons. */
    private static int screens;

    private static final int FIGURE = 54, PEEK_W = 34, PEEK_H = 72, OUT_W = 104, OUT_H = 148;
    private static final int TAP = 0, PULL = 1, MOVE = 2, HOLD = 3;

    private final Context context;
    private final WindowManager windows;
    private final int type;
    private final Handler main = new Handler(Looper.getMainLooper());
    private View handle;
    private boolean left;
    private int y;
    private Bay bay;
    private EddieFigure figure;
    private final EddieRadialMenu menu;
    private WindowManager.LayoutParams params;
    private ValueAnimator spring;
    /** 0 peeking, 1 out of the edge. */
    private float out, downX, downY, downOut;
    private int downAt, gesture;
    private final Runnable hold = this::onHold;
    private final Runnable retract = this::retract;

    private EddieEdge(Context context, int type) {
        this.context = context;
        this.type = type;
        windows = context.getSystemService(WindowManager.class);
        menu = new EddieRadialMenu(context, windows, type);
        left = EddiePrefs.flag(context, "edgeLeft", false);
        y = EddiePrefs.sp(context).getInt("edgeY", -dp(80));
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
                if (--screens == 0) refresh(a.getApplicationContext());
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
        current.main.removeCallbacksAndMessages(null);
        current.menu.close(false);
        current.take(current.handle);
        current = null;
    }

    private int dp(int v) {
        return Math.round(v * context.getResources().getDisplayMetrics().density);
    }

    private int gravity() {
        return (left ? Gravity.LEFT : Gravity.RIGHT) | Gravity.CENTER_VERTICAL;
    }

    private void take(View v) {
        if (v != null && v.isAttachedToWindow()) windows.removeView(v);
    }

    private WindowManager.LayoutParams params(int width, int height, int flags) {
        WindowManager.LayoutParams p = new WindowManager.LayoutParams(width, height, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | flags, PixelFormat.TRANSLUCENT);
        p.gravity = gravity();
        return p;
    }

    /**
     * The window at the edge: a small one while Eddie only peeks out, a larger one while he is out. It draws the
     * bay he sits in, grown out of the edge with soft shoulders.
     */
    private final class Bay extends FrameLayout {
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path shape = new Path();

        Bay() {
            super(context);
            setWillNotDraw(false);
            setContentDescription("Eddie öffnen");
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

        /** Where Eddie is for the current progress: half behind the edge at 0, in his bay at 1. */
        void place() {
            float inward = dp(4) + out * dp(38);
            float centre = left ? inward : getWidth() - inward;
            figure.setTranslationX(centre - dp(FIGURE) / 2f);
            figure.setTranslationY((getHeight() - dp(FIGURE)) / 2f);
            // peeking, he looks into the screen and leans a little
            float peeking = Math.max(0, 1 - out);
            figure.look((left ? 9 : -9) * peeking);
            figure.setRotation((left ? 14 : -14) * peeking);
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            if (out <= 0.02f) return;
            float depth = out * dp(82), half = (dp(40) + Math.min(out, 1) * dp(52)) / 2f, shoulder = Math.min(dp(20), depth / 2);
            float cy = getHeight() / 2f, top = cy - half, bottom = cy + half;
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
            fill.setColor(Ui.CARD);
            fill.setShadowLayer(dp(6), 0, dp(2), 0x55000000);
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
        params = params(dp(PEEK_W), dp(PEEK_H), WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH);
        params.y = y;
        bay.setOnTouchListener(this::touch);
        windows.addView(bay, params);
        handle = bay;
        // once, so people find the menu: it pops halfway out and says "Halt mich"
        if (!EddiePrefs.flag(context, "edgeHint", false)) {
            main.postDelayed(() -> {
                if (current != this || menu.isOpen() || out > 0) return;
                EddiePrefs.setFlag(context, "edgeHint", true);
                settle(1);
                main.postDelayed(() -> {
                    if (current != this || menu.isOpen()) return;
                    int[] at = centre();
                    menu.peek(at[0], at[1], !left, actions());
                }, 400);
            }, 900);
        }
    }

    private boolean touch(View view, MotionEvent e) {
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_OUTSIDE:
                if (!menu.isOpen()) settle(0);
                return false;
            case MotionEvent.ACTION_DOWN:
                downX = e.getRawX();
                downY = e.getRawY();
                downOut = out;
                downAt = y;
                gesture = TAP;
                main.removeCallbacks(retract);
                main.postDelayed(hold, ViewConfiguration.getLongPressTimeout());
                figure.animate().scaleX(1.1f).scaleY(1.1f).setDuration(140).start();
                return true;
            case MotionEvent.ACTION_MOVE: {
                if (gesture == HOLD) {
                    menu.hover(e.getRawX(), e.getRawY());
                    return true;
                }
                float dx = e.getRawX() - downX, dy = e.getRawY() - downY;
                float inward = left ? dx : -dx;
                if (gesture == TAP && Math.hypot(dx, dy) > ViewConfiguration.get(context).getScaledTouchSlop()) {
                    main.removeCallbacks(hold);
                    gesture = Math.abs(dx) > Math.abs(dy) ? PULL : MOVE;
                }
                if (gesture == PULL) {
                    grow(true);
                    out = Math.max(0, Math.min(1.12f, downOut + inward / dp(64)));
                    bay.place();
                } else if (gesture == MOVE) {
                    int width = windows.getMaximumWindowMetrics().getBounds().width();
                    boolean toLeft = e.getRawX() < width / 2f;
                    y = Math.round(downAt + dy);
                    params.y = y;
                    if (toLeft != left) {
                        left = toLeft;
                        params.gravity = gravity();
                        bay.place();
                    }
                    windows.updateViewLayout(bay, params);
                }
                return true;
            }
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL: {
                main.removeCallbacks(hold);
                figure.animate().scaleX(1f).scaleY(1f).setDuration(140).start();
                boolean up = e.getActionMasked() == MotionEvent.ACTION_UP;
                if (gesture == HOLD) {
                    if (up) menu.release();
                } else if (gesture == PULL) {
                    settle(out > (downOut > 0.5f ? 0.65f : 0.35f) ? 1 : 0);
                } else if (gesture == MOVE) {
                    EddiePrefs.sp(context).edit().putInt("edgeY", y).putBoolean("edgeLeft", left).apply();
                    settle(out);
                } else if (up) {
                    // a tap: peeking he comes out, out he shows what he can do
                    if (downOut < 0.5f) settle(1);
                    else openMenu();
                }
                return true;
            }
            default:
                return false;
        }
    }

    /** He slips back, unless his menu is open. */
    private void retract() {
        if (!menu.isOpen()) settle(0);
    }

    private void onHold() {
        if (gesture != TAP) return;
        gesture = HOLD;
        figure.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
        if (out < 1) {
            // the menu opens around where he is going to be
            settle(1);
        }
        openMenu();
    }

    /** Eddie's centre on the screen once he is out. */
    private int[] centre() {
        int[] at = new int[2];
        bay.getLocationOnScreen(at);
        int x = left ? at[0] + dp(42) : at[0] + bay.getWidth() - dp(42);
        return new int[]{x, at[1] + bay.getHeight() / 2};
    }

    private List<EddieRadialMenu.Action> actions() {
        List<EddieRadialMenu.Action> list = new ArrayList<>();
        list.add(new EddieRadialMenu.Action(R.drawable.ms_mic, "Sprechen", 0xFFF23FB6, this::talk));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_forum, "Chat", 0xFF2E90FF, () -> start(new Intent(context, EddieChatActivity.class))));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_smartphone, "Lokal Claude", 0xFFFF8A14, () -> start(new Intent(context, MainActivity.class))));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_photo_camera, "Schau hier", 0xFF86E01E, this::look));
        list.add(new EddieRadialMenu.Action(R.drawable.ms_close, "Schließen", 0xFFA3A3AD, () -> {
            dismissed = true;
            remove();
        }));
        return list;
    }

    private void openMenu() {
        grow(true);
        // the window has to be laid out at its large size before its place is known
        main.postDelayed(() -> {
            if (current != this) return;
            int[] at = centre();
            figure.mood(EddieFigure.HAPPY);
            menu.open(at[0], at[1], !left, actions(), () -> {
                figure.mood(EddieFigure.IDLE);
                settle(0);
            });
        }, 64);
    }

    private void grow(boolean large) {
        int w = dp(large ? OUT_W : PEEK_W), h = dp(large ? OUT_H : PEEK_H);
        if (params.width == w) return;
        params.width = w;
        params.height = h;
        windows.updateViewLayout(bay, params);
    }

    /** Spring to peeking (0) or out (1). */
    private void settle(float to) {
        main.removeCallbacks(retract);
        if (spring != null) spring.cancel();
        if (to > 0) grow(true);
        float from = out;
        spring = ValueAnimator.ofFloat(0f, 1f);
        spring.setDuration(to > from ? 340 : 220);
        spring.setInterpolator(to > from ? new OvershootInterpolator(1.4f) : new DecelerateInterpolator(1.6f));
        spring.addUpdateListener(a -> {
            if (current != this) return;
            out = Math.max(0, from + (to - from) * (float) a.getAnimatedValue());
            bay.place();
            if (a.getAnimatedFraction() >= 1f) {
                if (out <= 0.02f) grow(false);
                else main.postDelayed(retract, 6000);
            }
        });
        spring.start();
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
