#!/bin/bash
# Arma ControlTV.apk.  Uso: HERRAMIENTAS=carpeta LLAVE=archivo.p12 ./armar.sh [versión] [salida.apk]
# Necesita: aapt2, zipalign, apksigner y javac (apt), y en HERRAMIENTAS:
#   r8.jar          https://storage.googleapis.com/r8-releases/raw/8.5.35/r8.jar
#   android-all.jar https://repo1.maven.org/maven2/org/robolectric/android-all/14-robolectric-10818077/
set -euo pipefail
cd "$(dirname "$0")"
V=${1:-1}; SALIDA=$(realpath -m "${2:-ControlTV.apk}"); AJ=$HERRAMIENTAS/android-all.jar; CLAVE=${CLAVE:-controltv}
O=$(mktemp -d); trap 'rm -rf "$O"' EXIT
[ -f "$LLAVE" ] || keytool -genkeypair -keystore "$LLAVE" -storetype PKCS12 -storepass "$CLAVE" -alias tv \
  -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Control TV"
aapt2 compile --dir res -o "$O/res.zip"
aapt2 link -o "$O/base.apk" -I "$AJ" --manifest AndroidManifest.xml -A assets \
  --min-sdk-version 26 --target-sdk-version 34 --version-code "$V" --version-name "1.$V" "$O/res.zip"
javac -nowarn -Xlint:-options --release 8 -cp "$AJ" -encoding UTF-8 -d "$O/clases" java/mx/controltv/*.java
java -cp "$HERRAMIENTAS/r8.jar" com.android.tools.r8.D8 --release --min-api 26 --lib "$AJ" --lib "$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")" --output "$O" $(find "$O/clases" -name '*.class')
(cd "$O" && zip -q base.apk classes.dex)
zipalign -f -p 4 "$O/base.apk" "$O/alineado.apk"
apksigner sign --ks "$LLAVE" --ks-pass "pass:$CLAVE" --v4-signing-enabled false --out "$SALIDA" "$O/alineado.apk"
apksigner verify "$SALIDA"
echo "Listo: $SALIDA"
