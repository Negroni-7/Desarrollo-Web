// Verificación independiente de la pantalla: consultas a MongoDB, logs por X-Request-Id y fallos controlados.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const COMPOSE_DIR = process.env.COMPOSE_DIR || path.resolve(__dirname, '../../..');
const BASE_URL = process.env.BASE_URL || 'https://localhost:8443';

function dockerCompose(args, opts = {}) {
  return execFileSync('docker', ['compose', ...args], {
    cwd: COMPOSE_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: opts.timeout || 120000, maxBuffer: 256 * 1024 * 1024,
  });
}

function leerEnv() {
  const out = {};
  for (const linea of fs.readFileSync(path.join(COMPOSE_DIR, '.env'), 'utf8').split('\n')) {
    const m = linea.match(/^([A-Z_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

/** Cuentas sembradas por vault-init (archivo local, no versionado). */
function credenciales() {
  const archivo = path.join(COMPOSE_DIR, 'runtime', 'seed-out', 'seed_credentials.txt');
  const out = {};
  for (const linea of fs.readFileSync(archivo, 'utf8').split('\n')) {
    const [rol, email, password] = linea.trim().split(/\s+/);
    if (email && email.includes('@')) out[rol] = { email, password };
  }
  return out;
}

/** Ejecuta una expresión de mongosh sobre la base `db` y devuelve el resultado como objeto JS. */
function mongo(db, expresion) {
  const env = leerEnv();
  const salida = dockerCompose(['exec', '-T', 'mongo', 'mongosh', '--quiet', '--tls', '--tlsCAFile', '/certs/ca.crt',
    '--host', 'localhost', '-u', env.MONGO_ROOT_USER, '-p', env.MONGO_ROOT_PASSWORD, '--authenticationDatabase', 'admin',
    db, '--eval', `EJSON.stringify(${expresion}, {relaxed: true})`]);
  const linea = salida.trim().split('\n').pop();
  return JSON.parse(linea);
}

/** Logs de los servicios desde `desdeIso` que mencionan alguno de los request ids dados. */
function logsPorRequestId(desdeIso, requestIds) {
  if (!requestIds.length) return [];
  let salida = '';
  try {
    salida = dockerCompose(['logs', '--no-color', '--no-log-prefix', '--timestamps', '--since', desdeIso,
      'gateway', 'auth', 'clients', 'inventory', 'orders', 'payments', 'tastings', 'analytics', 'graphql', 'sandbox'], { timeout: 60000 });
  } catch (e) {
    salida = e.stdout || '';
  }
  const ids = new Set(requestIds);
  return salida.split('\n').filter((l) => {
    for (const id of ids) if (l.includes(id)) return true;
    return false;
  }).sort(); // cada línea comienza con la marca de tiempo de Docker (RFC 3339): orden cronológico
}

/** Logs de un servicio sin filtrar por X-Request-Id (gRPC, outbox). */
function logsServicio(servicio, desdeIso, patron) {
  let salida = '';
  try {
    salida = dockerCompose(['logs', '--no-color', '--timestamps', '--since', desdeIso, servicio], { timeout: 60000 });
  } catch (e) {
    salida = e.stdout || '';
  }
  return salida.split('\n').filter((l) => (patron ? patron.test(l) : l.trim()));
}

function estadoServicio(servicio) {
  try {
    return dockerCompose(['ps', '--format', '{{.Status}}', servicio]).trim();
  } catch (e) {
    return 'desconocido';
  }
}

async function esperar(cond, { timeout = 90000, intervalo = 1500, descripcion = 'condición' } = {}) {
  const fin = Date.now() + timeout;
  while (Date.now() < fin) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, intervalo));
  }
  throw new Error(`Tiempo agotado esperando: ${descripcion}`);
}

async function detener(servicio) {
  dockerCompose(['stop', servicio]);
}

async function iniciar(servicio) {
  dockerCompose(['start', servicio]);
  await esperar(() => estadoServicio(servicio).includes('(healthy)'), { descripcion: `${servicio} healthy` });
}

function pausar(servicio) { dockerCompose(['pause', servicio]); }
function reanudar(servicio) { dockerCompose(['unpause', servicio]); }

function version() {
  try {
    const raiz = COMPOSE_DIR;
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: raiz, encoding: 'utf8' }).trim();
    const sucio = execFileSync('git', ['status', '--porcelain', '--', 'FrontEnd', 'Backend', 'Conexion', 'docker-compose.yml', 'Pruebas/e2e'],
      { cwd: raiz, encoding: 'utf8' }).trim();
    return sucio ? `${commit}+cambios-sin-commit` : commit;
  } catch (e) {
    return 'desconocida';
  }
}

module.exports = {
  COMPOSE_DIR, BASE_URL, dockerCompose, credenciales, mongo, logsPorRequestId, logsServicio, estadoServicio,
  esperar, detener, iniciar, pausar, reanudar, version,
};
