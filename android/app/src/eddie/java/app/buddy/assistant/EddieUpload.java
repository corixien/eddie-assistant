package app.buddy.assistant;

import android.app.Activity;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.IntConsumer;

/** Hands a file to the server in pieces; off the main thread. */
final class EddieUpload {
    private static final long MOST = 200L * 1024 * 1024;
    private static final int PIECE = 512 * 1024;

    private EddieUpload() {
    }

    static String send(Activity activity, Uri uri, String name, IntConsumer share) throws Exception {
        File copy = File.createTempFile("upload", null, activity.getCacheDir());
        try {
            long size = EddieComposer.copy(activity, uri, copy, MOST);
            String type = activity.getContentResolver().getType(uri);
            String id = call("upload.start", new JSONObject().put("name", name).put("size", size)
                    .put("mime", type == null ? "" : type)).getString("id");
            byte[] piece = new byte[PIECE];
            try (InputStream in = new FileInputStream(copy)) {
                long sent = 0;
                for (int n = in.read(piece); n > 0; n = in.read(piece)) {
                    call("upload.chunk", new JSONObject().put("id", id).put("data", Base64.encodeToString(piece, 0, n, Base64.NO_WRAP)));
                    sent += n;
                    share.accept((int) (sent * 100 / size));
                }
            }
            call("upload.done", new JSONObject().put("id", id));
            return id;
        } finally {
            copy.delete();
        }
    }

    private static JSONObject call(String method, JSONObject params) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        Object[] answer = new Object[1];
        String[] failed = new String[1];
        new Handler(Looper.getMainLooper()).post(() -> EddieLink.get().call(method, params, (result, error) -> {
            answer[0] = result;
            failed[0] = error;
            done.countDown();
        }));
        if (!done.await(60, TimeUnit.SECONDS)) throw new IOException("Der Server antwortet nicht");
        if (failed[0] != null) throw new IOException(failed[0]);
        return answer[0] instanceof JSONObject ? (JSONObject) answer[0] : new JSONObject();
    }
}
