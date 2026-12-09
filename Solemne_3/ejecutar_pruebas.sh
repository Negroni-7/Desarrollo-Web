#!/usr/bin/env bash
# Corrida completa: reinicio, E2E (escritorio y móvil) y backend. Resultados en Pruebas/resultados/<RUN_ID>/.
# Uso: RUN_ID=RUN07 EJECUTOR="Nombre" bash Pruebas/scripts/ejecutar_pruebas.sh
set -uo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
: "${RUN_ID:?Defina RUN_ID, por ejemplo RUN05}"
export TZ="${TZ:-America/Santiago}" RUN_ID
OUT="$RAIZ/Pruebas/resultados/$RUN_ID"
if [ -e "$OUT" ]; then echo "La carpeta $OUT ya existe: use otro RUN_ID (las corridas no se sobrescriben)"; exit 2; fi
mkdir -p "$OUT"
{
  echo "run_id=$RUN_ID"
  echo "inicio=$(date '+%Y-%m-%dT%H:%M:%S%z')"
  echo "zona_horaria=$TZ"
  echo "ejecutor=${EJECUTOR:-$(whoami)}"
  echo "version=$(git -C "$RAIZ" rev-parse --short HEAD 2>/dev/null || echo sin-git)"
  echo "docker=$(docker version --format '{{.Server.Version}}' 2>/dev/null)"
  echo "node=$(node --version)"
} > "$OUT/contexto_ejecucion.txt"
bash "$RAIZ/Pruebas/scripts/reset_estado.sh" 2>&1 | tee "$OUT/reset_estado.log"
[ "${PIPESTATUS[0]}" = 0 ] || { echo "Reset fallido: corrida bloqueada"; echo "estado=bloqueada" >> "$OUT/contexto_ejecucion.txt"; exit 3; }
(cd "$RAIZ/Pruebas/e2e" && npx playwright test 2>&1 | tee "$OUT/playwright_salida.txt")
E2E=${PIPESTATUS[0]}
(cd "$RAIZ" && docker compose --profile test run --rm --pull never tests 2>&1 | tee "$OUT/backend_pytest_salida.txt")
BK=${PIPESTATUS[0]}
cp "$RAIZ/runtime/test-results/junit.xml" "$OUT/backend_junit.xml" 2>/dev/null || true
echo "fin=$(date '+%Y-%m-%dT%H:%M:%S%z')" >> "$OUT/contexto_ejecucion.txt"
echo "E2E=$E2E BACKEND=$BK"
exit $(( E2E != 0 || BK != 0 ))
