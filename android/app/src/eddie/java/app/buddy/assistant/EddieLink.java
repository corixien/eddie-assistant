package app.buddy.assistant;

import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The one connection to the Eddie server: the same request/response/event frames as shared/rpc.ts.
 * Listeners and answers arrive on the main thread.
 */
final class EddieLink {
    static final int OFFLINE = 0, CONNECTING = 1, ONLINE = 2, REJECTED = 3;

    interface Listener {
        default void onState(int state) {
        }

        /** data: JSONObject, JSONArray or null */
        default void onEvent(String name, Object data) {
        }
    }

    interface Reply {
        /** error null: result is JSONObject, JSONArray, a value or null */
        void done(Object result, String error);
    }

    /** Requests from the server to this phone; runs off the main thread. */
    interface Handler2 {
        Object handle(String method, JSONObject params) throws Exception;
    }

    private static final EddieLink INSTANCE = new EddieLink();

    static EddieLink get() {
        return INSTANCE;
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService sender = Executors.newSingleThreadExecutor();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final List<Listener> listeners = new CopyOnWriteArrayList<>();
    private final Map<Integer, Reply> pending = new HashMap<>();
    private int next = 1;

    private volatile int state = OFFLINE;
    private volatile Thread thread;
    private volatile EddieSocket socket;
    private String url, token;
    private String[] capabilities = new String[0];
    Handler2 handler;
    /** Told the server's home address once it has answered there; on the main thread. */
    java.util.function.Consumer<String> moved;

    private EddieLink() {
    }

    int state() {
        return state;
    }

    void listen(Listener l) {
        listeners.add(l);
    }

    void unlisten(Listener l) {
        listeners.remove(l);
    }

    /** Connect (or reconnect with new settings). Null or empty: stay offline. */
    synchronized void start(String newUrl, String newToken, String[] caps) {
        boolean same = thread != null && newUrl != null && newUrl.equals(url) && newToken.equals(token)
                && java.util.Arrays.equals(caps, capabilities);
        if (same) {
            kick();
            return;
        }
        stop();
        if (newUrl == null || newUrl.isEmpty() || newToken == null || newToken.isEmpty()) return;
        url = newUrl;
        token = newToken;
        capabilities = caps;
        thread = new Thread(this::run, "eddie-link");
        thread.start();
    }

    synchronized void stop() {
        Thread t = thread;
        thread = null;
        if (t != null) t.interrupt();
        EddieSocket s = socket;
        socket = null;
        if (s != null) s.close();
        set(OFFLINE);
    }

    /** The network changed or an alarm woke us: try again now rather than after the backoff. */
    void kick() {
        Thread t = thread;
        if (t != null && state != ONLINE) t.interrupt();
        else if (state == ONLINE) call("status.get", null, (r, e) -> {
            if (e != null) {
                EddieSocket s = socket;
                if (s != null) s.close();
            }
        });
    }

    private void set(int next) {
        if (state == next) return;
        state = next;
        main.post(() -> {
            for (Listener l : listeners) l.onState(next);
        });
    }

    private void run() {
        Thread me = Thread.currentThread();
        long delay = 1000;
        while (thread == me) {
            set(CONNECTING);
            try {
                EddieSocket s = new EddieSocket(url);
                if (thread != me) {
                    s.close();
                    return;
                }
                socket = s;
                JSONObject hello = new JSONObject().put("token", token).put("capabilities", new JSONArray(capabilities));
                int id = register((result, error) -> {
                    if (error == null) {
                        set(ONLINE);
                        Object avatar = result instanceof JSONObject ? ((JSONObject) result).opt("avatar") : null;
                        if (avatar != null) main.post(() -> {
                            for (Listener l : listeners) l.onEvent("avatar", avatar);
                        });
                        if (result instanceof JSONObject) consider(((JSONObject) result).optString("home", ""));
                    } else if (error.contains("nicht gekoppelt")) set(REJECTED);
                });
                s.send(frame(id, "hello", hello));
                for (String text = s.read(); text != null; text = s.read()) receive(s, text);
                if (s.closeCode == 4003) {
                    set(REJECTED);
                    return;
                }
                delay = 1000;
            } catch (IOException | JSONException | RuntimeException e) {
                android.util.Log.i("eddie", "Verbindung: " + e.getMessage());
            }
            EddieSocket s = socket;
            socket = null;
            if (s != null) s.close();
            fail("Verbindung ist geschlossen");
            if (state == REJECTED || thread != me) return;
            set(OFFLINE);
            try {
                Thread.sleep(delay);
                delay = Math.min(delay * 2, 60_000);
            } catch (InterruptedException e) {
                delay = 1000; // kicked, or stopping
            }
        }
    }

    /**
     * The server names an address that works from any network. Take it only once it answered there with our key,
     * and only an encrypted one (https, or inside Tailscale): a plain one may be another machine elsewhere.
     */
    private void consider(String home) {
        String from = url, key = token;
        boolean encrypted = home.startsWith("https://")
                || home.matches("http://100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.[0-9.]+(:[0-9]+)?");
        if (!encrypted || home.equals(from)) return;
        new Thread(() -> {
            if (refusal(home, key) != null) return;
            main.post(() -> {
                if (from.equals(url) && moved != null) moved.accept(home);
            });
        }, "eddie-move").start();
    }

    /**
     * Sign in once at this address: null when the server there accepts the key, otherwise what went wrong.
     * It sends the key, so only for an address the server itself named or the user typed. Blocks.
     */
    static String refusal(String address, String key) {
        EddieSocket s = null;
        try {
            s = new EddieSocket(address);
            s.send(frame(1, "hello", new JSONObject().put("token", key).put("capabilities", new JSONArray())));
            for (String text = s.read(); text != null; text = s.read()) {
                JSONObject answer = new JSONObject(text);
                if ("res".equals(answer.optString("t"))) return answer.optBoolean("ok") ? null : answer.optString("e", "Fehler");
            }
            return "Der Server hat die Verbindung geschlossen";
        } catch (IOException | JSONException | RuntimeException e) {
            return "Nicht erreichbar: " + e.getMessage();
        } finally {
            if (s != null) s.close();
        }
    }

    private synchronized int register(Reply reply) {
        int id = next++;
        if (reply != null) pending.put(id, reply);
        return id;
    }

    private static String frame(int id, String method, Object params) throws JSONException {
        return new JSONObject().put("t", "req").put("id", id).put("m", method)
                .put("p", params == null ? new JSONObject() : params).toString();
    }

    /** reply runs on the main thread, also when there is no connection. */
    void call(String method, JSONObject params, Reply reply) {
        EddieSocket s = socket;
        if (s == null || state != ONLINE) {
            if (reply != null) main.post(() -> reply.done(null, "Keine Verbindung zum Server"));
            return;
        }
        int id = register(reply);
        sender.execute(() -> {
            try {
                s.send(frame(id, method, params));
            } catch (IOException | JSONException e) {
                settle(id, null, "Keine Verbindung zum Server");
            }
        });
        // Verbindungen prüfen, Skills und Plugins laden und Abrufe der Dienste dauern länger
        boolean slow = method.startsWith("mcp.") || method.startsWith("skills.") || method.startsWith("plugins.") || method.equals("ext.catalog")
                || method.startsWith("services.");
        main.postDelayed(() -> settle(id, null, "Der Server antwortet nicht"), slow ? 300_000 : 60_000);
    }

    private void settle(int id, Object result, String error) {
        Reply reply;
        synchronized (this) {
            reply = pending.remove(id);
        }
        if (reply != null) main.post(() -> reply.done(result, error));
    }

    private void fail(String reason) {
        Integer[] ids;
        synchronized (this) {
            ids = pending.keySet().toArray(new Integer[0]);
        }
        for (int id : ids) settle(id, null, reason);
    }

    private void receive(EddieSocket s, String text) throws JSONException {
        JSONObject frame = new JSONObject(text);
        switch (frame.optString("t")) {
            case "res":
                Object result = frame.isNull("r") ? null : frame.opt("r");
                settle(frame.getInt("id"), result, frame.optBoolean("ok") ? null : frame.optString("e", "Fehler"));
                break;
            case "evt": {
                String name = frame.optString("n");
                Object data = frame.opt("d");
                main.post(() -> {
                    for (Listener l : listeners) l.onEvent(name, data);
                });
                break;
            }
            case "req": {
                int id = frame.getInt("id");
                String method = frame.optString("m");
                JSONObject params = frame.optJSONObject("p");
                worker.execute(() -> {
                    JSONObject answer = new JSONObject();
                    try {
                        answer.put("t", "res").put("id", id);
                        try {
                            if (handler == null) throw new IllegalStateException("Dieses Handy kann das gerade nicht");
                            Object value = handler.handle(method, params == null ? new JSONObject() : params);
                            answer.put("ok", true).put("r", value);
                        } catch (Exception e) {
                            answer.put("ok", false).put("e", e.getMessage() == null ? e.toString() : e.getMessage());
                        }
                        s.send(answer.toString());
                    } catch (IOException | JSONException e) {
                        android.util.Log.i("eddie", "Antwort ging nicht: " + e.getMessage());
                    }
                });
                break;
            }
            default:
        }
    }
}
