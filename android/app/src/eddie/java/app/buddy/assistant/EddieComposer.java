package app.buddy.assistant;

import android.app.Activity;
import android.app.Dialog;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.text.Editable;
import android.text.InputType;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The input bar of both chats: plus on the left (pictures, camera, video, audio, files, a part of the screen), the
 * field, the microphone and send. Several attachments at once, pictures are not cropped. What happens to an attachment
 * before it can go (upload, import, writing down what is said) is the chat's business.
 */
final class EddieComposer {
    static final int PICK = 7001, CAMERA = 7002;
    private static final int MOST = 12;

    /** One attachment on its way. */
    static final class Item {
        final String kind; // image, audio, video, file
        String name;
        Uri uri;
        Bitmap thumb;
        /** a picture as base64 JPEG, ready to send */
        String data;
        /** the id it has where the chat keeps files */
        String id;
        String transcript;
        List<String> frames;
        /** what is happening to it; while set it can't be sent */
        String status;
        String error;

        Item(String kind, String name) {
            this.kind = kind;
            this.name = name;
        }
    }

    interface Chat {
        /** Off the main thread: make the item ready to send. {@code say} shows what is happening. */
        void prepare(Item item, java.util.function.Consumer<String> say) throws Exception;

        /** {@code restore} puts text and attachments back if it couldn't be sent. */
        void send(String text, List<Item> items, String via, Runnable restore);

        /** Stop the answer being written. */
        void stop();

        void listening(boolean on);
    }

    /* ----- a picture cut out on EddieCropActivity, waiting for the chat that asked for it ----- */

    private static String handImage, handText, handVia;
    private static boolean handSend;
    /** The chat it is meant for (EddieViews): the other one leaves it where it is. */
    private static int handFor;

    static boolean handed(int way) {
        return (handImage != null || !handFiles.isEmpty()) && handFor == way;
    }

    /** Files from the share sheet, already copied into this app. */
    private static final List<Item> handFiles = new ArrayList<>();

    static void handOverFile(String kind, String name, Uri uri, String text) {
        handFor = EddieViews.EDDIE; // the share sheet sends to Eddie
        Item item = new Item(kind, name);
        item.uri = uri;
        handFiles.add(item);
        if (text != null) handText = text;
    }

    static void handOver(int way, String image, String text, String via, boolean send) {
        handFor = way;
        handImage = image;
        handText = text;
        handVia = via;
        handSend = send;
    }

    private final Activity activity;
    private final Chat chat;
    /** Whose input bar this is (EddieViews). */
    private final int way;
    private final LinearLayout root, strip, row;
    private final HorizontalScrollView stripScroll;
    private final EditText input;
    private final ImageButton mic, send, claude;
    private final EddieVoice voice;
    private final List<Item> items = new ArrayList<>();
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private String via = "text";
    private boolean busy, byVoice, released;
    private final LinearLayout slash;
    private final ScrollView slashBox;
    /** Name and purpose of every skill, asked once per time the list opens. */
    private JSONArray commands;

