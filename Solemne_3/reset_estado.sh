#!/usr/bin/env bash
# Reinicia el sistema desde cero (borra contenedores y datos) y espera a que todo esté healthy.
# Uso: bash Pruebas/scripts/reset_estado.sh [--build]
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ ! -f .env ] || [ ! -d runtime/certs ]; then
  echo "[reset] Primera vez: generando .env, contraseñas y certificados (Conexion/setup.py)"
  python3 Conexion/setup.py
fi
echo "[reset] docker compose down -v"
docker compose down -v --remove-orphans
if [ "${1:-}" = "--build" ]; then docker compose build; fi
echo "[reset] docker compose up -d"
docker compose up -d --no-build
echo -n "[reset] esperando servicios healthy"
for i in $(seq 1 90); do
  pend=$(docker compose ps --format '{{.Service}} {{.Health}}' | grep -v ' healthy$' | grep -v '^vault-init' || true)
  [ -z "$pend" ] && { echo; break; }
  echo -n "."; sleep 4
done
[ -n "${pend:-}" ] && { echo; echo "[reset] ERROR: servicios sin healthy:"; echo "$pend"; exit 1; }
code=$(docker inspect -f '{{.State.ExitCode}}' "$(docker compose ps -a -q vault-init)")
[ "$code" = "0" ] || { echo "[reset] ERROR: vault-init terminó con código $code"; exit 1; }
echo "[reset] Estado controlado listo: $(date '+%Y-%m-%d %H:%M:%S %z')"
