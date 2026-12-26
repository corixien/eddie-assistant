package app.buddy.assistant;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

/** "An Eddie senden" in other apps' share sheets: text goes into the chat, pictures to the crop screen first. */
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
        String shared = text != null && text.length() > 20_000 ? text.substring(0, 20_000) : text;
        if (stream == null) {
            toChat(shared);
            finish();
            return;
        }
        new Thread(() -> {
            try {
                Bitmap picture = read(stream);
                runOnUiThread(() -> {
                    try {
                        EddieCropActivity.open(this, picture, "share", shared);
                    } catch (Exception e) {
                        Toast.makeText(this, "Das Bild lässt sich nicht öffnen", Toast.LENGTH_LONG).show();
                    }
                    finish();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    Toast.makeText(this, "Das Bild lässt sich nicht lesen", Toast.LENGTH_LONG).show();
                    if (shared != null) toChat(shared);
                    finish();
                });
            }
        }, "eddie-share").start();
    }

    private void toChat(String text) {
        startActivity(new Intent(this, EddieChatActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EddieChatActivity.EXTRA_VIA, "share").putExtra(EddieChatActivity.EXTRA_TEXT, text));
    }

    private Bitmap read(Uri uri) throws Exception {
        // only what another app hands over by content URI; a file path could point into this app's own data
        if (!"content".equals(uri.getScheme())) throw new SecurityException("Nur geteilte Inhalte");
        return ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(), uri), (decoder, info, source) -> {
            int width = info.getSize().getWidth(), height = info.getSize().getHeight();
            float scale = Math.min(1f, 2400f / Math.max(width, height));
            decoder.setTargetSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
        });
    }
}
