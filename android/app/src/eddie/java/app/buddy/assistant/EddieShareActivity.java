package app.buddy.assistant;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;

/** "An Eddie senden" in other apps' share sheets: text and pictures go into the chat, to be sent from there. */
public final class EddieShareActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent from = getIntent();
        String text = from.getStringExtra(Intent.EXTRA_TEXT);
        String subject = from.getStringExtra(Intent.EXTRA_SUBJECT);
        if (subject != null && text != null && !text.startsWith(subject)) text = subject + "\n" + text;
        Uri stream = from.getParcelableExtra(Intent.EXTRA_STREAM);
        if (text == null && stream == null) {
            finish();
            return;
        }
        String shared = text;
        new Thread(() -> {
            String image = null;
            try {
                if (stream != null) image = encode(stream);
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, "Das Bild lässt sich nicht lesen", Toast.LENGTH_LONG).show());
            }
            String got = image;
            runOnUiThread(() -> {
                if (got != null || shared != null) {
                    Intent chat = new Intent(this, EddieChatActivity.class)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                            .putExtra(EddieChatActivity.EXTRA_VIA, "share");
                    if (shared != null) chat.putExtra(EddieChatActivity.EXTRA_TEXT, shared.length() > 20_000 ? shared.substring(0, 20_000) : shared);
                    if (got != null) chat.putExtra(EddieChatActivity.EXTRA_IMAGE, got);
                    startActivity(chat);
                }
                finish();
            });
        }, "eddie-share").start();
    }

    private String encode(Uri uri) throws Exception {
        // only what another app hands over by content URI; a file path could point into this app's own data
        if (!"content".equals(uri.getScheme())) throw new SecurityException("Nur geteilte Inhalte");
        Bitmap bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(), uri), (decoder, info, source) -> {
            int width = info.getSize().getWidth(), height = info.getSize().getHeight();
            float scale = Math.min(1f, 1280f / Math.max(width, height));
            decoder.setTargetSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
        });
        ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, 75, jpeg);
        return Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP);
    }
}
