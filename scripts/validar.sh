#!/usr/bin/env bash
# Validaciones en la máquina. Reemplazan a las de GitHub Actions en los PR y en beta.
# Correlo antes de abrir o unir un PR:  ./scripts/validar.sh
# VALIDAR_SIN_INSTALAR=1 saltea la instalación de dependencias si ya las tenés.
set -euo pipefail
cd "$(dirname "$0")/.."
paso() { printf "\n\033[1m▶ %s\033[0m\n" "$*"; }
instalar() { [ "${VALIDAR_SIN_INSTALAR:-0}" = "1" ] || "$@"; }

paso "Dependencias (npm ci)";  instalar npm ci --no-audit --no-fund
instalar npm --prefix web ci --no-audit --no-fund
paso "Electron: tipos y tests"; npm run check
paso "POS (web): tipos y tests"; npm --prefix web run check
paso "POS (web): build";        npm --prefix web run build
instalar npm --prefix mobile ci --no-audit --no-fund
paso "Caja Android: tipos y tests"; npm --prefix mobile run check
paso "Caja Android: build web";     npm --prefix mobile run build

printf "\n\033[32m✔ Todo en orden.\033[0m\n"
