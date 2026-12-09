// Acceso protegido: sesión, rol y dueño del recurso
const { test, expect, ficha } = require('../lib/evidencia');
const ui = require('../lib/ui');
const backend = require('../lib/backend');

const ENTREGA = { nombreReceptor: 'Receptor API', calle: 'Av. Providencia', numero: '1500', comuna: 'Providencia', region: 'Metropolitana', telefono: '+56911112222' };

/** Cliente con un pedido pendiente creado por API (preparación de datos). */
async function clienteConPedido(playwright, request, sufijo) {
  const cli = await ui.crearClienteAPI(request, sufijo);
  const ctx = await playwright.request.newContext({ baseURL: backend.BASE_URL, ignoreHTTPSErrors: true, extraHTTPHeaders: { 'X-Requested-With': 'XMLHttpRequest' } });
  expect((await ctx.post('/api/v1/auth/login', { data: { email: cli.email, password: cli.password } })).status()).toBe(200);
  const r = await ctx.post('/api/v1/orders', { data: { items: [{ productoId: 'pinot-rosado', cantidad: 1 }], entrega: ENTREGA },
    headers: { 'Idempotency-Key': require('crypto').randomUUID() } });
  expect(r.status()).toBe(201);
  const pedido = await r.json();
  const pago = await ctx.post('/api/v1/payments', { data: { pedidoId: pedido.id } });
  expect(pago.status()).toBe(201);
  return { cli, ctx, pedido, pago: await pago.json() };
}

test('P17 Sin sesión: la interfaz pide iniciar sesión y la API protegida responde 401 @critico', {
  annotation: ficha({
    flujo: 'F04/F06', requisito: 'R07', criterio: 'CA17', escenario: 'rechazo (sin sesión)',
    esperado: 'Sin sesión, "Ir a Checkout" abre el inicio de sesión (no se envía POST /orders) y "Confirmar reserva" también. GET /clients/me, POST /orders y POST /graphql responden 401 UNAUTHENTICATED sin datos. En BD no se crea ningún pedido nuevo.',
  }),
}, async ({ page, ev }) => {
  const antes = ev.bd('pedidos_totales_antes', 'vu_orders', 'db.orders.countDocuments({})');
  await ui.abrirTienda(page);
  let pedidos = 0;
  page.on('request', (rq) => { if (rq.url().endsWith('/api/v1/orders') && rq.method() === 'POST') pedidos += 1; });
  await ui.agregarProducto(page, 'kuyen-tinto', 1);
  await ui.abrirCarrito(page);
  await page.locator('#btnCheckout').click();
  await expect(page.locator('#userModal')).toBeVisible();
  await expect(page.locator('#loginAviso .alert-info')).toBeVisible();
  ev.observar('ui.aviso_login', (await page.locator('#loginAviso').innerText()).trim());
  const pedidosInterfaz = pedidos;
  ev.observar('ui.solicitudes_pedido', pedidosInterfaz);
  await ev.captura('checkout_pide_login');
  const me = await ui.fetchNavegador(page, 'GET', '/api/v1/clients/me');
  const orden = await ui.fetchNavegador(page, 'POST', '/api/v1/orders', { items: [{ productoId: 'kuyen-tinto', cantidad: 1 }], entrega: ENTREGA },
    { 'Idempotency-Key': require('crypto').randomUUID() });
  const gql = await ui.fetchNavegador(page, 'POST', '/api/v1/graphql', { query: '{ misPedidos { total } }' });
  for (const [k, v] of [['me', me], ['orders', orden], ['graphql', gql]]) { ev.observar(`api.${k}`, v); ev.correlacionar(v.requestId); }
  const despues = ev.bd('pedidos_totales_despues', 'vu_orders', 'db.orders.countDocuments({})');
  expect(pedidosInterfaz).toBe(0);
  expect([me.status, orden.status, gql.status]).toEqual([401, 401, 401]);
  expect(me.data.error.code).toBe('UNAUTHENTICATED');
  expect(despues).toBe(antes);
});

