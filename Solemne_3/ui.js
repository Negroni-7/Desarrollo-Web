// Pasos de interfaz reutilizables. La API directa sólo prepara datos o prueba controles de seguridad.
const { expect } = require('@playwright/test');
const backend = require('./backend');

const CRED = () => backend.credenciales();

async function abrirTienda(page) {
  await page.goto('/');
  const edad = page.locator('#btnEdadSi');
  await edad.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  if (await edad.isVisible()) {
    await edad.click();
    await expect(page.locator('#ageModal')).toBeHidden();
  }
  await expect(page.locator('#catalogoGrid')).not.toHaveAttribute('data-estado', 'cargando', { timeout: 20000 });
}

async function abrirModalCuenta(page) {
  await page.locator('#btnUser').click();
  await expect(page.locator('#userModal')).toBeVisible();
}

async function cerrarModalCuenta(page) {
  await page.locator('#userModal .btn-close').click();
  await expect(page.locator('#userModal')).toBeHidden();
}

/** Login desde el formulario del frontend. */
async function loginUI(page, email, password, { abrir = true } = {}) {
  if (abrir) await abrirModalCuenta(page);
  await page.locator('#loginEmail').fill(email);
  await page.locator('#loginPassword').fill(password);
  await page.locator('#btnLogin').click();
}

async function loginComo(page, rol) {
  const c = CRED()[rol];
  await loginUI(page, c.email, c.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  await expect(page.locator('#btnUser')).toHaveAttribute('data-sesion', rol);
}

/** Registro de una cuenta nueva desde el frontend (queda con sesión iniciada). */
async function registrarUI(page, { nombre, email, password, nacimiento = '1995-05-20', telefono = '+56 9 5555 1234' }) {
  await abrirModalCuenta(page);
  await page.locator('#tabBtnRegister').click();
  await page.locator('#regNombre').fill(nombre);
  await page.locator('#regTelefono').fill(telefono);
  await page.locator('#regEmail').fill(email);
  await page.locator('#regNacimiento').fill(nacimiento);
  await page.locator('#regPassword').fill(password);
  await page.locator('#regTerminos').check();
  await page.locator('#btnRegistro').click();
}

/** Crea un cliente nuevo vía API (preparación de datos). */
async function crearClienteAPI(request, sufijo) {
  const email = `e2e.${sufijo}.${Date.now()}@correo.cl`;
  const password = 'ClaveE2E2026x';
  const r = await request.post('/api/v1/auth/register', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    data: { nombre: `Cliente ${sufijo}`, email, password, fechaNacimiento: '1990-01-15', aceptaTerminos: true, telefono: '+56 9 4444 0000' },
  });
  expect(r.status(), 'registro de preparación').toBe(201);
  return { email, password, userId: (await r.json()).userId };
}

async function agregarProducto(page, id, veces = 1) {
  for (let i = 0; i < veces; i++) {
    await page.locator(`#catalogoGrid [data-producto-id="${id}"] [data-action="agregar"]`).click();
  }
}

async function abrirCarrito(page) {
  const quote = page.waitForResponse((r) => r.url().includes('/api/v1/orders/quote'));
  await page.locator('#btnCart').click();
  await expect(page.locator('#cartSidebar')).toHaveClass(/open/);
  await quote;
}

async function completarEntrega(page, { comuna = 'Providencia', region = 'Metropolitana', telefono = '+56 9 1111 2222' } = {}) {
  await page.locator('#chNombre').fill('Receptor Prueba');
  await page.locator('#chTelefono').fill(telefono);
  await page.locator('#chCalle').fill('Av. Providencia');
  await page.locator('#chNumero').fill('1500');
  const q = page.waitForResponse((r) => r.url().includes('/api/v1/orders/quote'));
  await page.locator('#chComuna').fill(comuna);
  await page.locator('#chRegion').selectOption(region);
  await q;
  await expect(page.locator('#ckTotal')).toBeVisible();
}

/** Confirma el checkout y devuelve la respuesta de POST /orders. */
async function confirmarPedido(page) {
  const pedido = page.waitForResponse((r) => r.url().endsWith('/api/v1/orders') && r.request().method() === 'POST');
  await page.locator('#btnPagar').click();
  return pedido;
}

async function decidirEnProveedor(page, aprobar) {
  await page.waitForURL(/:8090\/pay\//, { timeout: 20000 });
  await page.locator(aprobar ? 'button.ok' : 'button.no').click();
  await page.waitForURL(/:8443\//, { timeout: 20000 });
  await expect(page.locator('#pagoResultado')).toHaveAttribute('data-estado-pago', /.+/, { timeout: 20000 });
}

async function abrirMisPedidos(page) {
  await abrirModalCuenta(page);
  const gql = page.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
  await page.locator('#tabsSesion [data-tab="pedidos"]').click();
  await gql;
  await expect(page.locator('#contenidoSesion [data-lista="pedidos"], #contenidoSesion .alert-danger').first()).toBeVisible();
}

/** fetch desde el navegador (misma cookie de sesión y mismo origen que el frontend). */
async function fetchNavegador(page, metodo, ruta, cuerpo, headers = {}) {
  return page.evaluate(async ({ metodo, ruta, cuerpo, headers }) => {
    const h = { Accept: 'application/json', ...headers };
    if (metodo !== 'GET') h['X-Requested-With'] = 'XMLHttpRequest';
    if (cuerpo !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(ruta, { method: metodo, headers: h, credentials: 'same-origin', body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined });
    let data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    return { status: r.status, requestId: r.headers.get('X-Request-Id'), data };
  }, { metodo, ruta, cuerpo, headers });
}

function manana(dias = 1) {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  if (d.getDay() === 0) d.setDate(d.getDate() + 1); // domingo cerrado
  return d.toISOString().slice(0, 10);
}

module.exports = {
  CRED, abrirTienda, abrirModalCuenta, cerrarModalCuenta, loginUI, loginComo, registrarUI, crearClienteAPI,
  agregarProducto, abrirCarrito, completarEntrega, confirmarPedido, decidirEnProveedor, abrirMisPedidos, fetchNavegador, manana,
};
