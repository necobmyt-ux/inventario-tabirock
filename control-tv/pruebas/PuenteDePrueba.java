import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.stream.Collectors;
import mx.controltv.Red;
import mx.controltv.Ws;

/** Expone las mismas clases de red de la app a un navegador, para probarla sin teléfono. */
public class PuenteDePrueba {
    static final Map<Integer, Ws> SOCKETS = new ConcurrentHashMap<>();
    static final LinkedBlockingQueue<String> COLA = new LinkedBlockingQueue<>();

    static void emit(String tipo, int id, String dato) { COLA.add(tipo + "\n" + id + "\n" + dato); }

    static void responder(HttpExchange x, String tipo, byte[] b) throws IOException {
        x.getResponseHeaders().set("Content-Type", tipo);
        x.sendResponseHeaders(200, b.length == 0 ? -1 : b.length);
        x.getResponseBody().write(b);
        x.close();
    }

    public static void main(String[] a) throws Exception {
        Path assets = Path.of(a[0]);
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", 8099), 0);
        s.setExecutor(Executors.newCachedThreadPool());
        s.createContext("/eventos", x -> {
            try { responder(x, "text/plain; charset=utf-8", COLA.take().getBytes(StandardCharsets.UTF_8)); }
            catch (InterruptedException e) { x.close(); }
        });
        s.createContext("/llamar/", x -> {
            String m = x.getRequestURI().getPath().substring(8);
            String[] p = new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8).split("\u0001", -1);
            switch (m) {
                case "open": {
                    int id = Integer.parseInt(p[0]);
                    Ws ws = new Ws(p[1], p[2], new Ws.Listener() {
                        public void onOpen(String f) { emit("open", id, f); }
                        public void onText(String t) { emit("text", id, t); }
                        public void onClose(String r) { SOCKETS.remove(id); emit("close", id, r); }
                    });
                    SOCKETS.put(id, ws); ws.start(); break;
                }
                case "send": { Ws w = SOCKETS.get(Integer.parseInt(p[0])); if (w != null) w.send(p[1]); break; }
                case "close": { Ws w = SOCKETS.get(Integer.parseInt(p[0])); if (w != null) w.close(); break; }
                case "discover": emit("found", 0, Red.buscar().entrySet().stream()
                        .map(e -> "{\"ip\":\"" + e.getKey() + "\",\"uuid\":\"" + e.getValue() + "\"}")
                        .collect(Collectors.joining(",", "[", "]"))); break;
                case "wake": emit("wake", 0, "" + Red.encender(p[0], p[1])); break;
                case "icon": emit("icon", Integer.parseInt(p[0]), Red.icono(p[1], p[2])); break;
                default: break;
            }
            responder(x, "text/plain", new byte[0]);
        });
        s.createContext("/", x -> {
            String n = x.getRequestURI().getPath().substring(1);
            byte[] b = Files.readAllBytes(assets.resolve(n.isEmpty() ? "index.html" : n));
            responder(x, n.endsWith("css") ? "text/css" : n.endsWith("js") ? "text/javascript" : "text/html", b);
        });
        s.start();
        System.out.println("listo");
    }
}
