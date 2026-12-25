#!/usr/bin/env bash
# Crea, una sola vez, la clave con la que se firman los APK de prueba de Omero Caja.
# Con la misma clave, cada APK nuevo se instala encima del anterior sin desinstalar ni perder los datos.
#   cd mobile && bash scripts/crear-clave-prueba.sh
# La clave queda FUERA del repo (por defecto en ~/.omero/). Guardá una copia y la contraseña en un lugar seguro:
# si se pierde, los que tengan la app instalada van a tener que desinstalarla para poner la nueva.
set -euo pipefail
cd "$(dirname "$0")/.."

falta() { printf "\033[31m✖ %s\033[0m\n" "$*"; exit 1; }
command -v keytool >/dev/null || falta "Falta keytool (viene con el JDK 21)."

DEST="${1:-$HOME/.omero/omero-caja-prueba.jks}"
ALIAS="omero-caja"
[ -e "$DEST" ] && falta "Ya existe $DEST. Si querés usarla, solo apuntá android/keystore.properties a ese archivo."
mkdir -p "$(dirname "$DEST")"

printf "▶ Creando la clave en %s\n" "$DEST"
printf "  keytool te va a pedir una contraseña (mínimo 6 caracteres). No la guardes en el repo.\n\n"
keytool -genkeypair -v -keystore "$DEST" -alias "$ALIAS" -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=Omero Caja Prueba, O=Omero, C=AR"
chmod 600 "$DEST"

DEST_ABS="$(cd "$(dirname "$DEST")" && pwd)/$(basename "$DEST")"
cat > android/keystore.properties <<PROPS
# Generado por scripts/crear-clave-prueba.sh. No se sube al repo.
storeFile=$DEST_ABS
keyAlias=$ALIAS
PROPS

printf "\n\033[32m✔ Listo.\033[0m La clave está en %s y android/keystore.properties apunta a ella.\n" "$DEST_ABS"
printf "  Ahora: npm run apk:prueba\n"
