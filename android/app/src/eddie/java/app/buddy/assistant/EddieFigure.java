package app.buddy.assistant;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.view.View;
import android.view.animation.LinearInterpolator;

/** Eddie: a living blob of colour with two eyes, the same figure as on the PC (desktop/src/renderer/eddie.css). */
final class EddieFigure extends View {
    static final int IDLE = 0, THINKING = 1, LISTENING = 2, ASLEEP = 3;
    static final int COLOR = 0xFF8B6CFF;

    private final Paint body = new Paint(Paint.ANTI_ALIAS_FLAG), eye = new Paint(Paint.ANTI_ALIAS_FLAG),
            shine = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private ValueAnimator clock;
    private int mood = IDLE;
    private final long born = System.currentTimeMillis();

    EddieFigure(Context c) {
        super(c);
        eye.setColor(0xFF101014);
        shine.setColor(0xFFFFFFFF);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
    }

    void mood(int next) {
        mood = next;
        invalidate();
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        clock = ValueAnimator.ofFloat(0f, 1f);
        clock.setDuration(1000);
        clock.setRepeatCount(ValueAnimator.INFINITE);
        clock.setInterpolator(new LinearInterpolator());
        clock.addUpdateListener(a -> invalidate());
        clock.start();
    }

    @Override
    protected void onDetachedFromWindow() {
        if (clock != null) clock.cancel();
        super.onDetachedFromWindow();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        float size = Math.min(getWidth(), getHeight()), cx = getWidth() / 2f, cy = getHeight() / 2f;
        double t = ValueAnimator.areAnimatorsEnabled() ? (System.currentTimeMillis() - born) / 1000.0 : 0;
        double speed = mood == LISTENING ? 4.5 : 0.9;
        float pulse = mood == LISTENING ? (float) (1 + 0.06 * Math.sin(t * 6)) : 1f;
        float radius = size * 0.45f * pulse;

        // a circle whose radius swells slowly in three places
        path.reset();
        int points = 48;
        for (int i = 0; i <= points; i++) {
            double a = Math.PI * 2 * i / points;
            double r = radius * (1 + 0.035 * Math.sin(a * 3 + t * speed) + 0.025 * Math.cos(a * 2 - t * speed * 0.7));
            float x = (float) (cx + Math.cos(a) * r), y = (float) (cy + Math.sin(a) * r);
            if (i == 0) path.moveTo(x, y);
            else path.lineTo(x, y);
        }
        path.close();
        int base = mood == ASLEEP ? 0xFF6E628F : COLOR;
        body.setShader(new RadialGradient(cx - radius * 0.35f, cy - radius * 0.5f, radius * 1.9f,
                new int[]{Theme.blend(0xFFFFFFFF, base, 0.42f), base, Theme.darken(base, 0.8f)},
                new float[]{0f, 0.55f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawPath(path, body);

        float eyeR = size * 0.062f;
        float look = mood == THINKING ? (float) Math.sin(t * 5.7) * eyeR * 0.9f : 0;
        double blink = (t % 5.2) / 5.2;
        float open = mood == ASLEEP ? 0.16f : blink > 0.95 ? 0.15f : 1f;
        float y = cy - size * 0.04f;
        for (int side = -1; side <= 1; side += 2) {
            float x = cx + side * size * 0.135f + look;
            canvas.drawOval(x - eyeR, y - eyeR * open, x + eyeR, y + eyeR * open, eye);
            if (open > 0.5f) canvas.drawCircle(x + eyeR * 0.35f, y - eyeR * 0.35f, eyeR * 0.32f, shine);
        }
    }
}
