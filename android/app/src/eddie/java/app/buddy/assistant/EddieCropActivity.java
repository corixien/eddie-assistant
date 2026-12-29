package app.buddy.assistant;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.os.Bundle;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * A picture on its way to Eddie, from the screen, the share sheet or the gallery: mark the part that matters by
 * dragging the corners, add a line, and send it or only attach it to the chat.
 */
public final class EddieCropActivity extends Activity {
    private static final String VIA = "via", TEXT = "text", TO = "to", SOURCE = "crop-source.jpg";
    private static final int EDDIE = 0, LOCAL = 1, ASK = 2;

    private Crop crop;
    private EditText input;

    /** Put a picture aside for this screen and open it. */
    static void open(Context c, Bitmap picture, String via, String text) throws IOException {
        open(c, picture, via, text, EddieChatActivity.class);
    }

    /** {@code chat}: where the picture goes: Eddie's chat, Claude Code on this phone or {@link EddieAskActivity}. */
    static void open(Context c, Bitmap picture, String via, String text, Class<?> chat) throws IOException {
        try (FileOutputStream out = new FileOutputStream(new File(c.getCacheDir(), SOURCE))) {
            picture.compress(Bitmap.CompressFormat.JPEG, 92, out);
        }
        c.startActivity(new Intent(c, EddieCropActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra(VIA, via).putExtra(TEXT, text)
                .putExtra(TO, chat == EddieLocalActivity.class ? LOCAL : chat == EddieAskActivity.class ? ASK : EDDIE));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Theme.apply(this);
        Bitmap picture = BitmapFactory.decodeFile(new File(getCacheDir(), SOURCE).getPath());
        if (picture == null) {
            finish();
            return;
        }
        LinearLayout root = EddieViews.screen(this);

        LinearLayout head = Ui.row(this);
        head.setPadding(Ui.dp(this, 6), Ui.dp(this, 4), Ui.dp(this, 12), Ui.dp(this, 4)); // right edge as the field below
        ImageButton close = Ui.iconButton(this, R.drawable.ms_close, "Abbrechen");
        close.setOnClickListener(v -> finish());
        head.addView(close);
        head.addView(Ui.title(this, "Ausschnitt", 17), Ui.weight1());
        Button all = EddieViews.pill(this, "Alles", false, 40);
        all.setOnClickListener(v -> crop.all());
        head.addView(all);
        root.addView(head, Ui.full());

        crop = new Crop(this, picture);
        root.addView(crop, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        input = new EditText(this);
        boolean asking = getIntent().getIntExtra(TO, EDDIE) == ASK;
        input.setHint(asking ? "Deine Frage dazu …" : getIntent().getIntExtra(TO, EDDIE) == LOCAL ? "Was soll damit passieren?" : "Frag Eddie etwas dazu …");
        input.setTextColor(Ui.TEXT);
        input.setHintTextColor(Ui.MUTED);
        input.setTextSize(16);
        input.setMaxLines(3);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setBackground(Ui.outlined(this, Ui.CARD, 24, Ui.OUTLINE, 1));
        input.setMinHeight(Ui.dp(this, 48));
        input.setPadding(Ui.dp(this, 16), Ui.dp(this, 10), Ui.dp(this, 16), Ui.dp(this, 10));
        String text = getIntent().getStringExtra(TEXT);
        if (text != null) input.setText(text);
        root.addView(input, EddieViews.margins(this, Ui.full(), 12, 8, 12, 0));

        LinearLayout buttons = Ui.row(this);
        buttons.setGravity(Gravity.END);
        LinearLayout.LayoutParams gap = Ui.wrap();
        if (asking) {
            // it goes to the Claude app and nowhere else
            Button send = EddieViews.pill(this, "In Claude öffnen", true, 48);
            send.setOnClickListener(v -> done(false));
            buttons.addView(send, gap);
        } else {
            Button attach = EddieViews.pill(this, "An den Chat", false, 48);
            attach.setOnClickListener(v -> done(false));
            buttons.addView(attach);
            Button send = EddieViews.pill(this, "Senden", true, 48);
            send.setOnClickListener(v -> done(true));
            gap.setMarginStart(Ui.dp(this, 8));
            buttons.addView(send, gap);
        }
        root.addView(buttons, EddieViews.margins(this, Ui.full(), 12, 8, 12, 12));
        setContentView(root);
    }

    private void done(boolean send) {
        Bitmap part = crop.result();
        ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
        if (!part.compress(Bitmap.CompressFormat.JPEG, 82, jpeg)) {
            Toast.makeText(this, "Das Bild lässt sich nicht speichern", Toast.LENGTH_LONG).show();
            return;
        }
        int to = getIntent().getIntExtra(TO, EDDIE);
        if (to == ASK) {
            try {
                if (EddieClaude.picture(this, jpeg.toByteArray(), input.getText().toString())) finish();
            } catch (IOException e) {
                Toast.makeText(this, "Das Bild lässt sich nicht speichern", Toast.LENGTH_LONG).show();
            }
            return;
        }
        Class<?> chat = to == LOCAL ? EddieLocalActivity.class : EddieChatActivity.class;
        // handed over inside the app, not as intent extras: no other app can have Eddie send something
        EddieComposer.handOver(chat, Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP),
                input.getText().toString().trim(), getIntent().getStringExtra(VIA), send);
        startActivity(new Intent(this, chat)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        finish();
    }

    /** The picture with the marked part bright; drag the corners, the edges or the whole frame, or draw a new one. */
    private static final class Crop extends View {
        private static final int LEFT = 1, TOP = 2, RIGHT = 4, BOTTOM = 8, MOVE = 16, NEW = 32;
        private final Bitmap picture;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        /** Where the picture is drawn. */
        private final RectF image = new RectF();
        /** The marked part, as shares of the picture. */
        private final RectF part = new RectF(0.04f, 0.04f, 0.96f, 0.96f);
        private final RectF before = new RectF();
        private int grab;
        private float downX, downY;

        Crop(Context c, Bitmap picture) {
            super(c);
            this.picture = picture;
            setContentDescription("Ausschnitt wählen");
        }

        private float dp(float v) {
            return v * getResources().getDisplayMetrics().density;
        }

        @Override
        protected void onSizeChanged(int w, int h, int oldW, int oldH) {
            float margin = dp(20);
            float scale = Math.min((w - 2 * margin) / picture.getWidth(), (h - 2 * margin) / picture.getHeight());
            float iw = picture.getWidth() * scale, ih = picture.getHeight() * scale;
            image.set((w - iw) / 2, (h - ih) / 2, (w + iw) / 2, (h + ih) / 2);
        }

        private RectF frame() {
            return new RectF(image.left + part.left * image.width(), image.top + part.top * image.height(),
                    image.left + part.right * image.width(), image.top + part.bottom * image.height());
        }

        void all() {
            part.set(0, 0, 1, 1);
            invalidate();
        }

        Bitmap result() {
            int x = Math.round(part.left * picture.getWidth()), y = Math.round(part.top * picture.getHeight());
            int w = Math.max(1, Math.min(picture.getWidth() - x, Math.round(part.width() * picture.getWidth())));
            int h = Math.max(1, Math.min(picture.getHeight() - y, Math.round(part.height() * picture.getHeight())));
            Bitmap cut = Bitmap.createBitmap(picture, x, y, w, h);
            float scale = Math.min(1f, 1600f / Math.max(w, h));
            return scale < 1f ? Bitmap.createScaledBitmap(cut, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), true) : cut;
        }

        @Override
        protected void onDraw(Canvas canvas) {
            canvas.drawBitmap(picture, null, image, paint);
            RectF f = frame();
            paint.setColor(0x99000000);
            canvas.drawRect(image.left, image.top, image.right, f.top, paint);
            canvas.drawRect(image.left, f.bottom, image.right, image.bottom, paint);
            canvas.drawRect(image.left, f.top, f.left, f.bottom, paint);
            canvas.drawRect(f.right, f.top, image.right, f.bottom, paint);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(dp(1.5f));
            paint.setColor(0xFFFFFFFF);
            canvas.drawRect(f, paint);
            paint.setStyle(Paint.Style.FILL);
            for (float x : new float[]{f.left, f.right}) {
                for (float y : new float[]{f.top, f.bottom}) {
                    paint.setColor(0xFFFFFFFF);
                    canvas.drawCircle(x, y, dp(10), paint);
                    paint.setColor(Ui.ACCENT);
                    canvas.drawCircle(x, y, dp(7), paint);
                }
            }
            paint.setColor(0xFF000000);
        }

        @Override
        protected void onLayout(boolean changed, int l, int t, int r, int b) {
            super.onLayout(changed, l, t, r, b);
            exclude();
        }

        /** A corner near the edge of the display must be draggable, not be Android's back gesture. */
        private void exclude() {
            RectF f = frame();
            int reach = (int) dp(24);
            List<Rect> corners = new ArrayList<>();
            for (float x : new float[]{f.left, f.right}) {
                for (float y : new float[]{f.top, f.bottom}) {
                    corners.add(new Rect((int) x - reach, (int) y - reach, (int) x + reach, (int) y + reach));
                }
            }
            setSystemGestureExclusionRects(corners);
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            float x = e.getX(), y = e.getY();
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN: {
                    RectF f = frame();
                    float near = dp(30);
                    grab = 0;
                    boolean acrossX = x > f.left - near && x < f.right + near, acrossY = y > f.top - near && y < f.bottom + near;
                    if (acrossY && Math.abs(x - f.left) < near) grab |= LEFT;
                    else if (acrossY && Math.abs(x - f.right) < near) grab |= RIGHT;
                    if (acrossX && Math.abs(y - f.top) < near) grab |= TOP;
                    else if (acrossX && Math.abs(y - f.bottom) < near) grab |= BOTTOM;
                    if (grab == 0) grab = f.contains(x, y) ? MOVE : NEW;
                    before.set(part);
                    downX = x;
                    downY = y;
                    return true;
                }
                case MotionEvent.ACTION_MOVE: {
                    float dx = (x - downX) / image.width(), dy = (y - downY) / image.height();
                    if (grab == MOVE) {
                        float mx = Math.max(-before.left, Math.min(1 - before.right, dx));
                        float my = Math.max(-before.top, Math.min(1 - before.bottom, dy));
                        part.set(before.left + mx, before.top + my, before.right + mx, before.bottom + my);
                    } else {
                        float left = before.left, top = before.top, right = before.right, bottom = before.bottom;
                        if (grab == NEW) {
                            left = (downX - image.left) / image.width();
                            top = (downY - image.top) / image.height();
                            right = left + dx;
                            bottom = top + dy;
                        } else {
                            if ((grab & LEFT) != 0) left += dx;
                            if ((grab & RIGHT) != 0) right += dx;
                            if ((grab & TOP) != 0) top += dy;
                            if ((grab & BOTTOM) != 0) bottom += dy;
                        }
                        part.set(clamp(Math.min(left, right)), clamp(Math.min(top, bottom)),
                                clamp(Math.max(left, right)), clamp(Math.max(top, bottom)));
                    }
                    invalidate();
                    return true;
                }
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    // a slip that leaves almost nothing keeps what was marked
                    if (part.width() * image.width() < dp(24) || part.height() * image.height() < dp(24)) part.set(before);
                    exclude();
                    invalidate();
                    return true;
                default:
                    return false;
            }
        }

        private static float clamp(float v) {
            return Math.max(0, Math.min(1, v));
        }
    }
}
