#!/usr/bin/env bash
# Arma la app de iPhone de prueba de Omero Caja y la sube a TestFlight (como omero-finance).
# Se corre en una Mac con Xcode. No publica nada en el App Store: TestFlight es solo para probadores
# y cada build dura 90 días.
#
#   cd mobile && cp .env.example .env        (VITE_API_URL con el backend de beta, en https)
#   cp .env.ios.example .env.ios             (y completá APPLE_TEAM_ID)
#   npm install
#   npm run ios:archivo      → arma mobile/ios/App/build/OmeroCaja.xcarchive, sin subir nada
#   npm run ios:testflight   → arma y sube el build a App Store Connect para TestFlight
#
# Requisitos: macOS, Xcode con tu cuenta de Apple Developer (Xcode > Settings > Accounts), CocoaPods,
# Node 24+ y la app "Omero Caja" creada en App Store Connect con el bundle ar.omero.caja.
#
# Variables opcionales:
#   OMERO_BUILD_NUMBER   número de build (por defecto AAMMDDhhmm, siempre crece)
#   SKIP_PODS=1          no correr pod install
set -euo pipefail

main() {
MODE="${1:-archivo}"
case "$MODE" in archivo|testflight) ;; *) echo "Uso: build-ios.sh [archivo|testflight]"; exit 1 ;; esac
cd "$(dirname "$0")/.."

falta() { printf "\033[31m✖ %s\033[0m\n" "$*"; exit 1; }

BUNDLE_ID="ar.omero.caja"
WORKSPACE="ios/App/App.xcworkspace"
SCHEME="App"
BUILD_DIR="ios/App/build"
ARCHIVE="$BUILD_DIR/OmeroCaja.xcarchive"

# ─── Requisitos ────────────────────────────────────────────────
[ "$(uname)" = "Darwin" ] || falta "La app de iPhone solo se puede armar en una Mac con Xcode."
command -v xcodebuild >/dev/null || falta "Falta Xcode (xcodebuild). Instalalo desde el App Store y abrilo una vez."
if [ -z "${SKIP_PODS:-}" ]; then
  command -v pod >/dev/null || falta "Falta CocoaPods. Instalalo con: brew install cocoapods"
fi
node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' || falta "Necesitás Node 24 o más nuevo (tenés $(node -v))."
[ -d node_modules ] || falta "Faltan las dependencias: corré npm install en mobile/."
[ -d ios/App ] || falta "No está el proyecto de iPhone (mobile/ios). Viene en la rama feature/caja-android-pulido."

[ -f .env ] || falta "Falta mobile/.env: copiá .env.example y completá VITE_API_URL."
API_URL="$(grep -E '^VITE_API_URL=' .env | tail -1 | cut -d= -f2- | tr -d '"'"'"' ')"
case "$API_URL" in
  https://*) ;;
  "") falta "Completá VITE_API_URL en mobile/.env." ;;
  *) falta "En iPhone VITE_API_URL tiene que ser https y no apuntar a tu máquina ($API_URL)." ;;
esac

[ -f .env.ios ] && set -a && . ./.env.ios && set +a
[ -n "${APPLE_TEAM_ID:-}" ] || falta "Falta APPLE_TEAM_ID: copiá .env.ios.example a .env.ios y completalo (lo ves en developer.apple.com > Membership)."

VERSION_NAME="$(node -p 'require("./package.json").version')"
BUILD_NUMBER="${OMERO_BUILD_NUMBER:-$(date +%y%m%d%H%M)}"

run_xcodebuild() {
  local log="$1"; shift
  mkdir -p "$(dirname "$log")"
  if xcodebuild "$@" 2>&1 | tee "$log" | awk '
    /^=== BUILD TARGET / { t=$4; if (t != last) { print "  ▸ " t; last=t } }
    /^Ld |^CodeSign / { if (!seen[$1]++) print "  ▸ " ($1=="Ld" ? "Enlazando" : "Firmando") }
    /error:/ { print "  ✗ " $0 }
    /\*\* [A-Z ]+(SUCCEEDED|FAILED) \*\*/ { print "  " $0 }
    { fflush() }'; then
    return 0
  fi
  echo "✗ Falló. Detalle completo en: $PWD/$log"; return 1
}

# ─── Armado ────────────────────────────────────────────────────
printf "▶ Build web (API: %s)\n" "$API_URL"; npm run build
grep -rqs "$API_URL" dist/assets || falta "El build no apunta a $API_URL: revisá mobile/.env."
printf "\n▶ Copiar a iPhone\n"; npx cap copy ios
if [ -z "${SKIP_PODS:-}" ]; then
  if [ -f ios/App/Pods/Manifest.lock ] && cmp -s ios/App/Podfile.lock ios/App/Pods/Manifest.lock; then
    echo "▸ Pods al día (se omite pod install)"
  else
    printf "\n▶ pod install\n"; (cd ios/App && pod install)
  fi
fi

printf "\n▶ Archivando %s (build %s). Detalle en mobile/%s/archive.log\n" "$VERSION_NAME" "$BUILD_NUMBER" "$BUILD_DIR"
rm -rf "$ARCHIVE"
run_xcodebuild "$BUILD_DIR/archive.log" \
  -workspace "$WORKSPACE" \
  -scheme "$SCHEME" \
  -configuration Release \
  -destination "generic/platform=iOS" \
  -archivePath "$ARCHIVE" \
  -allowProvisioningUpdates \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  CODE_SIGN_STYLE=Automatic \
  MARKETING_VERSION="$VERSION_NAME" \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
  archive

# ─── Verificaciones ────────────────────────────────────────────
APP_DIR="$(find "$ARCHIVE/Products/Applications" -maxdepth 1 -name '*.app' | head -n 1)"
[ -n "$APP_DIR" ] || falta "No encontré la app dentro del archivo."
FOUND_ID="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$APP_DIR/Info.plist")"
[ "$FOUND_ID" = "$BUNDLE_ID" ] || falta "Bundle ID $FOUND_ID: se esperaba $BUNDLE_ID (Apple lo tomaría como otra app)."
grep -rqs "$API_URL" "$APP_DIR/public" || falta "La app empaquetada no apunta a $API_URL."
if grep -rqsE "http://(localhost|127\.|192\.168\.|10\.)" "$APP_DIR/public"; then falta "La app empaquetada tiene una URL local."; fi
echo "✓ Bundle ID $BUNDLE_ID · API $API_URL"

if [ "$MODE" = "archivo" ]; then
  printf "\n\033[32m✔ Listo: mobile/%s\033[0m\n" "$ARCHIVE"
  echo "  Para subirlo: npm run ios:testflight, o Xcode > Window > Organizer > Distribute App."
  exit 0
fi

PLIST="$BUILD_DIR/ExportOptions.plist"
cat > "$PLIST" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
</dict>
</plist>
PLIST_EOF

printf "\n▶ Subiendo a App Store Connect\n"
run_xcodebuild "$BUILD_DIR/export.log" -exportArchive \
  -archivePath "$ARCHIVE" \
  -exportOptionsPlist "$PLIST" \
  -exportPath "$BUILD_DIR/export" \
  -allowProvisioningUpdates
printf "\n\033[32m✔ Subido el build %s (%s).\033[0m\n" "$VERSION_NAME" "$BUILD_NUMBER"
echo "  En unos minutos aparece en App Store Connect > Omero Caja > TestFlight."
echo "  Probadores internos (de tu equipo): lo ven enseguida. Externos: el primer build pasa una revisión corta de Apple."
echo "  Cada probador instala la app TestFlight y entra con la invitación. El build dura 90 días."
}

main "$@"
