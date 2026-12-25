package app.buddy.assistant;

import android.util.Base64;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/** A small WebSocket client (RFC 6455), text messages only: all Eddie's server needs. */
final class EddieSocket {
    private static final int MAX_MESSAGE = 24 * 1024 * 1024;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final Socket socket;
    private final DataInputStream in;
    private final OutputStream out;
    private volatile boolean closed;

    /** url: http(s)://host[:port][/path]; the server's socket is at /ws below it. Blocks until the handshake is done. */
    EddieSocket(String url) throws IOException {
        URI uri = URI.create(url.replaceAll("/+$", "") + "/ws");
        boolean tls = "https".equalsIgnoreCase(uri.getScheme());
        String host = uri.getHost();
        if (host == null) throw new IOException("Ungültige Adresse");
        int port = uri.getPort() > 0 ? uri.getPort() : tls ? 443 : 80;
        Socket plain = new Socket();
        plain.connect(new InetSocketAddress(host, port), 15_000);
        Socket s = plain;
        if (tls) {
            SSLSocket ssl = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(plain, host, port, true);
            SSLParameters params = ssl.getSSLParameters();
            params.setEndpointIdentificationAlgorithm("HTTPS"); // without this the certificate's name is not checked
            ssl.setSSLParameters(params);
            ssl.setSoTimeout(20_000);
            ssl.startHandshake();
            s = ssl;
        }
        socket = s;
        socket.setSoTimeout(20_000);
        in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
        out = socket.getOutputStream();
        handshake(uri, host, port, tls);
        socket.setSoTimeout(90_000); // the server pings every 30 s; silence this long means the line is dead
    }

    private void handshake(URI uri, String host, int port, boolean tls) throws IOException {
        byte[] nonce = new byte[16];
        RANDOM.nextBytes(nonce);
        String key = Base64.encodeToString(nonce, Base64.NO_WRAP);
        String authority = port == (tls ? 443 : 80) ? host : host + ":" + port;
        String request = "GET " + uri.getRawPath() + " HTTP/1.1\r\nHost: " + authority
                + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + key
                + "\r\nSec-WebSocket-Version: 13\r\n\r\n";
        out.write(request.getBytes(StandardCharsets.US_ASCII));
        out.flush();
        String status = line(in);
        if (!status.startsWith("HTTP/1.1 101")) throw new IOException("Der Server nimmt die Verbindung nicht an (" + status + ")");
        String accept = null;
        for (String header = line(in); !header.isEmpty(); header = line(in)) {
            int colon = header.indexOf(':');
            if (colon > 0 && header.substring(0, colon).trim().equalsIgnoreCase("Sec-WebSocket-Accept")) {
                accept = header.substring(colon + 1).trim();
            }
        }
        try {
            byte[] sha = MessageDigest.getInstance("SHA-1")
                    .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII));
            if (!Base64.encodeToString(sha, Base64.NO_WRAP).equals(accept)) throw new IOException("Kein WebSocket-Server");
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        for (int b = in.read(); b != '\n'; b = in.read()) {
            if (b < 0) throw new IOException("Verbindung beendet");
            if (b != '\r') bytes.write(b);
            if (bytes.size() > 8192) throw new IOException("Antwort zu lang");
        }
        return bytes.toString("US-ASCII");
    }

    /** The next text message, answering pings on the way; null when the server closed (its code in {@link #closeCode}). */
    String read() throws IOException {
        ByteArrayOutputStream message = new ByteArrayOutputStream();
        while (true) {
            int first = in.readUnsignedByte(), second = in.readUnsignedByte();
            int opcode = first & 0x0F;
            long length = second & 0x7F;
            if (length == 126) length = in.readUnsignedShort();
            else if (length == 127) length = in.readLong();
            if (length < 0 || length + message.size() > MAX_MESSAGE) throw new IOException("Nachricht zu groß");
            byte[] mask = null;
            if ((second & 0x80) != 0) {
                mask = new byte[4];
                in.readFully(mask);
            }
            byte[] data = new byte[(int) length];
            in.readFully(data);
            if (mask != null) for (int i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
            if (opcode == 8) {
                closeCode = data.length >= 2 ? ((data[0] & 0xFF) << 8) | (data[1] & 0xFF) : 1000;
                return null;
            }
            if (opcode == 9) {
                frame(10, data);
                continue;
            }
            if (opcode == 10) continue;
            message.write(data);
            if ((first & 0x80) != 0) return message.toString("UTF-8");
        }
    }

    int closeCode;

    void send(String text) throws IOException {
        frame(1, text.getBytes(StandardCharsets.UTF_8));
    }

    private synchronized void frame(int opcode, byte[] data) throws IOException {
        if (closed) throw new IOException("Verbindung ist geschlossen");
        ByteArrayOutputStream frame = new ByteArrayOutputStream(data.length + 14);
        frame.write(0x80 | opcode);
        if (data.length < 126) {
            frame.write(0x80 | data.length);
        } else if (data.length < 65536) {
            frame.write(0x80 | 126);
            frame.write(data.length >> 8);
            frame.write(data.length & 0xFF);
        } else {
            frame.write(0x80 | 127);
            for (int shift = 56; shift >= 0; shift -= 8) frame.write((int) (((long) data.length >> shift) & 0xFF));
        }
        byte[] mask = new byte[4];
        RANDOM.nextBytes(mask);
        frame.write(mask);
        for (int i = 0; i < data.length; i++) frame.write(data[i] ^ mask[i % 4]);
        out.write(frame.toByteArray());
        out.flush();
    }

    void close() {
        closed = true;
        try {
            socket.close();
        } catch (IOException ignored) {
        }
    }
}
