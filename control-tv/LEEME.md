# Control TV

App de Android (8 o más nuevo) para controlar una TV LG con webOS por el Wi‑Fi de la casa. Pensada para la LG 55NU855BPSA.
Es independiente de la app de inventario de este repositorio.

- `assets/`: pantalla y lógica. `voz.js` interpreta las órdenes habladas.
- `java/`: conexión con la TV (`Ws`), búsqueda y encendido (`Red`) y la parte de Android (`MainActivity`).
- `armar.sh`: crea el APK. La llave de firma **no** está en el repositorio; con otra llave hay que desinstalar antes de actualizar.
- `pruebas/probar.sh`: prueba completa contra una TV simulada. Necesita root, `iproute2`, Playwright y el paquete `ws`.
