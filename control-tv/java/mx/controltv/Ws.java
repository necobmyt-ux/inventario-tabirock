package mx.controltv;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/** Cliente WebSocket mínimo para la TV. Sin dependencias de Android, para poder probarlo en la computadora. */
public final class Ws {
    public interface Listener {
        void onOpen(String fingerprint);
        void onText(String text);
        /** Se llama una sola vez. reason es "cert" si cambió el certificado de la TV. */
        void onClose(String reason);
    }

    private static final int MAX = 8 * 1024 * 1024;
    private static final int CONNECT_MS = 4000;
    private static final int PING_MS = 10000;

    private final String url;
    private final String pin;
    private final Listener listener;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final SecureRandom random = new SecureRandom();
    private volatile Socket socket;
    private volatile OutputStream out;
    private volatile boolean closed;

    public Ws(String url, String pin, Listener listener) {
        this.url = url;
        this.pin = pin == null ? "" : pin;
        this.listener = listener;
    }

    public void start() {
        Thread t = new Thread(this::run, "ws");
        t.setDaemon(true);
        t.start();
    }

    private void run() {
        String reason = "closed";
        try {
            URI u = new URI(url);
            boolean tls = "wss".equals(u.getScheme());
            int port = u.getPort() > 0 ? u.getPort() : (tls ? 443 : 80);
            Socket s = connect(u.getHost(), port, tls);
            String fp = s instanceof SSLSocket ? fingerprint((SSLSocket) s) : "";
            // Se compara antes de mandar nada: la clave guardada nunca llega a otro aparato.
            if (!pin.isEmpty() && !pin.equals(fp)) {
                throw new IOException("cert");
            }
            DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream()));
            out = s.getOutputStream();
            handshake(u, port, in);
            s.setSoTimeout(PING_MS);
            listener.onOpen(fp);
            read(in);
        } catch (Exception e) {
            reason = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
        } finally {
            close();
            listener.onClose(reason);
        }
    }

    private Socket connect(String host, int port, boolean tls) throws Exception {
        requireLocal(host);
        Socket raw = new Socket();
        socket = raw;
        if (closed) throw new IOException("closed");
        raw.connect(new InetSocketAddress(host, port), CONNECT_MS);
        raw.setTcpNoDelay(true);
        raw.setSoTimeout(6000);
        if (!tls) return raw;
        SSLSocket ssl = (SSLSocket) localTls().getSocketFactory().createSocket(raw, host, port, true);
        socket = ssl;
        ssl.startHandshake();
        return ssl;
    }

    /** Las TV usan un certificado propio, así que no hay autoridad que lo valide; se fija su huella al emparejar. */
    static SSLContext localTls() throws Exception {
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[] {new X509TrustManager() {
            @Override public void checkClientTrusted(X509Certificate[] c, String a) { }
            @Override public void checkServerTrusted(X509Certificate[] c, String a) { }
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        }}, null);
        return ctx;
    }

    static void requireLocal(String host) throws IOException {
        if (host == null || !host.matches("\\d{1,3}(\\.\\d{1,3}){3}")) throw new IOException("IP no válida");
        InetAddress a = InetAddress.getByName(host);
        if (!a.isSiteLocalAddress() && !a.isLinkLocalAddress() && !a.isLoopbackAddress()) {
            throw new IOException("La IP no es de tu red local");
        }
    }

    static String fingerprint(SSLSocket s) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256")
                .digest(s.getSession().getPeerCertificates()[0].getEncoded());
        StringBuilder b = new StringBuilder();
        for (byte x : d) b.append(String.format("%02x", x));
        return b.toString();
    }

    private void handshake(URI u, int port, DataInputStream in) throws IOException {
        byte[] k = new byte[16];
        random.nextBytes(k);
        String path = u.getRawPath() == null || u.getRawPath().isEmpty() ? "/" : u.getRawPath();
        if (u.getRawQuery() != null) path += "?" + u.getRawQuery();
        String req = "GET " + path + " HTTP/1.1\r\nHost: " + u.getHost() + ":" + port
                + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + base64(k)
                + "\r\nSec-WebSocket-Version: 13\r\n\r\n";
        out.write(req.getBytes(StandardCharsets.US_ASCII));
        out.flush();
        String status = line(in);
        if (!status.startsWith("HTTP/1.1 101")) throw new IOException("Respuesta: " + status);
        while (!line(in).isEmpty()) { /* cabeceras */ }
    }

    private static String line(InputStream in) throws IOException {
        StringBuilder b = new StringBuilder();
        int c;
        while ((c = in.read()) != '\n') {
            if (c < 0) throw new IOException("closed");
            if (c != '\r') b.append((char) c);
            if (b.length() > 8192) throw new IOException("Cabecera demasiado larga");
        }
        return b.toString();
    }

    private void read(DataInputStream in) throws IOException {
        ByteArrayOutputStream msg = new ByteArrayOutputStream();
        boolean waiting = false;
        while (!closed) {
            int b0;
            try {
                b0 = in.read();
            } catch (SocketTimeoutException e) {
                // 10 s de silencio: se pregunta una vez; si tampoco contesta, la TV se fue.
                if (waiting) throw new IOException("La TV dejó de responder");
                waiting = true;
                frame(9, new byte[0]);
                continue;
            }
            if (b0 < 0) return;
            waiting = false;
            int b1 = in.readUnsignedByte();
            long len = b1 & 127;
            if (len == 126) len = in.readUnsignedShort();
            else if (len == 127) len = in.readLong();
            if (len < 0 || len + msg.size() > MAX) throw new IOException("Mensaje demasiado grande");
            byte[] mask = new byte[4];
            if ((b1 & 128) != 0) in.readFully(mask);
            byte[] data = new byte[(int) len];
            in.readFully(data);
            if ((b1 & 128) != 0) for (int i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
            int op = b0 & 15;
            if (op == 8) return;
            if (op == 9) frame(10, data);
            if (op > 2) continue;
            msg.write(data, 0, data.length);
            if ((b0 & 128) != 0) {
                String text = new String(msg.toByteArray(), StandardCharsets.UTF_8);
                msg.reset();
                listener.onText(text);
            }
        }
    }

    public void send(String text) {
        frame(1, text.getBytes(StandardCharsets.UTF_8));
    }

    private void frame(int op, byte[] data) {
        try {
            writer.execute(() -> {
                OutputStream o = out;
                if (o == null) return;
                ByteArrayOutputStream b = new ByteArrayOutputStream(data.length + 14);
                b.write(128 | op);
                if (data.length < 126) {
                    b.write(128 | data.length);
                } else if (data.length < 65536) {
                    b.write(128 | 126);
                    b.write(data.length >> 8);
                    b.write(data.length);
                } else {
                    b.write(128 | 127);
                    for (int i = 7; i >= 0; i--) b.write((int) ((long) data.length >> (8 * i)));
                }
                byte[] mask = new byte[4];
                random.nextBytes(mask);
                b.write(mask, 0, 4);
                for (int i = 0; i < data.length; i++) b.write(data[i] ^ mask[i & 3]);
                try {
                    o.write(b.toByteArray());
                    o.flush();
                } catch (IOException e) {
                    close();
                }
            });
        } catch (RejectedExecutionException e) {
            // La conexión ya se cerró.
        }
    }

    public void close() {
        closed = true;
        writer.shutdown();
        Socket s = socket;
        if (s != null) {
            try { s.close(); } catch (IOException e) { /* ya cerrado */ }
        }
    }

    static String base64(byte[] d) {
        return java.util.Base64.getEncoder().encodeToString(d);
    }
}