test('P18 Sesión revocada/expirada: la interfaz lo detecta, pide volver a ingresar y no modifica datos @critico', {
  annotation: ficha({
    flujo: 'F06', requisito: 'R07', criterio: 'CA18', escenario: 'rechazo (sesión expirada) y recuperación',
    esperado: 'Con la sesión revocada en el servidor (logout desde otro dispositivo con la misma cookie), abrir "Mis pedidos" recibe 401; la interfaz vuelve al estado sin sesión y avisa "Tu sesión expiró"; intentar anular un pedido con la cookie revocada responde 401 y el pedido sigue PENDIENTE_PAGO. Al iniciar sesión otra vez, Mis pedidos vuelve a cargar (200).',
  }),
}, async ({ page, ev, playwright, request }) => {
  const { cli, ctx, pedido } = await clienteConPedido(playwright, request, 'expira');
  await ctx.dispose();
  await ui.abrirTienda(page);
  await ui.loginUI(page, cli.email, cli.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  await expect(page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`)).toBeVisible(); // carga inicial terminada
  // Revocación desde "otro dispositivo": se usa la misma cookie de sesión en un cliente HTTP aparte.
  const cookie = (await page.context().cookies()).find((c) => c.name === 'vu_session');
  const otro = await playwright.request.newContext({ baseURL: backend.BASE_URL, ignoreHTTPSErrors: true,
    extraHTTPHeaders: { 'X-Requested-With': 'XMLHttpRequest', Cookie: `vu_session=${cookie.value}` } });
  const lo = await otro.post('/api/v1/auth/logout');
  ev.observar('otro_dispositivo.logout', { status: lo.status(), requestId: lo.headers()['x-request-id'] });
  ev.correlacionar(lo.headers()['x-request-id']);
  await otro.dispose();
  const bdSesion = ev.bd('sesion_revocada', 'vu_auth', `db.sessions.find({userId: "${cli.userId}"}, {revocada: 1}).toArray()`);
  const gql = page.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
  await page.locator('#tabsSesion [data-tab="pedidos"]').click();
  const rg = await gql;
  ev.observar('api.graphql_con_sesion_revocada', rg.status());
  await expect(page.locator('#loginAviso [data-sesion-expirada]')).toBeVisible();
  await expect(page.locator('#btnUser')).toHaveAttribute('data-sesion', 'anonimo');
  ev.observar('ui.aviso', (await page.locator('#loginAviso').innerText()).trim());
  await ev.captura('sesion_expirada');
  const anular = await ui.fetchNavegador(page, 'POST', `/api/v1/orders/${pedido.id}/cancel`);
  ev.observar('api.anular_con_sesion_revocada', anular);
  ev.correlacionar(anular.requestId);
  const bdPedido = ev.bd('pedido_sin_cambios', 'vu_orders', `db.orders.findOne({_id: "${pedido.id}"}, {estado: 1})`);
  await ui.loginUI(page, cli.email, cli.password, { abrir: false });
  await expect(page.locator('#panelSesion')).toBeVisible();
  const g2 = page.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
  await page.locator('#tabsSesion [data-tab="pedidos"]').click();
  const rg2 = await g2;
  await expect(page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`)).toBeVisible();
  ev.observar('api.graphql_tras_relogin', rg2.status());
  await ev.captura('recuperado_tras_login');
  expect(lo.status()).toBe(200);
  expect(bdSesion.some((s) => s.revocada === true)).toBe(true);
  expect(rg.status()).toBe(401);
  expect(anular.status).toBe(401);
  expect(bdPedido.estado).toBe('PENDIENTE_PAGO');
  expect(rg2.status()).toBe(200);
});

test('P19 Rol sin permiso: un cliente no accede a administración ni al panel de ventas', {
  annotation: ficha({
    flujo: 'F09', requisito: 'R08', criterio: 'CA19', escenario: 'rechazo (rol)',
    esperado: 'Con sesión de CLIENTE la interfaz no muestra pestañas de administración; GET /admin/orders y PATCH /admin/products/{id}/stock responden 403 FORBIDDEN; la consulta GraphQL panelVentas devuelve error FORBIDDEN sin datos; el stock no cambia. El SOMMELIER sólo ve "Reservas" y recibe 403 en /admin/orders.',
  }),
}, async ({ page, ev, browser }) => {
  const stockAntes = ev.bd('stock_antes', 'vu_inventory', 'db.products.findOne({_id: "kuyen-tinto"}, {stock: 1})');
  await ui.abrirTienda(page);
  await ui.loginComo(page, 'CLIENTE');
  const tabs = await page.locator('#tabsSesion .nav-link').allInnerTexts();
  ev.observar('ui.pestanas_cliente', tabs);
  await ev.captura('pestanas_cliente');
  const ordenes = await ui.fetchNavegador(page, 'GET', '/api/v1/admin/orders');
  const stock = await ui.fetchNavegador(page, 'PATCH', '/api/v1/admin/products/kuyen-tinto/stock', { delta: 100, motivo: 'INGRESO_BODEGA' });
  const panel = await ui.fetchNavegador(page, 'POST', '/api/v1/graphql', { query: '{ panelVentas(desde: "2026-01-01", hasta: "2026-12-31") { totalVentas } }' });
  for (const [k, v] of [['admin_orders', ordenes], ['admin_stock', stock], ['graphql_panel', panel]]) { ev.observar(`api.${k}`, v); ev.correlacionar(v.requestId); }
  const stockDespues = ev.bd('stock_despues', 'vu_inventory', 'db.products.findOne({_id: "kuyen-tinto"}, {stock: 1})');
  const ctx2 = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: backend.BASE_URL, viewport: page.viewportSize() });
  const p2 = await ctx2.newPage();
  await ui.abrirTienda(p2);
  await ui.loginComo(p2, 'SOMMELIER');
  const tabsSom = await p2.locator('#tabsSesion .nav-link').allInnerTexts();
  const somOrders = await ui.fetchNavegador(p2, 'GET', '/api/v1/admin/orders');
  ev.observar('ui.pestanas_sommelier', tabsSom);
  ev.observar('api.sommelier_admin_orders', somOrders);
  ev.correlacionar(somOrders.requestId);
  await ctx2.close();
  expect(tabs).toEqual(['Mis pedidos', 'Mis reservas', 'Mi perfil']);
  expect(ordenes.status).toBe(403);
  expect(stock.status).toBe(403);
  expect(panel.data.data).toBeNull();
  expect(panel.data.errors[0].extensions.code).toBe('FORBIDDEN');
  expect(stockDespues.stock).toBe(stockAntes.stock);
  expect(tabsSom).toEqual(['Reservas']);
  expect(somOrders.status).toBe(403);
});

