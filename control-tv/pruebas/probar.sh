#!/bin/bash
# Corre la prueba completa en una red aislada (necesita root). Uso: ./probar.sh carpeta_temporal
set -e
cd "$(dirname "$0")"; T=$(realpath -m "$1"); mkdir -p "$T/clases" "$T/cert" "$T/fotos"
for c in a b; do [ -f "$T/cert/$c.crt" ] || openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/cert/$c.key" -out "$T/cert/$c.crt" -days 99 -subj "/CN=LG$c" 2>/dev/null; done
javac -nowarn -d "$T/clases" ../java/mx/controltv/Ws.java ../java/mx/controltv/Red.java PuenteDePrueba.java
env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy timeout 100 unshare -n bash -c 'ip link set lo up; ip link add casa type veth peer name otra; ip link set otra up; ip addr add 192.168.77.10/24 brd + dev casa; ip link set casa up multicast on; ip route add default dev casa; exec node probar.js "$@"' _ "$T/clases" "$T/cert" "$T/fotos"
