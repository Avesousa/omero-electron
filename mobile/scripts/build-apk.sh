#!/usr/bin/env bash
# Arma el APK de prueba de Omero Caja para mandarle a los usuarios de test. No publica nada.
#
#   cd mobile && cp .env.example .env        (y completá VITE_API_URL con el backend de beta)
#   npm install
#   bash scripts/crear-clave-prueba.sh       (una sola vez: la clave con la que se firman los APK)
#   npm run apk:prueba                       → mobile/release/omero-caja-<versión>.apk
#
# Requisitos: Node 24+, JDK 21 y Android SDK (Android Studio lo instala; ANDROID_HOME o android/local.properties).
# Sin clave también funciona, pero firma con la clave de depuración de tu máquina: quien ya lo tenga instalado
# no va a poder actualizar si después lo firmás con otra.
#
# Variables opcionales:
#   OMERO_KEYSTORE_PASSWORD / OMERO_KEY_PASSWORD   para no tipear la contraseña de la clave
#   OMERO_BUILD_NUMBER                             número de versión interno (por defecto, sale de la hora)
set -euo pipefail
cd "$(dirname "$0")/.."

falta() { printf "\033[31m✖ %s\033[0m\n" "$*"; exit 1; }
aviso() { printf "\033[33m! %s\033[0m\n" "$*"; }

# ─── Requisitos ────────────────────────────────────────────────
node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' || falta "Necesitás Node 24 o más nuevo (tenés $(node -v))."
command -v java >/dev/null || falta "Falta Java (JDK 21)."
[ -d node_modules ] || falta "Faltan las dependencias: corré npm install en mobile/."
[ -f .env ] || falta "Falta mobile/.env: copiá .env.example y completá VITE_API_URL."
API_URL="$(grep -E '^VITE_API_URL=' .env | tail -1 | cut -d= -f2- | tr -d '"'"'"' ')"
[ -n "$API_URL" ] || falta "Completá VITE_API_URL en mobile/.env."
case "$API_URL" in
  http://localhost*|http://127.*|http://10.*|http://192.168.*) falta "VITE_API_URL apunta a tu máquina ($API_URL): los celulares de prueba no la van a encontrar. Usá el backend de beta." ;;
  http://*) falta "VITE_API_URL tiene que ser https ($API_URL)." ;;
esac
if [ -z "${ANDROID_HOME:-}${ANDROID_SDK_ROOT:-}" ] && [ ! -f android/local.properties ]; then
  falta "No encuentro el Android SDK: definí ANDROID_HOME (ej. ~/Android/Sdk o ~/Library/Android/sdk)."
fi

# ─── Versión ───────────────────────────────────────────────────
VERSION_NAME="$(node -p 'require("./package.json").version')"
# Minutos desde 1970: siempre crece, así cada APK nuevo se instala encima del anterior.
BUILD_NUMBER="${OMERO_BUILD_NUMBER:-$(( $(date +%s) / 60 ))}"

# ─── Firma ─────────────────────────────────────────────────────
STORE_FILE="${OMERO_KEYSTORE_FILE:-}"
if [ -z "$STORE_FILE" ] && [ -f android/keystore.properties ]; then
  STORE_FILE="$(grep -E '^storeFile=' android/keystore.properties | cut -d= -f2-)"
fi
TASK=assembleRelease
OUT=android/app/build/outputs/apk/release/app-release.apk
if [ -n "$STORE_FILE" ]; then
  [ -f "$STORE_FILE" ] || falta "No encuentro la clave $STORE_FILE (revisá android/keystore.properties)."
  if [ -z "${OMERO_KEYSTORE_PASSWORD:-}" ]; then
    read -r -s -p "Contraseña de la clave de prueba: " OMERO_KEYSTORE_PASSWORD; echo
  fi
  export OMERO_KEYSTORE_FILE="$STORE_FILE" OMERO_KEYSTORE_PASSWORD
  [ -n "${OMERO_KEY_PASSWORD:-}" ] && export OMERO_KEY_PASSWORD
else
  aviso "No hay clave de prueba: firmo con la de depuración de esta máquina. Para crearla: bash scripts/crear-clave-prueba.sh"
  TASK=assembleDebug
  OUT=android/app/build/outputs/apk/debug/app-debug.apk
fi

# ─── Armado ────────────────────────────────────────────────────
printf "\n▶ Build web (API: %s)\n" "$API_URL"; npm run build
grep -rqs "$API_URL" dist/assets || falta "El build no apunta a $API_URL: revisá mobile/.env."
printf "\n▶ Copiar a Android\n"; npx cap sync android
printf "\n▶ Compilar APK %s (%s)\n" "$VERSION_NAME" "$BUILD_NUMBER"
(cd android && ./gradlew --quiet "$TASK" -PomeroVersionCode="$BUILD_NUMBER" -PomeroVersionName="$VERSION_NAME")

[ -f "$OUT" ] || falta "Gradle terminó pero no encuentro $OUT."
mkdir -p release
FINAL="release/omero-caja-$VERSION_NAME-$BUILD_NUMBER.apk"
cp "$OUT" "$FINAL"
cp "$OUT" release/omero-caja-prueba.apk   # siempre el último, con nombre fijo

SHA="$( (command -v sha256sum >/dev/null && sha256sum "$FINAL" || shasum -a 256 "$FINAL") | cut -d' ' -f1)"
printf "\n\033[32m✔ Listo: mobile/%s\033[0m\n" "$FINAL"
printf "  Versión %s (%s) · %s · SHA-256 %s\n" "$VERSION_NAME" "$BUILD_NUMBER" "$( [ "$TASK" = assembleRelease ] && echo 'firmado con la clave de prueba' || echo 'firma de depuración')" "$SHA"
printf "  Para mandarlo: pasá el archivo por WhatsApp, Drive o mail. En el celular, al abrirlo, Android pide permiso\n"
printf "  para \"instalar apps desconocidas\" desde esa app; se acepta una vez y queda.\n"
printf "  Por cable: adb install -r %s\n" "$FINAL"
