package app.buddy.assistant;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/**
 * "An Eddie senden" in other apps' share sheets: text and files (pictures, audio, video, documents, several at once)
 * land in the chat, attached and not yet sent.
 */
public final class EddieShareActivity extends Activity {
    private static final long MOST = 200L * 1024 * 1024;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent from = getIntent();
        String text = from.getStringExtra(Intent.EXTRA_TEXT);
        String subject = from.getStringExtra(Intent.EXTRA_SUBJECT);
        if (subject != null && text != null && !text.startsWith(subject)) text = subject + "\n" + text;
        List<Uri> streams = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(from.getAction())) {
            List<Uri> many = from.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) streams.addAll(many);
        } else {
            Uri one = from.getParcelableExtra(Intent.EXTRA_STREAM);
            if (one != null) streams.add(one);
        }
        if (text == null && streams.isEmpty()) {
            finish();
            return;
        }
        String shared = text != null && text.length() > 20_000 ? text.substring(0, 20_000) : text;
        if (streams.isEmpty()) {
            toChat(shared);
            return;
        }
        // copied now: the right to read them ends with this screen
        new Thread(() -> {
            List<Object[]> files = new ArrayList<>();
            boolean failed = false;
            for (int i = 0; i < streams.size() && i < 12; i++) {
                Uri uri = streams.get(i);
                try {
                    // only what another app hands over, never a file path or this app's own data
                    String authority = uri.getAuthority();
                    if (!"content".equals(uri.getScheme()) || authority == null || authority.startsWith(getPackageName())) {
                        throw new SecurityException("Nur geteilte Inhalte");
                    }
                    String kind = EddieMedia.kind(this, uri), name = EddieMedia.name(this, uri);
                    File dir = new File(getCacheDir(), "shared-" + System.currentTimeMillis() + "-" + i);
                    File copy = new File(dir, name.replaceAll("[/\\\\]", "_"));
                    if (!dir.mkdirs()) throw new java.io.IOException("Kein Platz");
                    EddieComposer.copy(this, uri, copy, MOST);
                    files.add(new Object[]{kind, name, Uri.fromFile(copy)});
                } catch (Exception e) {
                    android.util.Log.w("eddie", "Teilen: " + e);
                    failed = true;
                }
            }
            boolean missed = failed;
            runOnUiThread(() -> {
                if (missed) Toast.makeText(this, "Nicht alles ließ sich übernehmen", Toast.LENGTH_LONG).show();
                for (Object[] file : files) EddieComposer.handOverFile((String) file[0], (String) file[1], (Uri) file[2], shared);
                toChat(files.isEmpty() ? shared : null);
            });
        }, "eddie-share").start();
    }

    private void toChat(String text) {
        Intent chat = new Intent(this, EddieChatActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (text != null) chat.putExtra(EddieChatActivity.EXTRA_TEXT, text);
        startActivity(chat);
        finish();
    }
}
