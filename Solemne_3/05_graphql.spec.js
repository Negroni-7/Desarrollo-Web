// GraphQL: misPedidos (orders + payments + inventory) y panelVentas (analytics + inventory)
const { test, expect, ficha } = require('../lib/evidencia');
const ui = require('../lib/ui');
const backend = require('../lib/backend');

const ENTREGA = { nombreReceptor: 'Receptor API', calle: 'Av. Providencia', numero: '1500', comuna: 'Providencia', region: 'Metropolitana', telefono: '+56911112222' };

/** Cliente nuevo con un pedido PAGADO desde el frontend. */
async function clienteConPedidoPagado(page, request) {
  const cli = await ui.crearClienteAPI(request, 'gql');
  await ui.abrirTienda(page);
  await ui.loginUI(page, cli.email, cli.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  await ui.cerrarModalCuenta(page);
  await ui.agregarProducto(page, 'almaviva-especial', 1);
  await ui.abrirCarrito(page);
  await page.locator('#btnCheckout').click();
  await ui.completarEntrega(page);
  const r = await ui.confirmarPedido(page);
  const pedido = await r.json();
  await ui.decidirEnProveedor(page, true);
  await page.locator('#pagoModal .modal-footer [data-bs-dismiss="modal"]').click();
  await expect(page.locator('#pagoModal')).toBeHidden();
  return { cli, pedido };
}

test('P21 Mis pedidos agrega orders y payments en una sola consulta y coincide con la base @critico', {
  annotation: ficha({
    flujo: 'F06', requisito: 'R09', criterio: 'CA21', escenario: 'exitoso (agregación)',
    esperado: 'Una única solicitud POST /api/v1/graphql (misPedidos) devuelve el pedido con estado (orders) y pago/boleta (payments); los logs muestran, con el mismo X-Request-Id, al gateway, al GraphQL Gateway y las llamadas internas a orders y payments. La tarjeta muestra el mismo número, estado, total y folio que vu_orders y vu_payments.',
  }),
}, async ({ page, ev, request }) => {
  const { pedido } = await clienteConPedidoPagado(page, request);
  await ui.abrirModalCuenta(page);
  const gqlP = page.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
  await page.locator('#tabsSesion [data-tab="pedidos"]').click();
  const gql = await gqlP;
  const cuerpo = await gql.json();
  const tarjeta = page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`);
  await expect(tarjeta).toHaveAttribute('data-estado', 'PAGADO');
  const enPantalla = {
    numero: Number(await tarjeta.getAttribute('data-numero')), estado: await tarjeta.getAttribute('data-estado'),
    total: Number(await tarjeta.locator('[data-total-pedido]').getAttribute('data-total-pedido')),
    pago: await tarjeta.locator('[data-pago-estado]').getAttribute('data-pago-estado'),
    folio: Number(await tarjeta.locator('[data-folio]').getAttribute('data-folio')),
  };
  ev.observar('api.graphql', { status: gql.status(), requestId: gql.headers()['x-request-id'], errores: cuerpo.errors || [] });
  ev.observar('ui.tarjeta', enPantalla);
  await ev.captura('mis_pedidos_agregados');
  const o = ev.bd('pedido', 'vu_orders', `db.orders.findOne({_id: "${pedido.id}"}, {numero: 1, estado: 1, total: 1})`);
  const p = ev.bd('pago', 'vu_payments', `db.payments.findOne({pedidoId: "${pedido.id}", estado: "APROBADO"}, {estado: 1, boleta: 1})`);
  const rid = gql.headers()['x-request-id'];
  const lineas = backend.logsPorRequestId(new Date(Date.now() - 60000).toISOString(), [rid]);
  const servicios = [...new Set(lineas.map((l) => { try { return JSON.parse(l.slice(l.indexOf('{'))).service; } catch (e) { return null; } }).filter(Boolean))];
  ev.observar('logs.servicios_con_mismo_request_id', servicios);
  expect(gql.status()).toBe(200);
  expect(cuerpo.errors).toBeUndefined();
  expect(enPantalla).toEqual({ numero: o.numero, estado: o.estado, total: o.total, pago: p.estado, folio: p.boleta.folio });
  expect(servicios).toEqual(expect.arrayContaining(['gateway', 'graphql', 'orders', 'payments']));
});

test('P22 Fallo parcial: con payments caído, Mis pedidos avisa que la información está incompleta y luego se recupera', {
  annotation: ficha({
    flujo: 'F06', requisito: 'R09, R12', criterio: 'CA22', escenario: 'fallo de una dependencia y recuperación',
    esperado: 'Con payments detenido, misPedidos responde 200 con data parcial (pago: null) y errors[].extensions.code = DEPENDENCY_UNAVAILABLE (service payments); la interfaz muestra los pedidos con un aviso "Información incompleta" y el pago como "no disponible" (no como "no iniciado"). Con payments de nuevo arriba, Reintentar muestra el pago APROBADO sin aviso.',
  }),
}, async ({ page, ev, request }) => {
  const { pedido } = await clienteConPedidoPagado(page, request);
  await backend.detener('payments');
  try {
    await ui.abrirModalCuenta(page);
    const g = page.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
    await page.locator('#tabsSesion [data-tab="pedidos"]').click();
    const rg = await g;
    const cuerpo = await rg.json();
    ev.observar('api.graphql_parcial', { status: rg.status(), errores: cuerpo.errors, pago: cuerpo.data?.misPedidos?.items?.[0]?.pago });
    await expect(page.locator('#contenidoSesion [data-aviso-parcial]')).toBeVisible();
    const pagoUI = await page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"] [data-pago-estado]`).getAttribute('data-pago-estado');
    ev.observar('ui.pago_estado', pagoUI);
    ev.observar('ui.aviso', (await page.locator('#contenidoSesion [data-aviso-parcial]').innerText()).replace(/\s+/g, ' '));
    await ev.captura('aviso_informacion_incompleta');
    expect(rg.status()).toBe(200);
    expect(cuerpo.errors.some((e) => e.extensions.code === 'DEPENDENCY_UNAVAILABLE' && e.extensions.service === 'payments')).toBe(true);
    expect(pagoUI).toBe('DESCONOCIDO');
  } finally {
    await backend.iniciar('payments');
  }
  const g2 = page.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
  await page.locator('#contenidoSesion [data-aviso-parcial] [data-action="recargar-pedidos"]').click();
  const r2 = await g2;
  await expect(page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"] [data-pago-estado]`)).toHaveAttribute('data-pago-estado', 'APROBADO');
  ev.observar('api.graphql_recuperado', { status: r2.status(), errores: (await r2.json()).errors || [] });
  ev.observar('ui.aviso_tras_recuperacion', await page.locator('#contenidoSesion [data-aviso-parcial]').count());
  await ev.captura('recuperado');
  expect(await page.locator('#contenidoSesion [data-aviso-parcial]').count()).toBe(0);
});

