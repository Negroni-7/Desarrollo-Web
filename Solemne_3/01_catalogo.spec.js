// Catálogo: inventory vía API Gateway
const { test, expect, ficha } = require('../lib/evidencia');
const ui = require('../lib/ui');
const backend = require('../lib/backend');

test('P01 Catálogo muestra los vinos y precios del servicio inventory @critico', {
  annotation: ficha({
    flujo: 'F01', requisito: 'R01', criterio: 'CA01', escenario: 'exitoso',
    esperado: 'La grilla muestra exactamente los productos activos de vu_inventory.products con el mismo nombre y precio que entrega GET /api/v1/products (200); los productos sin stock aparecen deshabilitados.',
  }),
}, async ({ page, ev }) => {
  const resp = page.waitForResponse((r) => r.url().endsWith('/api/v1/products'));
  await ui.abrirTienda(page);
  const r = await resp;
  const api = await r.json();
  ev.observar('api.status', r.status());
  ev.observar('api.cantidad', api.items.length);
  await expect(page.locator('#catalogoGrid')).toHaveAttribute('data-estado', 'ok');
  const tarjetas = page.locator('#catalogoGrid .wine-card');
  const enPantalla = await tarjetas.evaluateAll((els) => els.map((e) => ({
    id: e.dataset.productoId, nombre: e.querySelector('.card-title').textContent.trim(),
    precio: Number(e.querySelector('[data-precio]').dataset.precio), habilitado: !e.querySelector('[data-action="agregar"]').disabled,
  })));
  ev.observar('ui.tarjetas', enPantalla);
  await page.locator('#catalogo').scrollIntoViewIfNeeded();
  await ev.captura('catalogo');
  const bd = ev.bd('productos_activos', 'vu_inventory', 'db.products.find({activo: true}, {nombre: 1, precio: 1, stock: 1}).sort({_id: 1}).toArray()');
  expect(r.status()).toBe(200);
  expect(enPantalla.length).toBe(bd.length);
  for (const p of bd) {
    const t = enPantalla.find((x) => x.id === p._id);
    expect(t, `producto ${p._id} en pantalla`).toBeTruthy();
    expect(t.nombre).toBe(p.nombre);
    expect(t.precio).toBe(p.precio);
    expect(t.habilitado).toBe(p.stock > 0);
  }
});

test('P02 Filtro por tipo consulta el servicio y muestra sólo ese tipo', {
  annotation: ficha({
    flujo: 'F01', requisito: 'R01', criterio: 'CA02', escenario: 'exitoso',
    esperado: 'Al elegir "Tintos" se llama GET /api/v1/products?tipo=tinto y la grilla muestra sólo los tintos que existen en la base (mismo conteo).',
  }),
}, async ({ page, ev }) => {
  await ui.abrirTienda(page);
  const resp = page.waitForResponse((r) => r.url().includes('/api/v1/products?tipo=tinto'));
  await page.locator('[data-action="filtrar"][data-filter="tinto"]').click();
  const r = await resp;
  await expect(page.locator('#catalogoGrid')).toHaveAttribute('data-estado', 'ok');
  const tipos = await page.locator('#catalogoGrid .wine-card').evaluateAll((els) => els.map((e) => e.dataset.tipo));
  ev.observar('api.status', r.status());
  ev.observar('ui.tipos', tipos);
  await page.locator('#catalogo').scrollIntoViewIfNeeded();
  await ev.captura('filtro_tintos');
  const bd = ev.bd('tintos_activos', 'vu_inventory', 'db.products.countDocuments({activo: true, tipo: "tinto"})');
  expect(tipos.length).toBe(bd);
  expect(new Set(tipos)).toEqual(new Set(['tinto']));
});

test('P03 Inventory indisponible: mensaje comprensible, sin datos inventados, y recuperación @critico', {
  annotation: ficha({
    flujo: 'F01', requisito: 'R01', criterio: 'CA03', escenario: 'fallo y recuperación',
    esperado: 'Con inventory detenido el gateway responde 503 DEPENDENCY_UNAVAILABLE; la interfaz muestra un mensaje de error con código de seguimiento y botón Reintentar, sin tarjetas de productos. Al reiniciar inventory y presionar Reintentar se muestran los 9 productos.',
  }),
}, async ({ page, ev }) => {
  await backend.detener('inventory');
  try {
    ev.observar('inventory.estado', backend.estadoServicio('inventory') || 'detenido');
    await page.goto('/');
    await page.locator('#btnEdadSi').click();
    await expect(page.locator('#catalogoGrid')).toHaveAttribute('data-estado', 'error', { timeout: 20000 });
    const alerta = page.locator('#catalogoEstado .alert-danger');
    await expect(alerta).toBeVisible();
    ev.observar('ui.mensaje', (await alerta.innerText()).trim());
    ev.observar('ui.codigo', await alerta.getAttribute('data-error-code'));
    ev.observar('ui.tarjetas', await page.locator('#catalogoGrid .wine-card').count());
    await page.locator('#catalogo').scrollIntoViewIfNeeded();
    await ev.captura('inventory_caido');
    expect(await alerta.getAttribute('data-error-code')).toBe('DEPENDENCY_UNAVAILABLE');
    expect(await page.locator('#catalogoGrid .wine-card').count()).toBe(0);
  } finally {
    await backend.iniciar('inventory');
  }
  ev.observar('inventory.estado', backend.estadoServicio('inventory'));
  const resp = page.waitForResponse((r) => r.url().endsWith('/api/v1/products'));
  await page.locator('#catalogoEstado [data-action="recargar-catalogo"]').click();
  ev.observar('api.status_reintento', (await resp).status());
  await expect(page.locator('#catalogoGrid')).toHaveAttribute('data-estado', 'ok');
  ev.observar('ui.tarjetas_tras_reintento', await page.locator('#catalogoGrid .wine-card').count());
  await ev.captura('recuperado');
  expect(await page.locator('#catalogoGrid .wine-card').count()).toBe(9);
});

