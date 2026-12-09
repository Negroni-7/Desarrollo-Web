// Fixture de evidencias: por prueba guarda evidencia.json, red.json, logs_backend.txt, bd_*.json y capturas.
const base = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const backend = require('./backend');

const RUN_ID = process.env.RUN_ID || 'RUN-LOCAL';
const EVID_DIR = process.env.EVID_DIR || path.resolve(__dirname, '../../resultados');
const SENSIBLES = /^(password|accessToken|token|signing_key|api_key_secret|webhook_secret)$/i;

function depurar(valor) {
  if (Array.isArray(valor)) return valor.map(depurar);
  if (valor && typeof valor === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(valor)) out[k] = SENSIBLES.test(k) ? '***' : depurar(v);
    return out;
  }
  return valor;
}

function parsear(texto) {
  if (!texto) return null;
  try { return depurar(JSON.parse(texto)); } catch (e) { return texto.length > 300 ? texto.slice(0, 300) + '…' : texto; }
}

function isoLocal(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const s = off >= 0 ? '+' : '-';
  const pad = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${s}${pad(off / 60)}:${pad(off % 60)}`;
}

class Evidencia {
  constructor(testInfo, page, browserVersion) {
    this.info = testInfo;
    this.page = page;
    const m = testInfo.title.match(/^(P\d+[a-z]?)\b/);
    this.prueba = m ? m[1] : 'P??';
    this.proyecto = testInfo.project.name;
    this.dir = path.join(EVID_DIR, RUN_ID, `${this.prueba}_${this.proyecto}`);
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    this.inicio = new Date();
    this.red = [];
    this.requestIds = new Set();
    this.extraIds = new Set();
    this.observado = [];
    this.evidencias = [];
    this.n = 0;
    this.browserVersion = browserVersion;
  }

  idEvidencia() {
    this.n += 1;
    return `${RUN_ID}-${this.prueba}-${this.proyecto === 'escritorio' ? 'D' : 'M'}-E${String(this.n).padStart(2, '0')}`;
  }

  async registrarRespuesta(resp) {
    const req = resp.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) return;
    const rid = resp.headers()['x-request-id'] || '';
    if (rid) this.requestIds.add(rid);
    let cuerpo = null;
    try { cuerpo = parsear(await resp.text()); } catch (e) { cuerpo = '(sin cuerpo)'; }
    this.red.push({
      t: isoLocal(), metodo: req.method(), ruta: url.pathname + url.search, estado: resp.status(), requestId: rid,
      idempotencyKey: req.headers()['idempotency-key'] || undefined, enviado: parsear(req.postData()), respuesta: cuerpo,
    });
  }

  registrarFallo(req) {
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) return;
    this.red.push({ t: isoLocal(), metodo: req.method(), ruta: url.pathname + url.search, estado: 'SIN_RESPUESTA', error: req.failure()?.errorText });
  }

  /** Captura de pantalla numerada. */
  async captura(nombre, opciones = {}) {
    const id = this.idEvidencia();
    const archivo = `${id.split('-').pop()}_${nombre}.png`;
    await this.page.waitForTimeout(350); // deja terminar las transiciones de Bootstrap
    await this.page.screenshot({ path: path.join(this.dir, archivo), animations: 'disabled', ...opciones });
    this.evidencias.push({ id, tipo: 'captura', archivo, descripcion: nombre });
    return id;
  }

  /** Resultado observado (se registra antes de interpretarlo). */
  observar(clave, valor) {
    this.observado.push({ t: isoLocal(), clave, valor: depurar(valor) });
    return valor;
  }

  /** Comprobación de persistencia en MongoDB, guardada como evidencia propia. */
  bd(nombre, db, expresion) {
    const valor = backend.mongo(db, expresion);
    const id = this.idEvidencia();
    const archivo = `${id.split('-').pop()}_bd_${nombre}.json`;
    fs.writeFileSync(path.join(this.dir, archivo), JSON.stringify({ db, consulta: expresion, resultado: depurar(valor), t: isoLocal() }, null, 2));
    this.evidencias.push({ id, tipo: 'persistencia', archivo, descripcion: `${db}: ${nombre}` });
    this.observar(`bd.${nombre}`, valor);
    return valor;
  }

  /** Cualquier otro registro (respuesta de API directa, logs de un servicio, etc.). */
  archivo(nombre, contenido, tipo = 'registro') {
    const id = this.idEvidencia();
    const archivo = `${id.split('-').pop()}_${nombre}`;
    fs.writeFileSync(path.join(this.dir, archivo), typeof contenido === 'string' ? contenido : JSON.stringify(depurar(contenido), null, 2));
    this.evidencias.push({ id, tipo, archivo, descripcion: nombre });
    return id;
  }

  correlacionar(id) { if (id) this.extraIds.add(id); }

  finalizar() {
    const fin = new Date();
    const ids = [...this.requestIds, ...this.extraIds];
    // margen de 5 s para relojes y buffers de logs
    const desde = new Date(this.inicio.getTime() - 5000).toISOString();
    const logs = backend.logsPorRequestId(desde, ids);
    fs.writeFileSync(path.join(this.dir, 'red.json'), JSON.stringify(this.red, null, 2));
    fs.writeFileSync(path.join(this.dir, 'logs_backend.txt'), logs.join('\n') + '\n');
    const anot = Object.fromEntries(this.info.annotations.map((a) => [a.type, a.description]));
    const vp = this.page.viewportSize();
    const resumen = {
      ejecucion: RUN_ID,
      prueba: this.prueba,
      titulo: this.info.title,
      flujo: anot.flujo, requisito: anot.requisito, criterio: anot.criterio, escenario: anot.escenario,
      version: backend.version(),
      inicio: isoLocal(this.inicio), fin: isoLocal(fin),
      ejecutor: process.env.EJECUTOR || 'suite automatizada (Playwright)',
      entorno: process.env.ENTORNO || 'Docker Compose local (Linux), https://localhost:8443',
      navegador: `Chromium ${this.browserVersion}`,
      proyecto: this.proyecto,
      viewport: vp ? `${vp.width}x${vp.height}` : 'n/d',
      emulacion: this.proyecto === 'movil' ? 'Emulación de dispositivo móvil (Playwright: Pixel 7, táctil, DPR 2.625); no es un dispositivo físico' : 'No',
      esperado: anot.esperado,
      observado: this.observado,
      estado: this.info.status === 'passed' ? 'APROBADA' : this.info.status === 'skipped' ? 'NO_EJECUTADA' : this.info.status === 'timedOut' ? 'FALLIDA (tiempo agotado)' : 'FALLIDA',
      error: this.info.error ? String(this.info.error.message || this.info.error).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 1500) : undefined,
      requestIds: ids,
      evidencias: [
        ...this.evidencias,
        { id: `${RUN_ID}-${this.prueba}-${this.proyecto === 'escritorio' ? 'D' : 'M'}-RED`, tipo: 'solicitudes', archivo: 'red.json', descripcion: `${this.red.length} solicitudes /api/ con X-Request-Id` },
        { id: `${RUN_ID}-${this.prueba}-${this.proyecto === 'escritorio' ? 'D' : 'M'}-LOG`, tipo: 'logs', archivo: 'logs_backend.txt', descripcion: `${logs.length} líneas de logs correlacionadas por X-Request-Id` },
      ],
    };
    fs.writeFileSync(path.join(this.dir, 'evidencia.json'), JSON.stringify(resumen, null, 2));
  }
}

const test = base.test.extend({
  ev: async ({ page, browser }, use, testInfo) => {
    const ev = new Evidencia(testInfo, page, browser.version());
    page.on('response', (r) => { ev.pendientes = (ev.pendientes || []); ev.pendientes.push(ev.registrarRespuesta(r)); });
    page.on('requestfailed', (r) => ev.registrarFallo(r));
    await use(ev);
    await Promise.allSettled(ev.pendientes || []);
    ev.finalizar();
  },
});

/** Anotaciones estándar de la ficha de prueba. */
function ficha({ flujo, requisito, criterio, escenario, esperado }) {
  return [
    { type: 'flujo', description: flujo }, { type: 'requisito', description: requisito },
    { type: 'criterio', description: criterio }, { type: 'escenario', description: escenario },
    { type: 'esperado', description: esperado },
  ];
}

module.exports = { test, expect: base.expect, ficha, RUN_ID, isoLocal };
