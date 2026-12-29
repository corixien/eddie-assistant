package app.buddy.assistant;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/**
 * "Fragen" and the sessions on your PC live in the Claude app: a new chat there is an ordinary chat in your list on every
 * device. Eddie only opens it and hands over what you wrote; sending stays with you, and nothing of it reaches Eddie.
 */
final class EddieClaude {
    static final String APP = "com.anthropic.claude";
    private static final int MOST = 6000;

    private EddieClaude() {
    }

    /**
     * A new chat, with the words in its field and nothing left from before. They go through Claude's share target rather
     * than in the link: text that arrives in a link gets a red warning above it there. Sharing appends to a draft, so
     * {@link EddieDraft} clears the rest; where it can't, the link is used, which replaces the draft.
     */
    static boolean ask(Context c, String text) {
        String words = text == null ? "" : text.trim();
        if (words.length() > MOST) words = words.substring(0, MOST);
        if (words.isEmpty()) return link(c, "claude.ai/new");
        if (!EddieDraft.possible()) return link(c, "claude.ai/new?q=" + Uri.encode(words));
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").setPackage(APP)
                .putExtra(Intent.EXTRA_TEXT, words).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            c.startActivity(send);
            EddieDraft.keepOnly(words);
            return true;
        } catch (ActivityNotFoundException e) {
            return link(c, "claude.ai/new?q=" + Uri.encode(words)); // without the app: the browser
        }
    }

    /** The Code tab: the sessions on your PC, to carry on from here. */
    static boolean code(Context c) {
        return link(c, "claude.ai/code");
    }

    /** A picture into a new chat, through Claude's own share target. */
    static boolean picture(Context c, byte[] jpeg, String text) throws IOException {
        File file = FilesProvider.shareFile(c, "frage.jpg");
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(jpeg);
        }
        Uri uri = FilesProvider.shareUri(file.getName());
        Intent send = new Intent(Intent.ACTION_SEND).setType("image/jpeg").setPackage(APP)
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        send.setClipData(ClipData.newRawUri("", uri));
        String words = text == null ? "" : text.trim();
        if (!words.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, words);
        if (!start(c, send, "Die Claude-App ist nicht installiert")) return false;
        EddieDraft.keepOnly(words);
        return true;
    }

    private static boolean link(Context c, String path) {
        Intent app = new Intent(Intent.ACTION_VIEW, Uri.parse("claude://" + path)).setPackage(APP)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            c.startActivity(app);
            return true;
        } catch (ActivityNotFoundException e) {
            // without the Claude app: the same page in the browser
            return start(c, new Intent(Intent.ACTION_VIEW, Uri.parse("https://" + path)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    "Dafür fehlt die Claude-App");
        }
    }

    private static boolean start(Context c, Intent intent, String otherwise) {
        try {
            c.startActivity(intent);
            return true;
        } catch (RuntimeException e) {
            Toast.makeText(c, otherwise, Toast.LENGTH_LONG).show();
            return false;
        }
    }
}
