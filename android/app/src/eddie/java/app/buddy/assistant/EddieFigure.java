package app.buddy.assistant;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.graphics.drawable.Icon;
import android.view.View;
import android.view.animation.LinearInterpolator;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Eddie with the shape, colour and eyes chosen in the settings, the same figure as on the PC.
 * The paths come from shared/avatar.ts (see EddieShapes).
 */
final class EddieFigure extends View {
    static final int IDLE = 0, THINKING = 1, LISTENING = 2, ASLEEP = 3, HAPPY = 4;
    private static final int INK = 0xFF101014;

    private final Paint body = new Paint(Paint.ANTI_ALIAS_FLAG), eye = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Matrix place = new Matrix();
    private ValueAnimator clock;
    private int mood = IDLE;
    private float gaze;
    private final long born = System.currentTimeMillis();

    EddieFigure(Context c) {
        super(c);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
    }

    void mood(int next) {
        mood = next;
        invalidate();
    }

    /** Where the eyes look, sideways, in the figure's own 100 units. */
    void look(float x) {
        gaze = x;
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

    /** Parses the M, C and Z commands of shared/avatar.ts (field 100 × 100). */
    static Path path(String d) {
        Path path = new Path();
        Matcher m = Pattern.compile("([MCZ])([^MCZ]*)").matcher(d);
        while (m.find()) {
            String[] parts = m.group(2).trim().split("[\\s,]+");
            if (m.group(1).equals("Z")) {
                path.close();
                continue;
            }
            float[] n = new float[parts.length];
            for (int i = 0; i < n.length; i++) n[i] = Float.parseFloat(parts[i]);
            if (m.group(1).equals("M")) path.moveTo(n[0], n[1]);
            else for (int i = 0; i + 5 < n.length; i += 6) path.cubicTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
        }
        return path;
    }

    private static int index(String[] ids, String id) {
        for (int i = 0; i < ids.length; i++) if (ids[i].equals(id)) return i;
        return 0;
    }

    @Override
    protected void onDraw(Canvas canvas) {
        Context c = getContext();
        float size = Math.min(getWidth(), getHeight());
        double t = ValueAnimator.areAnimatorsEnabled() ? (System.currentTimeMillis() - born) / 1000.0 : 0;
        float breathe = (float) Math.sin(t * (mood == LISTENING ? 6 : 1.4));
        float sx = 1 + (mood == LISTENING ? 0.06f : 0.014f) * breathe;
        float sy = 1 + (mood == LISTENING ? 0.06f : -0.012f) * breathe;

        canvas.save();
        canvas.translate((getWidth() - size) / 2f, (getHeight() - size) / 2f);
        // a little room around the figure so that breathing never clips
        canvas.scale(size / 108f, size / 108f);
        canvas.translate(4, 4);

        int color = EddiePrefs.avatarColor(c);
        if (mood == ASLEEP) color = Theme.blend(color, 0xFF6B6B75, 0.4f);
        canvas.save();
        canvas.scale(sx, sy, 50, 62);
        body.setShader(new RadialGradient(32, 26, 78,
                new int[]{Theme.blend(0xFFFFFFFF, color, 0.45f), color, Theme.darken(color, 0.8f)},
                new float[]{0f, 0.55f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawPath(path(EddieShapes.SHAPE_PATHS[index(EddieShapes.SHAPE_IDS, EddiePrefs.avatarShape(c))]), body);

        String kind = mood == HAPPY ? "bogen" : EddiePrefs.avatarEyes(c);
        float look = mood == THINKING ? (float) Math.sin(t * 5.7) * 7f : gaze;
        double blink = (t % 5.2) / 5.2;
        float open = mood == ASLEEP ? 0.14f : blink > 0.95 ? 0.15f : 1f;
        for (String[] one : EddieShapes.EYE_PARTS[index(EddieShapes.EYE_IDS, kind)]) {
            float x = Float.parseFloat(one[0]), y = Float.parseFloat(one[1]);
            canvas.save();
            canvas.translate(look, 0);
            canvas.scale(1, open, x, y);
            for (int i = 2; i < one.length; i++) {
                eye.setColor(one[i].charAt(0) == 'i' ? INK : 0xFFFFFFFF);
                canvas.drawPath(path(one[i].substring(1)), eye);
            }
            canvas.restore();
        }
        canvas.restore();
        canvas.restore();
    }

    /**
     * Eddie's current look as a still picture, for places that take no view: the task switcher, notifications,
     * Buddy's bubble. eyes: a kind other than the chosen one (null: the chosen); shift: where they look.
     */
    static Bitmap picture(Context c, int px, String eyes, float shiftX, float shiftY, boolean asleep) {
        Bitmap bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        canvas.scale(px / 100f, px / 100f);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        int color = EddiePrefs.avatarColor(c);
        if (asleep) color = Theme.blend(color, 0xFF6B6B75, 0.4f);
        paint.setShader(new RadialGradient(32, 26, 78,
                new int[]{Theme.blend(0xFFFFFFFF, color, 0.45f), color, Theme.darken(color, 0.8f)},
                new float[]{0f, 0.55f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawPath(path(EddieShapes.SHAPE_PATHS[index(EddieShapes.SHAPE_IDS, EddiePrefs.avatarShape(c))]), paint);
        paint.setShader(null);
        canvas.translate(shiftX, shiftY);
        for (String[] one : EddieShapes.EYE_PARTS[index(EddieShapes.EYE_IDS, eyes == null ? EddiePrefs.avatarEyes(c) : eyes)]) {
            canvas.save();
            canvas.scale(1, asleep ? 0.14f : 1, Float.parseFloat(one[0]), Float.parseFloat(one[1]));
            for (int i = 2; i < one.length; i++) {
                paint.setColor(one[i].charAt(0) == 'i' ? INK : 0xFFFFFFFF);
                canvas.drawPath(path(one[i].substring(1)), paint);
            }
            canvas.restore();
        }
        return bitmap;
    }

    /** Buddy's drawn face in Eddie's look: thinking, paused and the rest as Buddy's drawings have them. */
    static android.graphics.drawable.Drawable face(Context c, int res) {
        boolean thinking = res == R.drawable.bubble_face_thinking, paused = res == R.drawable.bubble_face_paused;
        String eyes = res == R.drawable.bubble_face_brace ? "bogen" : res == R.drawable.bubble_face_fired ? "gross" : null;
        return new android.graphics.drawable.BitmapDrawable(c.getResources(),
                picture(c, 256, eyes, thinking ? 5 : 0, thinking ? -4 : 0, paused));
    }

    /** The chosen shape for notifications: one colour, the eyes punched out. */
    static Icon smallIcon(Context c) {
        int px = Ui.dp(c, 24);
        Bitmap bitmap = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        canvas.scale(px / 100f, px / 100f);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(0xFFFFFFFF);
        canvas.drawPath(path(EddieShapes.SHAPE_PATHS[index(EddieShapes.SHAPE_IDS, EddiePrefs.avatarShape(c))]), paint);
        paint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
        for (String[] one : EddieShapes.EYE_PARTS[index(EddieShapes.EYE_IDS, EddiePrefs.avatarEyes(c))]) {
            canvas.save();
            canvas.scale(1.15f, 1.15f, Float.parseFloat(one[0]), Float.parseFloat(one[1]));
            canvas.drawPath(path(one[2].substring(1)), paint);
            canvas.restore();
        }
        return Icon.createWithBitmap(bitmap);
    }
}