test('P23 GraphQL rechaza una consulta que excede el límite de costo y no permite introspección', {
  annotation: ficha({
    flujo: 'F06', requisito: 'R09, R08', criterio: 'CA23', escenario: 'límite',
    esperado: 'Con sesión de cliente, una consulta con tres listas misPedidos(tamano: 10) anidadas con alias supera GRAPHQL_MAX_COST=2500 y se rechaza con mensaje "Consulta demasiado costosa" sin ejecutar resolvers (sin llamadas a orders con ese X-Request-Id); __schema se rechaza (introspección deshabilitada). La consulta normal del frontend sí se acepta.',
  }),
}, async ({ page, ev }) => {
  await ui.abrirTienda(page);
  await ui.loginComo(page, 'CLIENTE');
  const costosa = '{ misPedidos(tamano: 10) { items { items { nombre producto { nombre } } historial { estado } } } a: misPedidos(tamano: 10) { items { items { nombre producto { nombre } } } } b: misPedidos(tamano: 10) { items { items { nombre producto { nombre } } } } }';
  const r1 = await ui.fetchNavegador(page, 'POST', '/api/v1/graphql', { query: costosa });
  const r2 = await ui.fetchNavegador(page, 'POST', '/api/v1/graphql', { query: '{ __schema { types { name } } }' });
  const r3 = await ui.fetchNavegador(page, 'POST', '/api/v1/graphql', { query: '{ misPedidos(tamano: 5) { total items { id items { producto { id } } pago { boleta { folio } } } } }' });
  for (const [k, v] of [['costosa', r1], ['introspeccion', r2], ['normal', r3]]) { ev.observar(`api.${k}`, v); ev.correlacionar(v.requestId); }
  const lineas = backend.logsPorRequestId(new Date(Date.now() - 60000).toISOString(), [r1.requestId]);
  const llegoAOrders = lineas.some((l) => l.includes('"service": "orders"'));
  ev.observar('logs.costosa_llego_a_orders', llegoAOrders);
  expect(r1.data.data == null).toBe(true);
  expect(r1.data.errors[0].message).toMatch(/demasiado costosa/);
  expect(llegoAOrders).toBe(false);
  expect(r2.data.errors[0].message).toMatch(/introspection/i);
  expect(r3.status).toBe(200);
  expect(r3.data.errors).toBeUndefined();
});

