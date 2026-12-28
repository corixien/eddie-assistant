package app.buddy.assistant;

import android.net.Uri;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * The way back from a sign-in page in the phone's own browser. The page sends the browser to
 * http://localhost:&lt;port&gt;/oauth/callback; that's caught here and handed on to Eddie's server.
 */
final class EddieSignIn {
    private static ServerSocket waiting;

    static synchronized void catchReturn(String authorizeUrl) {
        String target = Uri.parse(authorizeUrl).getQueryParameter("redirect_uri");
        if (target == null) return;
        Uri back = Uri.parse(target);
        if (!"localhost".equals(back.getHost()) || back.getPort() <= 0) return;
        try {
            if (waiting != null) waiting.close();
            ServerSocket server = new ServerSocket(back.getPort(), 4, InetAddress.getByName("127.0.0.1"));
            server.setSoTimeout(10 * 60 * 1000);
            waiting = server;
            new Thread(() -> serve(server, back.getPath()), "eddie-signin").start();
        } catch (IOException ignored) { // the port is taken: whoever has it answers
        }
    }

    private static void serve(ServerSocket server, String path) {
        try (ServerSocket open = server) {
            boolean done = false;
            while (!done) {
                try (Socket client = open.accept()) {
                    client.setSoTimeout(10_000);
                    String line = new BufferedReader(new InputStreamReader(client.getInputStream(), StandardCharsets.US_ASCII)).readLine();
                    String[] parts = line == null ? new String[0] : line.split(" ");
                    Uri asked = parts.length > 1 ? Uri.parse(parts[1]) : null;
                    if (asked == null || !path.equals(asked.getPath()) || asked.getEncodedQuery() == null) {
                        answer(client, "404 Not Found", "");
                        continue;
                    }
                    String failure = forward(asked.getEncodedQuery());
                    answer(client, failure == null ? "200 OK" : "400 Bad Request", failure == null
                            ? "Angemeldet. Du kannst den Tab schließen und zu Eddie zurückgehen."
                            : "Die Anmeldung hat nicht geklappt: " + failure);
                    done = true;
                }
            }
        } catch (IOException ignored) { // nobody came back, or a newer sign-in took over
        }
    }

    private static String forward(String query) {
        CountDownLatch answered = new CountDownLatch(1);
        String[] failure = {"Keine Antwort vom Server"};
        try {
            EddieLink.get().call("mcp.callback", new JSONObject().put("query", query), (result, error) -> {
                failure[0] = error;
                answered.countDown();
            });
            answered.await(60, TimeUnit.SECONDS);
        } catch (JSONException | InterruptedException ignored) {
        }
        return failure[0];
    }

    private static void answer(Socket client, String status, String text) throws IOException {
        byte[] body = text.getBytes(StandardCharsets.UTF_8);
        OutputStream out = client.getOutputStream();
        out.write(("HTTP/1.1 " + status + "\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: "
                + body.length + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }
}