test('P20 Recurso ajeno: otro cliente no puede ver, anular ni pagar un pedido que no es suyo @critico', {
  annotation: ficha({
    flujo: 'F06', requisito: 'R07, R08', criterio: 'CA20', escenario: 'rechazo (recurso ajeno)',
    esperado: 'El cliente B, con su propia sesión en el frontend, no ve el pedido de A en "Mis pedidos"; resumenPedido(id de A) devuelve null; POST /orders/{idA}/cancel, POST /payments {pedidoId: idA} y POST /payments/{pagoA}/verify responden 404 (sin revelar datos). El pedido y el pago de A no cambian en BD.',
  }),
}, async ({ page, ev, playwright, request }) => {
  const A = await clienteConPedido(playwright, request, 'duenoA');
  await A.ctx.dispose();
  const B = await ui.crearClienteAPI(request, 'ajenoB');
  const antes = ev.bd('pedido_A_antes', 'vu_orders', `db.orders.findOne({_id: "${A.pedido.id}"}, {estado: 1, clienteId: 1})`);
  await ui.abrirTienda(page);
  await ui.loginUI(page, B.email, B.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  const gql = page.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
  await page.locator('#tabsSesion [data-tab="pedidos"]').click();
  await gql;
  await expect(page.locator('#contenidoSesion [data-lista="pedidos"]')).toBeVisible();
  const visibles = await page.locator('#contenidoSesion [data-pedido-id]').count();
  ev.observar('ui.pedidos_visibles_para_B', visibles);
  await ev.captura('mis_pedidos_de_B');
  const resumen = await ui.fetchNavegador(page, 'POST', '/api/v1/graphql', { query: `{ resumenPedido(id: "${A.pedido.id}") { id total entrega { calle } } }` });
  const cancel = await ui.fetchNavegador(page, 'POST', `/api/v1/orders/${A.pedido.id}/cancel`);
  const pagar = await ui.fetchNavegador(page, 'POST', '/api/v1/payments', { pedidoId: A.pedido.id });
  const verif = await ui.fetchNavegador(page, 'POST', `/api/v1/payments/${A.pago.pagoId}/verify`);
  for (const [k, v] of [['graphql_resumen_ajeno', resumen], ['cancel_ajeno', cancel], ['pagar_ajeno', pagar], ['verify_ajeno', verif]]) { ev.observar(`api.${k}`, v); ev.correlacionar(v.requestId); }
  const despues = ev.bd('pedido_A_despues', 'vu_orders', `db.orders.findOne({_id: "${A.pedido.id}"}, {estado: 1, clienteId: 1})`);
  const pagosA = ev.bd('pagos_A', 'vu_payments', `db.payments.find({pedidoId: "${A.pedido.id}"}, {estado: 1, clienteId: 1}).toArray()`);
  expect(visibles).toBe(0);
  expect(resumen.status).toBe(200);
  expect(resumen.data.data.resumenPedido).toBeNull();
  expect([cancel.status, pagar.status, verif.status]).toEqual([404, 404, 404]);
  expect(despues.estado).toBe(antes.estado);
  expect(pagosA.length).toBe(1);
  expect(pagosA[0].estado).toBe('INICIADO');
});