test('P24 GraphQL conserva los permisos por campo: un cliente no puede leer clienteId', {
  annotation: ficha({
    flujo: 'F06', requisito: 'R08, R09', criterio: 'CA24', escenario: 'rechazo (campo restringido)',
    esperado: 'misPedidos { items { clienteId } } con rol CLIENTE devuelve errors[].extensions.code = FORBIDDEN_FIELD y el campo no se entrega; el resto de campos solicitados sí se entrega.',
  }),
}, async ({ page, ev, request }) => {
  await clienteConPedidoPagado(page, request);
  const r = await ui.fetchNavegador(page, 'POST', '/api/v1/graphql', { query: '{ misPedidos { items { numero clienteId } } }' });
  ev.observar('api.campo_restringido', r);
  ev.correlacionar(r.requestId);
  expect(r.data.errors.some((e) => e.extensions.code === 'FORBIDDEN_FIELD')).toBe(true);
  expect(JSON.stringify(r.data.data || {})).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
});

test('P25 Panel de ventas del administrador: analítica (por eventos) + stock bajo de inventory', {
  annotation: ficha({
    flujo: 'F09', requisito: 'R10', criterio: 'CA25', escenario: 'exitoso (agregación y frescura)',
    esperado: 'Tras un pedido pagado nuevo, el panel del ADMIN (panelVentas) refleja el total de eventos order.paid de vu_analytics para los últimos 30 días (igual al conteo de pedidos pagados en vu_orders) y, en a lo más 60 s (consistencia eventual vía outbox), la venta nueva queda incluida; "Stock bajo" coincide con los productos de vu_inventory con stock ≤ 5.',
  }),
}, async ({ page, ev, request, browser }) => {
  const { pedido } = await clienteConPedidoPagado(page, request);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: backend.BASE_URL, viewport: page.viewportSize() });
  const pa = await ctx.newPage();
  pa.on('response', (r) => ev.registrarRespuesta(r));
  await ui.abrirTienda(pa);
  await ui.loginComo(pa, 'ADMIN');
  await expect(pa.locator('#contenidoSesion [data-panel="ventas"]')).toBeVisible();
  let incluida = false;
  const inicio = Date.now();
  while (Date.now() - inicio < 60000) {
    const n = backend.mongo('vu_analytics', `db.events.countDocuments({tipo: "order.paid", "datos.orderId": "${pedido.id}"})`);
    if (n > 0) { incluida = true; break; }
    await pa.waitForTimeout(3000);
  }
  ev.observar('analytics.evento_incluido_en_ms', incluida ? Date.now() - inicio : null);
  const g = pa.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
  await pa.locator('#tabsSesion [data-tab="panel"]').click();
  const rg = await g;
  const panel = (await rg.json()).data.panelVentas;
  ev.observar('api.panel', panel);
  await ev.captura('panel_admin_cliente'); // pantalla del cliente (contexto)
  await pa.screenshot({ path: require('path').join(ev.dir, 'E98_panel_ventas_admin.png'), animations: 'disabled' });
  ev.evidencias.push({ id: `${ev.prueba}-panel`, tipo: 'captura', archivo: 'E98_panel_ventas_admin.png', descripcion: 'Panel de ventas (ADMIN)' });
  ev.bd('evento_order_paid', 'vu_analytics', `db.events.findOne({tipo: "order.paid", "datos.orderId": "${pedido.id}"}, {tipo: 1, dia: 1, "datos.total": 1, fuente: 1, recibidoEn: 1, ocurridoEn: 1})`);
  const analitica = ev.bd('ventas_analytics_30d', 'vu_analytics', `db.events.aggregate([{$match: {tipo: "order.paid", dia: {$gte: "${new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)}"}}}, {$group: {_id: null, n: {$sum: 1}, total: {$sum: "$datos.total"}}}]).toArray()`);
  const bajo = ev.bd('stock_bajo', 'vu_inventory', 'db.products.find({activo: true, stock: {$lte: 5}}, {nombre: 1, stock: 1}).sort({stock: 1}).toArray()');
  const pagados = ev.bd('pedidos_pagados_30d', 'vu_orders', `db.orders.aggregate([{$match: {estado: {$in: ["PAGADO","EN_PREPARACION","DESPACHADO","ENTREGADO"]}, creadoEn: {$gte: new Date(Date.now() - 31*864e5)}}}, {$group: {_id: null, n: {$sum: 1}, total: {$sum: "$total"}}}]).toArray()`);
  await ctx.close();
  expect(incluida).toBe(true);
  expect(panel.pedidosPagados).toBe(analitica[0].n);
  expect(panel.totalVentas).toBe(analitica[0].total);
  expect(analitica[0].n).toBe(pagados[0].n); // corroboración con la autoridad del pedido (orders)
  expect(panel.stockBajo.map((s) => s.id).sort()).toEqual(bajo.map((b) => b._id).sort());
});
