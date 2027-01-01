package mx.controltv;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

/** Búsqueda de la TV, encendido por red (Wake-on-LAN) e iconos. Sin dependencias de Android. */
public final class Red {
    private Red() { }

    private static final String LG = "urn:lge-com:service:webos-second-screen:1";
    private static final Pattern USN = Pattern.compile("(?im)^USN:\\s*uuid:([^:\\s]+)");

    /** Devuelve IP -> identificador (vacío si solo se encontró por el puerto). */
    public static Map<String, String> buscar() {
        Map<String, String> found = ssdp();
        return found.isEmpty() ? puertos() : found;
    }

    private static Map<String, String> ssdp() {
        Map<String, String> found = new TreeMap<>();
        byte[] q = ("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: "
                + LG + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
        try (DatagramSocket s = new DatagramSocket()) {
            s.setSoTimeout(400);
            InetAddress group = InetAddress.getByName("239.255.255.250");
            long end = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(3200);
            long next = 0;
            byte[] buf = new byte[4096];
            while (System.nanoTime() < end) {
                if (System.nanoTime() > next) {
                    s.send(new DatagramPacket(q, q.length, group, 1900));
                    next = System.nanoTime() + TimeUnit.SECONDS.toNanos(1);
                }
                try {
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    s.receive(p);
                    String r = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8);
                    if (!r.contains(LG)) continue;
                    Matcher m = USN.matcher(r);
                    found.put(p.getAddress().getHostAddress(), m.find() ? m.group(1) : "");
                } catch (SocketTimeoutException e) { /* seguir esperando */ }
            }
        } catch (IOException e) { /* sin multicast: se prueban los puertos */ }
        return found;
    }

    /** Algunos módems bloquean la búsqueda normal: se prueba el puerto de la TV en las 254 direcciones de la casa. */
    private static Map<String, String> puertos() {
        Map<String, String> found = new ConcurrentHashMap<>();
        ExecutorService pool = Executors.newFixedThreadPool(64);
        for (InterfaceAddress ia : locales()) {
            byte[] base = ia.getAddress().getAddress();
            for (int i = 1; i < 255; i++) {
                byte[] b = base.clone();
                if ((b[3] & 255) == i) continue;
                b[3] = (byte) i;
                pool.execute(() -> {
                    try (Socket s = new Socket()) {
                        InetAddress a = InetAddress.getByAddress(b);
                        s.connect(new InetSocketAddress(a, 3001), 900);
                        found.put(a.getHostAddress(), "");
                    } catch (IOException e) { /* no hay TV ahí */ }
                });
            }
        }
        pool.shutdown();
        try {
            pool.awaitTermination(8, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        pool.shutdownNow();
        return new TreeMap<>(found);
    }

    private static List<InterfaceAddress> locales() {
        List<InterfaceAddress> r = new ArrayList<>();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback() || n.isPointToPoint()) continue;
                for (InterfaceAddress a : n.getInterfaceAddresses()) {
                    if (a.getAddress() instanceof Inet4Address && a.getAddress().isSiteLocalAddress()) r.add(a);
                }
            }
        } catch (IOException e) { /* sin red */ }
        return r;
    }

    static byte[] paquete(String mac) throws IOException {
        String h = mac.replaceAll("[^0-9A-Fa-f]", "");
        if (h.length() != 12) throw new IOException("MAC no válida");
        byte[] p = new byte[102];
        for (int i = 0; i < 6; i++) p[i] = (byte) 255;
        for (int i = 6; i < p.length; i++) {
            int j = (i % 6) * 2;
            p[i] = (byte) Integer.parseInt(h.substring(j, j + 2), 16);
        }
        return p;
    }

    /** macs separadas por coma. Devuelve true si salió al menos un paquete. */
    public static boolean encender(String macs, String ip) {
        boolean sent = false;
        List<InetAddress> to = new ArrayList<>();
        try {
            to.add(InetAddress.getByName("255.255.255.255"));
            if (ip != null && !ip.isEmpty()) {
                Ws.requireLocal(ip);
                to.add(InetAddress.getByName(ip));
            }
        } catch (IOException e) { /* se usa lo que haya */ }
        for (InterfaceAddress a : locales()) if (a.getBroadcast() != null) to.add(a.getBroadcast());
        try (DatagramSocket s = new DatagramSocket()) {
            s.setBroadcast(true);
            for (int round = 0; round < 4; round++) {
                for (String mac : macs.split(",")) {
                    for (InetAddress a : to) {
                        try {
                            byte[] p = paquete(mac);
                            s.send(new DatagramPacket(p, p.length, a, 9));
                            sent = true;
                        } catch (IOException e) { /* probar el siguiente destino */ }
                    }
                }
                Thread.sleep(120);
            }
        } catch (IOException e) {
            return sent;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return sent;
    }

    /** Descarga el icono de una app desde la TV y lo devuelve como data URI, o "" si no se pudo. */
    public static String icono(String url, String ip) {
        try {
            URL u = new URL(url);
            if (!u.getHost().equals(ip)) return "";
            Ws.requireLocal(ip);
            URLConnection c = u.openConnection(java.net.Proxy.NO_PROXY);
            if (c instanceof HttpsURLConnection) {
                HttpsURLConnection h = (HttpsURLConnection) c;
                h.setSSLSocketFactory(Ws.localTls().getSocketFactory());
                h.setHostnameVerifier((host, session) -> host.equals(ip));
            }
            c.setConnectTimeout(4000);
            c.setReadTimeout(6000);
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) {
                    b.write(buf, 0, n);
                    if (b.size() > 1024 * 1024) return "";
                }
                byte[] d = b.toByteArray();
                boolean jpg = d.length > 2 && (d[0] & 255) == 0xFF;
                return "data:image/" + (jpg ? "jpeg" : "png") + ";base64," + Ws.base64(d);
            }
        } catch (Exception e) {
            return "";
        }
    }
}