test('P04 Producto sin stock: la interfaz lo bloquea y la cotización del servidor lo marca no disponible', {
  annotation: ficha({
    flujo: 'F01/F02', requisito: 'R01, R02', criterio: 'CA04', escenario: 'límite',
    esperado: 'Si el administrador ajusta el stock de un producto a 0 (PATCH /admin/products/{id}/stock con delta negativo), el catálogo lo muestra "Sin stock" (botón deshabilitado) y si ya estaba en el carrito, POST /orders/quote lo informa en noDisponibles y la interfaz avisa. Al reponer el stock vuelve a estar disponible.',
  }),
}, async ({ page, ev, playwright }) => {
  const admin = await playwright.request.newContext({ baseURL: backend.BASE_URL, ignoreHTTPSErrors: true, extraHTTPHeaders: { 'X-Requested-With': 'XMLHttpRequest' } });
  const c = ui.CRED().ADMIN;
  expect((await admin.post('/api/v1/auth/login', { data: { email: c.email, password: c.password } })).status()).toBe(200);
  const antes = ev.bd('stock_antes', 'vu_inventory', 'db.products.findOne({_id: "riesling-blanco"}, {stock: 1})');
  await ui.abrirTienda(page);
  await ui.agregarProducto(page, 'riesling-blanco');
  const set0 = await admin.patch('/api/v1/admin/products/riesling-blanco/stock', { data: { delta: -antes.stock, motivo: 'AJUSTE_INVENTARIO' } });
  ev.observar('admin.patch_stock_0', { status: set0.status(), requestId: set0.headers()['x-request-id'] });
  ev.correlacionar(set0.headers()['x-request-id']);
  try {
    expect(set0.status()).toBe(200);
    await page.reload();
    await expect(page.locator('#catalogoGrid')).toHaveAttribute('data-estado', 'ok');
    const boton = page.locator('#catalogoGrid [data-producto-id="riesling-blanco"] [data-action="agregar"]');
    await expect(boton).toBeDisabled();
    ev.observar('ui.boton', (await boton.innerText()).trim());
    await page.locator('#catalogoGrid [data-producto-id="riesling-blanco"]').scrollIntoViewIfNeeded();
    await ev.captura('sin_stock');
    await ui.abrirCarrito(page);
    await expect(page.locator('#cartAviso .alert-warning')).toBeVisible();
    ev.observar('ui.aviso_carrito', (await page.locator('#cartSidebar').innerText()).replace(/\s+/g, ' ').slice(0, 300));
    await ev.captura('carrito_no_disponible');
  } finally {
    const rep = await admin.patch('/api/v1/admin/products/riesling-blanco/stock', { data: { delta: antes.stock, motivo: 'INGRESO_BODEGA' } });
    ev.observar('admin.patch_reponer', { status: rep.status(), requestId: rep.headers()['x-request-id'] });
    ev.correlacionar(rep.headers()['x-request-id']);
    await admin.dispose();
  }
  const despues = ev.bd('stock_despues', 'vu_inventory', 'db.products.findOne({_id: "riesling-blanco"}, {stock: 1})');
  expect(despues.stock).toBe(antes.stock);
});

test('P35 Regresión INC-10: un clic inmediato en "Sí, tengo 18 años" cierra el aviso de edad aunque siga animándose @movil', {
  annotation: ficha({
    flujo: 'F01', requisito: 'R01, R15', criterio: 'CA35', escenario: 'regresión de incidencia (interacción temprana)',
    esperado: 'Al presionar "Sí, tengo 18 años" mientras el modal de edad todavía está en su animación de entrada (clase show recién aplicada), el modal termina oculto, la página no queda bloqueada por el fondo del modal y el catálogo es utilizable (botón Agregar visible y habilitado).',
  }),
}, async ({ page, ev }) => {
  await page.goto('/');
  // Se confirma durante la animación de apertura del modal.
  await page.waitForFunction(() => document.querySelector('#ageModal')?.classList.contains('show'));
  const enTransicion = await page.evaluate(() => {
    const el = document.querySelector('#ageModal');
    const t = Number.parseFloat(getComputedStyle(el.querySelector('.modal-dialog')).transitionDuration) || 0;
    document.querySelector('#btnEdadSi').click();
    return { transicionSegundos: t, visibleAlHacerClic: el.classList.contains('show') };
  });
  ev.observar('ui.clic_durante_transicion', enTransicion);
  await expect(page.locator('#ageModal')).toBeHidden({ timeout: 5000 });
  await expect(page.locator('.modal-backdrop')).toHaveCount(0);
  await expect(page.locator('#catalogoGrid')).toHaveAttribute('data-estado', 'ok', { timeout: 20000 });
  const boton = page.locator('#catalogoGrid [data-action="agregar"]:not([disabled])').first();
  await boton.scrollIntoViewIfNeeded();
  await expect(boton).toBeEnabled();
  await boton.click();
  await expect(page.locator('#cartCount')).toHaveText('1');
  ev.observar('ui.carrito_tras_clic', await page.locator('#cartCount').innerText());
  await ev.captura('modal_cerrado_y_catalogo_utilizable');
  expect(enTransicion.visibleAlHacerClic).toBe(true);
});
