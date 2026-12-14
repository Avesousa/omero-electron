#!/usr/bin/env bash
# Arma el APK de prueba (beta) de Omero Caja en tu máquina. No publica nada.
#   cd mobile && cp .env.example .env   (y completá VITE_API_URL con el backend de beta)
#   npm install && npm run apk:beta
# Requisitos: Node 24+, JDK 21 y Android SDK (Android Studio lo instala; ANDROID_HOME o local.properties).
set -euo pipefail
cd "$(dirname "$0")/.."

falta() { printf "\033[31m✖ %s\033[0m\n" "$*"; exit 1; }
node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' || falta "Necesitás Node 24 o más nuevo (tenés $(node -v))."
command -v java >/dev/null || falta "Falta Java (JDK 21)."
[ -f .env ] || falta "Falta mobile/.env: copiá .env.example y completá VITE_API_URL."
grep -qE '^VITE_API_URL=.+' .env || falta "Completá VITE_API_URL en mobile/.env."
if [ -z "${ANDROID_HOME:-}${ANDROID_SDK_ROOT:-}" ] && [ ! -f android/local.properties ]; then
  falta "No encuentro el Android SDK: definí ANDROID_HOME (ej. ~/Android/Sdk o ~/Library/Android/sdk)."
fi

printf "\n▶ Build web\n";      npm run build
printf "\n▶ Copiar a Android\n"; npx cap sync android
printf "\n▶ Compilar APK\n";   (cd android && ./gradlew assembleDebug)

mkdir -p release
cp android/app/build/outputs/apk/debug/app-debug.apk release/omero-caja-beta.apk
printf "\n\033[32m✔ Listo: mobile/release/omero-caja-beta.apk\033[0m\n"
printf "  Para instalarlo con el celular por cable: adb install -r release/omero-caja-beta.apk\n"
