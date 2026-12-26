#!/usr/bin/env bash
# Arma Omero Caja para Android. No publica nada.
#
#   bash scripts/build-apk.sh [beta|produccion] [apk|aab]
#   npm run apk:prueba       → "Omero Caja Beta" en APK, para mandar a los probadores (backend de .env.beta)
#   npm run apk:produccion   → "Omero Caja" en APK (backend de .env.produccion)
#   npm run aab:tienda       → "Omero Caja" en AAB, el archivo que se sube a Google Play
#
# Antes: cp .env.beta.example .env.beta y cp .env.produccion.example .env.produccion (y completá VITE_API_URL),
# npm install, y una sola vez bash scripts/crear-clave-prueba.sh (la clave con la que se firma).
# Las dos versiones se pueden tener instaladas a la vez en el mismo celular.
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

AMBIENTE="${1:-beta}"
FORMATO="${2:-apk}"
case "$AMBIENTE" in beta|produccion) ;; *) echo "Uso: build-apk.sh [beta|produccion] [apk|aab]"; exit 1 ;; esac
case "$FORMATO" in apk|aab) ;; *) echo "Uso: build-apk.sh [beta|produccion] [apk|aab]"; exit 1 ;; esac
ENV_FILE=".env.$AMBIENTE"
FLAVOR_CAP="$(printf '%s' "${AMBIENTE:0:1}" | tr '[:lower:]' '[:upper:]')${AMBIENTE:1}"
APP_LABEL="$( [ "$AMBIENTE" = beta ] && echo 'Omero Caja Beta' || echo 'Omero Caja')"

falta() { printf "\033[31m✖ %s\033[0m\n" "$*"; exit 1; }
aviso() { printf "\033[33m! %s\033[0m\n" "$*"; }

# ─── Requisitos ────────────────────────────────────────────────
node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' || falta "Necesitás Node 24 o más nuevo (tenés $(node -v))."
command -v java >/dev/null || falta "Falta Java (JDK 21)."
[ -d node_modules ] || falta "Faltan las dependencias: corré npm install en mobile/."
[ -f "$ENV_FILE" ] || falta "Falta mobile/$ENV_FILE: copiá $ENV_FILE.example y completá VITE_API_URL."
API_URL="$(grep -E '^VITE_API_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"'"'"' ')"
[ -n "$API_URL" ] || falta "Completá VITE_API_URL en mobile/$ENV_FILE."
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
if [ "$FORMATO" = aab ]; then
  TASK="bundle${FLAVOR_CAP}Release"
  OUT="android/app/build/outputs/bundle/${AMBIENTE}Release/app-${AMBIENTE}-release.aab"
else
  TASK="assemble${FLAVOR_CAP}Release"
  OUT="android/app/build/outputs/apk/${AMBIENTE}/release/app-${AMBIENTE}-release.apk"
fi
if [ "$FORMATO" = aab ] && [ -z "$STORE_FILE" ]; then
  falta "Para Google Play el AAB va firmado con tu clave de subida: corré bash scripts/crear-clave-prueba.sh (o apuntá android/keystore.properties a tu clave)."
fi
if [ -n "$STORE_FILE" ]; then
  [ -f "$STORE_FILE" ] || falta "No encuentro la clave $STORE_FILE (revisá android/keystore.properties)."
  if [ -z "${OMERO_KEYSTORE_PASSWORD:-}" ]; then
    read -r -s -p "Contraseña de la clave de prueba: " OMERO_KEYSTORE_PASSWORD; echo
  fi
  export OMERO_KEYSTORE_FILE="$STORE_FILE" OMERO_KEYSTORE_PASSWORD
  [ -n "${OMERO_KEY_PASSWORD:-}" ] && export OMERO_KEY_PASSWORD
else
  aviso "No hay clave de prueba: firmo con la de depuración de esta máquina. Para crearla: bash scripts/crear-clave-prueba.sh"
  TASK="assemble${FLAVOR_CAP}Debug"
  OUT="android/app/build/outputs/apk/${AMBIENTE}/debug/app-${AMBIENTE}-debug.apk"
fi

# ─── Armado ────────────────────────────────────────────────────
printf "\n▶ Build web de %s (API: %s)\n" "$APP_LABEL" "$API_URL"; npm run "build:$AMBIENTE"
grep -rqs "$API_URL" dist/assets || falta "El build no apunta a $API_URL: revisá mobile/.env."
printf "\n▶ Copiar a Android\n"; npx cap sync android
printf "\n▶ Compilar %s de %s %s (%s)\n" "$(echo "$FORMATO" | tr a-z A-Z)" "$APP_LABEL" "$VERSION_NAME" "$BUILD_NUMBER"
(cd android && ./gradlew --quiet "$TASK" -PomeroVersionCode="$BUILD_NUMBER" -PomeroVersionName="$VERSION_NAME")

[ -f "$OUT" ] || falta "Gradle terminó pero no encuentro $OUT."
mkdir -p release
NAME="$( [ "$AMBIENTE" = beta ] && echo omero-caja-beta || echo omero-caja)"
FINAL="release/$NAME-$VERSION_NAME-$BUILD_NUMBER.$FORMATO"
cp "$OUT" "$FINAL"
cp "$OUT" "release/$NAME.$FORMATO"   # siempre el último, con nombre fijo

SHA="$( (command -v sha256sum >/dev/null && sha256sum "$FINAL" || shasum -a 256 "$FINAL") | cut -d' ' -f1)"
printf "\n\033[32m✔ Listo: mobile/%s\033[0m\n" "$FINAL"
printf "  Versión %s (%s) · %s · SHA-256 %s\n" "$VERSION_NAME" "$BUILD_NUMBER" "$(case "$TASK" in *Release) echo 'firmado con tu clave' ;; *) echo 'firma de depuración' ;; esac)" "$SHA"
if [ "$FORMATO" = aab ]; then
  printf "  Subilo en Google Play Console > %s > Prueba (interna o cerrada) > Crear versión.\n" "$APP_LABEL"
  printf "  Un AAB no se instala directo en el celular: para probar a mano usá npm run apk:produccion.\n"
else
  printf "  Para mandarlo: pasá el archivo por WhatsApp, Drive o mail. En el celular, al abrirlo, Android pide permiso\n"
  printf "  para \"instalar apps desconocidas\" desde esa app; se acepta una vez y queda.\n"
  printf "  Por cable: adb install -r %s\n" "$FINAL"
fi
