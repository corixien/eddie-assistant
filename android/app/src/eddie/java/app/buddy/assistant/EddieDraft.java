package app.buddy.assistant;

import android.os.Bundle;
import android.os.Handler;
import android.os.SystemClock;
import android.util.Log;
import android.view.accessibility.AccessibilityNodeInfo;

/**
 * Claude puts what is shared to it below a draft that is still in its field. Where Eddie's accessibility service is on,
 * it then leaves only the new words there. It looks at that one input field and nothing else, and presses nothing.
 */
final class EddieDraft {
    private static final long EVERY = 200;
    /** how long the field has to stay as it is before Eddie believes it */
    private static final long SETTLED = 600;
    /** with no words to wait for, the field of the chat that was open before must not be taken for the new one */
    private static final long SETTLED_EMPTY = 1500;
    /** the Claude app may take a while to start */
    private static final long WATCH = 20_000;
    private static final long AFTER = 3000;

    private static Runnable watching;

    private EddieDraft() {
    }

    /** Without the service nothing in another app can be read or changed. */
    static boolean possible() {
        return ScreenService.get() != null;
    }

    /** words: what Claude's field is to hold, and nothing else; "" for a picture without words. */
    static void keepOnly(String words) {
        ScreenService service = ScreenService.get();
        if (service == null) return;
        Handler main = service.mainHandler();
        if (watching != null) main.removeCallbacks(watching);
        watching = new Runnable() {
            private long end = SystemClock.uptimeMillis() + WATCH;
            private String last;
            private long since;

            @Override
            public void run() {
                long now = SystemClock.uptimeMillis();
                // without words there is nothing to recognise, so only the field with the cursor counts
                AccessibilityNodeInfo field = field(service, !words.isEmpty());
                if (field == null) {
                    last = null;
                } else {
                    String has = text(field);
                    if (!has.equals(last)) {
                        last = has;
                        since = now;
                    } else if (words.isEmpty()) {
                        // what was in it when it came up goes; what is typed afterwards is yours
                        if (now - since >= SETTLED_EMPTY) {
                            if (!has.trim().isEmpty()) replace(field, has, words);
                            end = now;
                        }
                    } else if (now - since >= SETTLED && has.trim().endsWith("\n" + words)) {
                        // Claude put the new words below the old ones; only that is changed
                        replace(field, has, words);
                        since = now;
                        end = now + AFTER;
                    }
                }
                if (now < end) main.postDelayed(this, EVERY);
            }
        };
        main.postDelayed(watching, EVERY);
    }

    /** The input field of the Claude app, when it is what you see. */
    private static AccessibilityNodeInfo field(ScreenService service, boolean any) {
        AccessibilityNodeInfo root = service.getRootInActiveWindow();
        if (root == null || root.getPackageName() == null || !EddieClaude.APP.contentEquals(root.getPackageName())) return null;
        AccessibilityNodeInfo focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (focused != null && focused.isEditable()) return focused;
        return any ? editable(root, 0) : null;
    }

    private static AccessibilityNodeInfo editable(AccessibilityNodeInfo node, int depth) {
        if (node.isEditable()) return node;
        for (int i = 0; depth < 40 && i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            AccessibilityNodeInfo found = child == null ? null : editable(child, depth + 1);
            if (found != null) return found;
        }
        return null;
    }

    private static String text(AccessibilityNodeInfo field) {
        CharSequence text = field.getText();
        return text == null || field.isShowingHintText() ? "" : text.toString();
    }

    private static void replace(AccessibilityNodeInfo field, String has, String words) {
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, words);
        boolean done = field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
        // lengths only: what you write is nobody's business, not the log's either
        Log.i("Eddie", "Claude-Feld: " + has.length() + " Zeichen auf " + words.length() + (done ? "" : " (nicht angenommen)"));
    }
}