    EddieComposer(Activity activity, Chat chat, String hint, int way) {
        this.activity = activity;
        this.chat = chat;
        this.way = way;
        root = Ui.column(activity);

        strip = Ui.row(activity);
        stripScroll = new HorizontalScrollView(activity);
        stripScroll.setHorizontalScrollBarEnabled(false);
        stripScroll.addView(strip);
        stripScroll.setVisibility(View.GONE);
        root.addView(stripScroll, EddieViews.margins(activity, Ui.full(), 12, 2, 12, 0));

        // one surface for everything, like the PC: only its border answers to focus
        row = Ui.row(activity);
        row.setBackground(Ui.outlined(activity, Ui.CARD, 26, Ui.OUTLINE, 1));
        row.setPadding(Ui.dp(activity, 4), Ui.dp(activity, 4), Ui.dp(activity, 5), Ui.dp(activity, 4));
        // with several lines the buttons stay at the bottom, next to the last one
        row.setGravity(Gravity.BOTTOM);
        ImageButton add = Ui.iconButton(activity, R.drawable.ms_add, "Anhängen");
        add.setOnClickListener(v -> menu());
        row.addView(add);
        input = new EditText(activity);
        input.setHint(hint);
        input.setBackground(null);
        input.setTextColor(Ui.TEXT);
        input.setHintTextColor(Ui.MUTED);
        input.setTextSize(16);
        input.setMaxLines(6);
        input.setMinHeight(Ui.dp(activity, 48));
        input.setGravity(Gravity.CENTER_VERTICAL);
        input.setPadding(Ui.dp(activity, 4), Ui.dp(activity, 10), Ui.dp(activity, 4), Ui.dp(activity, 10));
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setOnFocusChangeListener((v, focused) -> row.setBackground(Ui.outlined(activity, Ui.CARD, 26,
                focused ? Theme.withAlpha(Ui.ACCENT, 0xA6) : Ui.OUTLINE, 1)));
        input.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {
            }

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {
            }

            @Override
            public void afterTextChanged(Editable s) {
                paint();
                offer(s.toString());
            }
        });
        row.addView(input, Ui.weight1());
        // the question as a new chat in the Claude app, where it is on every device; sending it stays with the human
        claude = Ui.iconButton(activity, R.drawable.ms_open_in_new, "In Claude fragen");
        claude.setVisibility(View.GONE);
        claude.setOnClickListener(v -> askClaude());
        row.addView(claude);
        mic = Ui.iconButton(activity, R.drawable.ms_mic, "Diktieren");
        row.addView(mic);
        send = Ui.iconButton(activity, R.drawable.ms_arrow_upward, "Senden", Ui.ON_ACCENT);
        send.setBackground(Ui.rounded(activity, Ui.ACCENT, 22));
        send.setOnClickListener(v -> {
            if (busy && empty()) chat.stop();
            else send();
        });
        LinearLayout.LayoutParams round = new LinearLayout.LayoutParams(Ui.dp(activity, 44), Ui.dp(activity, 44));
        round.bottomMargin = Ui.dp(activity, 2);
        row.addView(send, round);
        // the skills that "/" offers, above the field
        slash = Ui.column(activity);
        slash.setPadding(Ui.dp(activity, 4), Ui.dp(activity, 4), Ui.dp(activity, 4), Ui.dp(activity, 4));
        slashBox = EddieViews.atMost(activity, slash, Ui.dp(activity, 236));
        slashBox.setBackground(Ui.outlined(activity, Ui.CARD, 16, Ui.OUTLINE, 1));
        slashBox.setVisibility(View.GONE);
        root.addView(slashBox, EddieViews.margins(activity, Ui.full(), 12, 6, 12, 0));
        root.addView(row, EddieViews.margins(activity, Ui.full(), 12, 6, 12, 10));

        // dictating happens in the app: while it runs, its bar takes the field's place
        voice = new EddieVoice(activity, new EddieVoice.Result() {
            @Override
            public void text(String text) {
                setText(text);
                byVoice = true;
            }

            @Override
            public void active(boolean on) {
                row.setVisibility(on ? View.GONE : View.VISIBLE);
                chat.listening(on);
            }

            @Override
            public void error(String message) {
                toast(message);
            }
        });
        mic.setOnClickListener(v -> voice.start(text()));
        root.addView(voice.bar(), EddieViews.margins(activity, Ui.full(), 12, 6, 12, 10));
        paint();
    }

    View view() {
        return root;
    }

    String text() {
        return input.getText().toString();
    }

    void setText(String text) {
        input.setText(text);
        input.setSelection(input.length());
    }

    /** Start dictating, as from the edge's "Sprechen". */
    void talk() {
        input.post(() -> voice.start(text()));
    }

    /** Dictation ends here, with its words in the field. */
    void hush() {
        if (voice.listening()) voice.start(text());
    }

    /** While an answer is being written, the send button stops it. */
    void setBusy(boolean on) {
        busy = on;
        paint();
    }

    void release() {
        released = true;
        voice.release();
        work.shutdownNow();
    }

    private boolean empty() {
        return text().trim().isEmpty() && items.isEmpty();
    }

    private void paint() {
        boolean working = false, usable = false;
        for (Item i : items) {
            working |= i.status != null;
            usable |= i.error == null;
        }
        boolean stop = busy && empty();
        boolean ready = stop || (!working && (usable || !text().trim().isEmpty()));
        send.setImageResource(stop ? R.drawable.ms_close : R.drawable.ms_arrow_upward);
        send.setContentDescription(stop ? "Abbrechen" : "Senden");
        send.setEnabled(ready);
        send.setAlpha(ready ? 1f : 0.4f);
        claude.setVisibility(!text().trim().isEmpty() && !text().startsWith("/") && items.isEmpty() ? View.VISIBLE : View.GONE);
    }

    /** Only Eddie has skills. While the field holds just "/…", the matching ones stand above it. */
    private void offer(String text) {
        boolean typing = way == EddieViews.EDDIE && text.matches("/[\\p{L}\\p{N}-]*");
        if (!typing) {
            commands = null;
            slashBox.setVisibility(View.GONE);
            return;
        }
        if (commands == null) {
            commands = new JSONArray();
            EddieLink.get().call("commands.list", null, (result, error) -> {
                if (!(result instanceof JSONArray) || commands == null) return;
                commands = (JSONArray) result;
                offer(text());
            });
        }
        String typed = plain(text.substring(1));
        slash.removeAllViews();
        for (int i = 0; i < commands.length(); i++) {
            JSONObject command = commands.optJSONObject(i);
            String name = command.optString("name");
            if (!plain(name).startsWith(typed) || text.equals("/" + name + " ")) continue;
            LinearLayout entry = Ui.column(activity);
            entry.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 7), Ui.dp(activity, 12), Ui.dp(activity, 7));
            entry.setMinimumHeight(Ui.dp(activity, 48));
            entry.addView(Ui.title(activity, "/" + name, 14));
            entry.addView(Ui.single(Ui.text(activity, command.optString("description"), 12, Ui.MUTED)));
            entry.setOnClickListener(v -> setText("/" + name + " "));
            slash.addView(entry, Ui.full());
        }
        slashBox.setVisibility(slash.getChildCount() == 0 ? View.GONE : View.VISIBLE);
    }

    private static String plain(String text) {
        return text.toLowerCase(java.util.Locale.GERMAN).replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss");
    }

    private void askClaude() {
        if (EddieClaude.ask(activity, text())) setText("");
    }

    private void send() {
        String text = text().trim();
        List<Item> going = new ArrayList<>();
        for (Item i : items) {
            if (i.status != null) return;
            if (i.error == null) going.add(i);
        }
        if (text.isEmpty() && going.isEmpty()) return;
        String how = byVoice ? "voice" : via;
        setText("");
        items.clear();
        via = "text";
        byVoice = false;
        show();
        chat.send(text, going, how, () -> {
            setText(text);
            items.addAll(0, going);
            show();
        });
    }

    /* ----- adding ----- */

    private void menu() {
        LinearLayout list = Ui.column(activity);
        Dialog sheet = Ui.bottomSheet(activity, list);
        entry(list, sheet, R.drawable.ms_image, "Bild", () -> pick("image/*"));
        entry(list, sheet, R.drawable.ms_photo_camera, "Kamera", this::camera);
        entry(list, sheet, R.drawable.ms_videocam, "Video", () -> pick("video/*"));
        entry(list, sheet, R.drawable.ms_graphic_eq, "Audio", () -> pick("audio/*"));
        entry(list, sheet, R.drawable.ms_description, "Datei", () -> pick("*/*"));
        entry(list, sheet, R.drawable.ms_crop, "Ausschnitt", this::cut);
        sheet.show();
    }

    private void entry(LinearLayout list, Dialog sheet, int icon, String label, Runnable run) {
        LinearLayout row = Ui.row(activity);
        row.setPadding(Ui.dp(activity, 4), Ui.dp(activity, 13), Ui.dp(activity, 4), Ui.dp(activity, 13));
        ImageView image = new ImageView(activity);
        image.setImageResource(icon);
        image.setImageTintList(android.content.res.ColorStateList.valueOf(Ui.ACCENT_TEXT));
        row.addView(image, new LinearLayout.LayoutParams(Ui.dp(activity, 24), Ui.dp(activity, 24)));
        row.addView(Ui.text(activity, label, 16, Ui.TEXT), EddieViews.margins(activity, Ui.wrap(), 16, 0, 0, 0));
        row.setOnClickListener(v -> {
            sheet.dismiss();
            run.run();
        });
        list.addView(row, Ui.full());
    }

    private void pick(String type) {
        try {
            activity.startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).setType(type)
                    .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), PICK);
        } catch (RuntimeException e) {
            toast("Dafür gibt es hier keine Auswahl");
        }
    }

    private void camera() {
        FilesProvider.captureFile(activity).delete();
        Uri out = FilesProvider.captureUri();
        Intent capture = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, out)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        capture.setClipData(ClipData.newRawUri("", out));
        try {
            activity.startActivityForResult(capture, CAMERA);
        } catch (RuntimeException e) {
            toast("Keine Kamera-App gefunden");
        }
    }

    /** "Ausschnitt": step aside, take a picture of what was there before, and mark the part that matters. */
    private void cut() {
        if (!EddiePhone.available()) {
            toast("Dafür braucht Eddie die Bedienungshilfe");
            activity.startActivity(new Intent(activity, EddiePairActivity.class));
            return;
        }
        String typed = text();
        activity.moveTaskToBack(true);
        main.postDelayed(() -> new Thread(() -> {
            try {
                EddieCropActivity.open(activity.getApplicationContext(), EddiePhone.grab(), "screen", typed, way);
            } catch (Exception e) {
                main.post(() -> toast(e.getMessage()));
            }
        }, "eddie-cut").start(), 700);
    }

    boolean onActivityResult(int request, int result, Intent data) {
        if (request == CAMERA) {
            File shot = FilesProvider.captureFile(activity);
            if (result == Activity.RESULT_OK && shot.length() > 0) {
                // a copy of its own, so the next photo doesn't overwrite this one
                File kept = new File(activity.getCacheDir(), "kamera-" + System.currentTimeMillis() + ".jpg");
                if (shot.renameTo(kept)) add("image", "Foto", Uri.fromFile(kept));
            }
            return true;
        }
        if (request != PICK) return false;
        if (result != Activity.RESULT_OK || data == null) return true;
        List<Uri> picked = new ArrayList<>();
        ClipData many = data.getClipData();
        if (many != null) for (int i = 0; i < many.getItemCount(); i++) picked.add(many.getItemAt(i).getUri());
        else if (data.getData() != null) picked.add(data.getData());
        for (Uri uri : picked) add(uri);
        return true;
    }

    /** A file from a picker or the share sheet. */
    void add(Uri uri) {
        add(EddieMedia.kind(activity, uri), EddieMedia.name(activity, uri), uri);
    }

    private void add(String kind, String name, Uri uri) {
        if (items.size() >= MOST) {
            toast("Höchstens " + MOST + " Anhänge auf einmal");
            return;
        }
        Item item = new Item(kind, name);
        item.uri = uri;
        item.status = "wird gelesen";
        items.add(item);
        show();
        work.execute(() -> {
            try {
                if (kind.equals("image")) item.thumb = EddieMedia.picture(activity, uri, 240);
                chat.prepare(item, what -> main.post(() -> {
                    item.status = what;
                    show();
                }));
                main.post(() -> {
                    item.status = null;
                    show();
                });
            } catch (Exception e) {
                android.util.Log.w("eddie", "Anhang: " + e);
                main.post(() -> {
                    item.status = null;
                    item.error = e.getMessage() == null ? "Das geht nicht" : e.getMessage();
                    show();
                });
            }
        });
    }

    /** A picture that is ready already: a part of the screen or of a shared picture. */
    void addShot(String base64, String how) {
        Item item = new Item("image", "Ausschnitt");
        item.data = base64;
        byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
        BitmapFactory.Options small = new BitmapFactory.Options();
        small.inSampleSize = 4;
        item.thumb = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, small);
        items.add(item);
        via = how;
        show();
    }

    /** What EddieCropActivity or the share sheet left for this screen. */
    void takeHanded() {
        if (!handFiles.isEmpty()) {
            for (Item file : handFiles) add(file.kind, file.name, file.uri);
            handFiles.clear();
            via = "share";
            if (handImage == null && handText != null && !handText.isEmpty()) setText(handText);
        }
        if (handImage == null) {
            handText = null;
            return;
        }
        String image = handImage, text = handText, how = handVia == null ? "screen" : handVia;
        boolean now = handSend;
        handImage = handText = handVia = null;
        handSend = false;
        if (text != null && !text.isEmpty()) setText(text);
        addShot(image, how);
        if (now) send();
    }

    /* ----- the strip ----- */

    private void show() {
        if (released) return;
        strip.removeAllViews();
        for (Item item : items) strip.addView(chip(item), EddieViews.margins(activity, Ui.wrap(), 0, 4, 8, 0));
        stripScroll.setVisibility(items.isEmpty() ? View.GONE : View.VISIBLE);
        paint();
    }

    private View chip(Item item) {
        LinearLayout chip = Ui.row(activity);
        chip.setBackground(Ui.outlined(activity, Ui.CARD, 14, Ui.OUTLINE, 1));
        chip.setPadding(Ui.dp(activity, 6), Ui.dp(activity, 6), Ui.dp(activity, 2), Ui.dp(activity, 6));
        ImageView picture = new ImageView(activity);
        if (item.thumb != null) {
            picture.setImageBitmap(item.thumb);
            picture.setScaleType(ImageView.ScaleType.CENTER_CROP);
            picture.setClipToOutline(true);
            picture.setBackground(Ui.rounded(activity, Ui.CARD, 10));
        } else {
            picture.setImageResource(item.kind.equals("audio") ? R.drawable.ms_graphic_eq : item.kind.equals("video") ? R.drawable.ms_videocam
                    : item.kind.equals("image") ? R.drawable.ms_image : R.drawable.ms_description);
            picture.setImageTintList(android.content.res.ColorStateList.valueOf(Ui.ACCENT_TEXT));
            picture.setScaleType(ImageView.ScaleType.CENTER);
        }
        FrameLayout frame = new FrameLayout(activity);
        frame.addView(picture, new FrameLayout.LayoutParams(Ui.dp(activity, 52), Ui.dp(activity, 52)));
        chip.addView(frame);
        String state = item.error != null ? item.error : item.status != null ? item.status
                : item.kind.equals("image") ? null : item.transcript != null ? "abgeschrieben" : item.kind.equals("audio") ? "ohne Abschrift" : "bereit";
        if (state != null || !item.kind.equals("image")) {
            LinearLayout words = Ui.column(activity);
            if (!item.kind.equals("image")) {
                TextView name = Ui.text(activity, item.name, 13, Ui.TEXT);
                name.setSingleLine(true);
                name.setEllipsize(TextUtils.TruncateAt.MIDDLE);
                name.setMaxWidth(Ui.dp(activity, 140));
                words.addView(name);
            }
            if (state != null) {
                TextView line = Ui.text(activity, state, 11, item.error != null ? Ui.ERR : Ui.MUTED);
                line.setMaxWidth(Ui.dp(activity, 140));
                words.addView(line);
            }
            chip.addView(words, EddieViews.margins(activity, Ui.wrap(), 8, 0, 0, 0));
        }
        ImageButton remove = Ui.iconButton(activity, R.drawable.ms_close, item.name + " entfernen");
        remove.setOnClickListener(v -> {
            items.remove(item);
            show();
        });
        chip.addView(remove, new LinearLayout.LayoutParams(Ui.dp(activity, 36), Ui.dp(activity, 36)));
        return chip;
    }

    private void toast(String message) {
        Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
    }

    /** Copy what a content URI holds into a file, for readers that need one. */
    static long copy(Activity activity, Uri uri, File to, long most) throws IOException {
        try (InputStream in = activity.getContentResolver().openInputStream(uri); OutputStream out = Files.newOutputStream(to.toPath())) {
            if (in == null) throw new IOException("Die Datei lässt sich nicht lesen");
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            for (int n = in.read(buffer); n >= 0; n = in.read(buffer)) {
                total += n;
                if (total > most) throw new IOException("Die Datei ist zu groß");
                out.write(buffer, 0, n);
            }
            return total;
        }
    }
}
