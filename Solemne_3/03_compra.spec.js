// Compra y pago: gateway -> orders -> inventory (gRPC) y payments -> proveedor sandbox
const { test, expect, ficha } = require('../lib/evidencia');
const ui = require('../lib/ui');
const backend = require('../lib/backend');

const ENTREGA = { nombreReceptor: 'Receptor API', calle: 'Av. Providencia', numero: '1500', comuna: 'Providencia', region: 'Metropolitana', telefono: '+56911112222' };

async function prepararCarritoConSesion(page, request, sufijo, productos = [['kuyen-tinto', 2]]) {
  const cli = await ui.crearClienteAPI(request, sufijo);
  await ui.abrirTienda(page);
  await ui.loginUI(page, cli.email, cli.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  await ui.cerrarModalCuenta(page);
  for (const [id, n] of productos) await ui.agregarProducto(page, id, n);
  await ui.abrirCarrito(page);
  return cli;
}

test('P09 Compra completa: pedido, pago aprobado, boleta y persistencia verificada fuera de la pantalla @critico', {
  annotation: ficha({
    flujo: 'F04/F05', requisito: 'R02, R04, R05, R17', criterio: 'CA09', escenario: 'exitoso',
    esperado: 'Desde el carrito: POST /orders 201 (PENDIENTE_PAGO, total calculado por el servidor), POST /payments 201 con redirectUrl al proveedor; tras aprobar, POST /payments/{id}/verify 200 APROBADO con boleta (neto+IVA=total). En BD: pedido PAGADO, pago APROBADO con la misma boleta, stock de inventory descontado y reserva de stock COMMITTED vía gRPC (CommitReservation). Una sesión nueva ve el pedido PAGADO en "Mis pedidos".',
  }),
}, async ({ page, ev, request, browser }) => {
  const stockAntes = ev.bd('stock_antes', 'vu_inventory', 'db.products.findOne({_id: "kuyen-tinto"}, {stock: 1})');
  const cli = await prepararCarritoConSesion(page, request, 'compra');
  ev.observar('ui.total_carrito', (await page.locator('#cartTotal').innerText()).trim());
  await ev.captura('carrito_cotizado');
  await page.locator('#btnCheckout').click();
  await expect(page.locator('#checkoutModal')).toBeVisible();
  await ui.completarEntrega(page);
  ev.observar('ui.resumen_checkout', (await page.locator('#checkoutResumen').innerText()).replace(/\s+/g, ' '));
  await ev.captura('checkout');
  const pagoResp = page.waitForResponse((r) => r.url().endsWith('/api/v1/payments') && r.request().method() === 'POST');
  const rPedido = await ui.confirmarPedido(page);
  const pedido = await rPedido.json();
  ev.observar('api.crear_pedido', { status: rPedido.status(), id: pedido.id, numero: pedido.numero, estado: pedido.estado, total: pedido.total });
  const rPago = await pagoResp;
  await page.waitForURL(/:8090\/pay\//);
  // El navegador ya navegó al proveedor: los datos del pago se leen de la BD (fuente independiente).
  const pago = backend.mongo('vu_payments', `db.payments.findOne({pedidoId: "${pedido.id}"}, {_id: 1, monto: 1, estado: 1})`);
  pago.pagoId = pago._id;
  ev.observar('api.iniciar_pago', { status: rPago.status(), pagoId: pago.pagoId, monto: pago.monto, proveedor: new URL(page.url()).host });
  await ev.captura('proveedor_sandbox');
  const verif = page.waitForResponse((r) => r.url().includes('/verify'));
  await ui.decidirEnProveedor(page, true);
  const rv = await verif;
  const v = await rv.json();
  ev.observar('api.verificar', { status: rv.status(), estado: v.estado, boleta: v.boleta });
  ev.observar('ui.resultado', (await page.locator('#pagoResultado').innerText()).replace(/\s+/g, ' '));
  await ev.captura('pago_aprobado');
  // Persistencia (independiente de la interfaz)
  const bdPedido = ev.bd('pedido', 'vu_orders', `db.orders.findOne({_id: "${pedido.id}"}, {numero: 1, estado: 1, total: 1, clienteId: 1, historial: 1})`);
  const bdPago = ev.bd('pago', 'vu_payments', `db.payments.findOne({_id: "${pago.pagoId}"}, {estado: 1, monto: 1, boleta: 1, pedidoId: 1, notificacionPedido: 1})`);
  const bdReserva = ev.bd('reserva_stock', 'vu_inventory', `db.reservations.findOne({_id: "${pedido.id}"})`);
  const stockDespues = ev.bd('stock_despues', 'vu_inventory', 'db.products.findOne({_id: "kuyen-tinto"}, {stock: 1})');
  // Llamada gRPC con el mismo X-Request-Id de POST /orders
  const ridPedido = rPedido.headers()['x-request-id'];
  const grpc = backend.logsPorRequestId(new Date(Date.now() - 180000).toISOString(), [ridPedido]).filter((l) => l.includes('grpc_call'));
  ev.archivo('logs_grpc_orders_inventory.txt', grpc.join('\n') + '\n', 'logs');
  ev.observar('logs.grpc_con_request_id_del_pedido', grpc.map((l) => (l.match(/method=(\w+)/) || [])[1]));
  // Mis pedidos en el mismo navegador (GraphQL)
  await page.locator('#pagoModal [data-action="ver-pedidos"]').click();
  await expect(page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`)).toHaveAttribute('data-estado', 'PAGADO');
  await ev.captura('mis_pedidos');
  // Nueva sesión (otro contexto de navegador): consistencia tras "abrir una nueva sesión"
  const ctx2 = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: backend.BASE_URL, viewport: page.viewportSize() });
  const p2 = await ctx2.newPage();
  await ui.abrirTienda(p2);
  await ui.loginUI(p2, cli.email, cli.password);
  await expect(p2.locator('#panelSesion')).toBeVisible();
  const gql = p2.waitForResponse((r) => r.url().includes('/api/v1/graphql'));
  await p2.locator('#tabsSesion [data-tab="pedidos"]').click();
  ev.correlacionar((await gql).headers()['x-request-id']);
  const tarjeta = p2.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`);
  await expect(tarjeta).toHaveAttribute('data-estado', 'PAGADO');
  ev.observar('nueva_sesion.tarjeta', (await tarjeta.innerText()).replace(/\s+/g, ' '));
  await p2.screenshot({ path: require('path').join(ev.dir, 'E99_nueva_sesion_mis_pedidos.png'), animations: 'disabled' });
  ev.evidencias.push({ id: `${ev.prueba}-nueva-sesion`, tipo: 'captura', archivo: 'E99_nueva_sesion_mis_pedidos.png', descripcion: 'Mis pedidos en una sesión nueva' });
  await ctx2.close();
  expect(rPedido.status()).toBe(201);
  expect(pedido.total).toBe(64000);
  expect(rPago.status()).toBe(201);
  expect(v.estado).toBe('APROBADO');
  expect(v.boleta.neto + v.boleta.iva).toBe(v.boleta.total);
  expect(bdPedido.estado).toBe('PAGADO');
  expect(bdPedido.clienteId).toBe(cli.userId);
  expect(bdPago.estado).toBe('APROBADO');
  expect(bdPago.boleta.folio).toBe(v.boleta.folio);
  expect(bdPago.monto).toBe(bdPedido.total);
  expect(stockDespues.stock).toBe(stockAntes.stock - 2);
  expect(bdReserva && bdReserva.status).toBe('COMMITTED');
  expect(grpc.some((l) => l.includes('method=ReserveStock identity=orders'))).toBe(true);
});

test('P10 Pago rechazado por el proveedor: sin boleta, pedido sigue pendiente y se puede reintentar @critico', {
  annotation: ficha({
    flujo: 'F05', requisito: 'R05', criterio: 'CA10', escenario: 'rechazo',
    esperado: 'Al "Simular rechazo" en el proveedor, verify responde 200 RECHAZADO; la interfaz informa que no hubo cobro; en BD el pago queda RECHAZADO sin boleta y el pedido sigue PENDIENTE_PAGO con el stock aún reservado (reserva gRPC en estado HELD); "Mis pedidos" ofrece Pagar y Anular.',
  }),
}, async ({ page, ev, request }) => {
  await prepararCarritoConSesion(page, request, 'rechazo', [['pinot-rosado', 1]]);
  await page.locator('#btnCheckout').click();
  await ui.completarEntrega(page, { comuna: 'Ñuñoa' });
  const rPedido = await ui.confirmarPedido(page);
  const pedido = await rPedido.json();
  ev.observar('api.crear_pedido', { status: rPedido.status(), id: pedido.id, total: pedido.total, despacho: pedido.despacho });
  const verif = page.waitForResponse((r) => r.url().includes('/verify'));
  await ui.decidirEnProveedor(page, false);
  const rv = await verif;
  const v = await rv.json();
  ev.observar('api.verificar', { status: rv.status(), estado: v.estado, boleta: v.boleta });
  ev.observar('ui.resultado', (await page.locator('#pagoResultado').innerText()).replace(/\s+/g, ' '));
  await ev.captura('pago_rechazado');
  const bdPedido = ev.bd('pedido', 'vu_orders', `db.orders.findOne({_id: "${pedido.id}"}, {estado: 1})`);
  const bdPago = ev.bd('pago', 'vu_payments', `db.payments.findOne({_id: "${v.pagoId}"}, {estado: 1, boleta: 1})`);
  const bdReserva = ev.bd('reserva_stock', 'vu_inventory', `db.reservations.findOne({_id: "${pedido.id}"}, {status: 1})`);
  await page.locator('#pagoModal [data-action="ver-pedidos"]').click();
  const tarjeta = page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`);
  await expect(tarjeta).toHaveAttribute('data-estado', 'PENDIENTE_PAGO');
  await expect(tarjeta.locator('[data-action="pagar-pedido"]')).toBeVisible();
  await ev.captura('pedido_pendiente_con_reintento');
  expect(pedido.despacho).toBe(3990); // Ñuñoa (RM, no Providencia)
  expect(v.estado).toBe('RECHAZADO');
  expect(v.boleta == null).toBe(true);
  expect(bdPedido.estado).toBe('PENDIENTE_PAGO');
  expect(bdPago.estado).toBe('RECHAZADO');
  expect(bdPago.boleta == null).toBe(true);
  expect(bdReserva.status).toBe('HELD');
});

test('P11 Doble envío del checkout (doble clic y reintento) no duplica el pedido @critico', {
  annotation: ficha({
    flujo: 'F04', requisito: 'R04, R06', criterio: 'CA11', escenario: 'límite (efecto duplicado por reintento)',
    esperado: 'Dos POST /orders con la misma Idempotency-Key (doble clic + reenvío del navegador) devuelven el mismo id de pedido (201 y luego 200); en vu_orders existe exactamente 1 pedido para esa clave y el stock se descuenta una sola vez.',
  }),
}, async ({ page, ev, request }) => {
  const stockAntes = ev.bd('stock_antes', 'vu_inventory', 'db.products.findOne({_id: "purafe-tinto"}, {stock: 1})');
  const cli = await prepararCarritoConSesion(page, request, 'idem', [['purafe-tinto', 1]]);
  await page.locator('#btnCheckout').click();
  await ui.completarEntrega(page);
  // Se intercepta la navegación al proveedor para observar los reintentos sin salir de la tienda.
  await page.route('**/api/v1/payments', (route) => route.abort('failed'));
  const respuestas = [];
  page.on('response', async (r) => {
    if (r.url().endsWith('/api/v1/orders') && r.request().method() === 'POST') {
      respuestas.push({ status: r.status(), key: r.request().headers()['idempotency-key'], id: (await r.json()).id });
    }
  });
  await page.locator('#btnPagar').dblclick();
  await expect.poll(() => respuestas.length, { timeout: 15000 }).toBeGreaterThanOrEqual(1);
  // Reintento del mismo checkout (como tras un error de red)
  await expect(page.locator('#btnPagar')).toBeEnabled({ timeout: 15000 });
  await page.locator('#btnPagar').click();
  await expect.poll(() => respuestas.length, { timeout: 15000 }).toBeGreaterThanOrEqual(2);
  ev.observar('api.respuestas_pedido', respuestas);
  await ev.captura('reintento_checkout');
  await page.unroute('**/api/v1/payments');
  const clave = respuestas[0].key;
  const n = ev.bd('pedidos_con_clave', 'vu_orders', `db.orders.countDocuments({clienteId: "${cli.userId}", idempotencyKey: "${clave}"})`);
  const total = ev.bd('pedidos_del_cliente', 'vu_orders', `db.orders.countDocuments({clienteId: "${cli.userId}"})`);
  const stockDespues = ev.bd('stock_despues', 'vu_inventory', 'db.products.findOne({_id: "purafe-tinto"}, {stock: 1})');
  expect(new Set(respuestas.map((r) => r.key)).size).toBe(1);
  expect(new Set(respuestas.map((r) => r.id)).size).toBe(1);
  expect(respuestas.some((r) => r.status === 200)).toBe(true);
  expect(n).toBe(1);
  expect(total).toBe(1);
  expect(stockDespues.stock).toBe(stockAntes.stock - 1);
});

test('P12 Datos inválidos: la interfaz valida la entrega y el servidor rechaza precios o totales enviados por el navegador', {
  annotation: ficha({
    flujo: 'F04', requisito: 'R04, R06', criterio: 'CA12', escenario: 'rechazo (validación)',
    esperado: 'Con teléfono inválido y comuna vacía la interfaz marca los campos y no envía POST /orders. Un POST /orders con campo "total" o un POST /payments con "monto" desde el navegador responden 400 VALIDATION_ERROR y no crean registros.',
  }),
}, async ({ page, ev, request }) => {
  const cli = await prepararCarritoConSesion(page, request, 'invalido', [['kuyen-tinto', 1]]);
  await page.locator('#btnCheckout').click();
  await page.locator('#chNombre').fill('Receptor');
  await page.locator('#chTelefono').fill('abc');
  let enviados = 0;
  page.on('request', (rq) => { if (rq.url().endsWith('/api/v1/orders') && rq.method() === 'POST') enviados += 1; });
  await page.locator('#btnPagar').click();
  await expect(page.locator('#checkoutMensaje .alert-warning')).toBeVisible();
  const invalidos = await page.locator('#formCheckout :invalid').evaluateAll((els) => els.map((e) => e.id));
  ev.observar('ui.campos_invalidos', invalidos);
  const enviadosInterfaz = enviados;
  ev.observar('ui.solicitudes_pedido', enviadosInterfaz);
  await ev.captura('validacion_entrega');
  const manipulado = await ui.fetchNavegador(page, 'POST', '/api/v1/orders', { items: [{ productoId: 'kuyen-tinto', cantidad: 1 }], entrega: ENTREGA, total: 1 },
    { 'Idempotency-Key': '11111111-2222-3333-4444-555555555555' });
  ev.observar('api.pedido_con_total', manipulado);
  ev.correlacionar(manipulado.requestId);
  const cantidad25 = await ui.fetchNavegador(page, 'POST', '/api/v1/orders', { items: [{ productoId: 'kuyen-tinto', cantidad: 25 }], entrega: ENTREGA },
    { 'Idempotency-Key': '11111111-2222-3333-4444-666666666666' });
  ev.observar('api.pedido_cantidad_25', cantidad25);
  ev.correlacionar(cantidad25.requestId);
  const n = ev.bd('pedidos_del_cliente', 'vu_orders', `db.orders.countDocuments({clienteId: "${cli.userId}"})`);
  expect(enviadosInterfaz).toBe(0);
  expect(invalidos).toEqual(expect.arrayContaining(['chTelefono', 'chCalle', 'chComuna', 'chRegion']));
  expect(manipulado.status).toBe(400);
  expect(cantidad25.status).toBe(400);
  expect(n).toBe(0);
});

test('P13 Payments indisponible al pagar: el pedido queda pendiente, el mensaje es claro y luego se paga desde Mis pedidos @critico', {
  annotation: ficha({
    flujo: 'F04/F05', requisito: 'R05, R12', criterio: 'CA13', escenario: 'fallo y recuperación',
    esperado: 'Con payments detenido, POST /orders 201 y POST /payments 503; la interfaz explica que el pedido quedó pendiente; en BD el pedido está PENDIENTE_PAGO y no hay pagos. Al reiniciar payments, "Pagar" en Mis pedidos lleva al proveedor y el pago termina APROBADO (un solo pago aprobado).',
  }),
}, async ({ page, ev, request }) => {
  await prepararCarritoConSesion(page, request, 'paydown', [['chardonay-rosado', 1]]);
  await page.locator('#btnCheckout').click();
  await ui.completarEntrega(page);
  let pedido;
  await backend.detener('payments');
  try {
    const pagoResp = page.waitForResponse((r) => r.url().endsWith('/api/v1/payments'));
    const rPedido = await ui.confirmarPedido(page);
    pedido = await rPedido.json();
    const rp = await pagoResp;
    ev.observar('api.crear_pedido', { status: rPedido.status(), id: pedido.id });
    ev.observar('api.iniciar_pago', { status: rp.status(), code: (await rp.json()).error?.code });
    await expect(page.locator('#checkoutMensaje .alert-danger')).toBeVisible();
    ev.observar('ui.mensaje', (await page.locator('#checkoutMensaje').innerText()).replace(/\s+/g, ' '));
    await ev.captura('payments_caido');
    expect(rp.status()).toBe(503);
  } finally {
    await backend.iniciar('payments');
  }
  const bdPedido = ev.bd('pedido_tras_fallo', 'vu_orders', `db.orders.findOne({_id: "${pedido.id}"}, {estado: 1})`);
  const bdPagos = ev.bd('pagos_tras_fallo', 'vu_payments', `db.payments.countDocuments({pedidoId: "${pedido.id}"})`);
  await page.locator('#checkoutModal .btn-close').click();
  await ui.abrirMisPedidos(page);
  const tarjeta = page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`);
  await expect(tarjeta).toHaveAttribute('data-estado', 'PENDIENTE_PAGO');
  await ev.captura('pendiente_en_mis_pedidos');
  await tarjeta.locator('[data-action="pagar-pedido"]').click();
  const verif = page.waitForResponse((r) => r.url().includes('/verify'));
  await ui.decidirEnProveedor(page, true);
  const v = await (await verif).json();
  ev.observar('api.verificar_tras_recuperacion', { estado: v.estado, folio: v.boleta?.folio });
  await ev.captura('pagado_tras_recuperacion');
  const aprobados = ev.bd('pagos_aprobados', 'vu_payments', `db.payments.countDocuments({pedidoId: "${pedido.id}", estado: "APROBADO"})`);
  await expect.poll(() => backend.mongo('vu_orders', `db.orders.findOne({_id: "${pedido.id}"}).estado`), { timeout: 20000 }).toBe('PAGADO');
  ev.bd('pedido_final', 'vu_orders', `db.orders.findOne({_id: "${pedido.id}"}, {estado: 1})`);
  expect(bdPedido.estado).toBe('PENDIENTE_PAGO');
  expect(bdPagos).toBe(0);
  expect(v.estado).toBe('APROBADO');
  expect(aprobados).toBe(1);
});

test('P14 Anular un pedido pendiente libera el stock reservado', {
  annotation: ficha({
    flujo: 'F04', requisito: 'R04', criterio: 'CA14', escenario: 'cambio de estado',
    esperado: 'En Mis pedidos, "Anular" sobre un pedido PENDIENTE_PAGO llama POST /orders/{id}/cancel (200 CANCELADO); en BD el pedido queda CANCELADO, la reserva de inventory RELEASED y el stock vuelve al valor previo.',
  }),
}, async ({ page, ev, request }) => {
  const stockAntes = ev.bd('stock_antes', 'vu_inventory', 'db.products.findOne({_id: "cipreses-blanco"}, {stock: 1})');
  await prepararCarritoConSesion(page, request, 'anular', [['cipreses-blanco', 3]]);
  await page.locator('#btnCheckout').click();
  await ui.completarEntrega(page);
  await page.route('**/api/v1/payments', (route) => route.abort('failed'));
  const rPedido = await ui.confirmarPedido(page);
  const pedido = await rPedido.json();
  await expect(page.locator('#checkoutMensaje .alert-danger')).toBeVisible();
  await page.unroute('**/api/v1/payments');
  const reservado = ev.bd('stock_reservado', 'vu_inventory', 'db.products.findOne({_id: "cipreses-blanco"}, {stock: 1})');
  await page.locator('#checkoutModal .btn-close').click();
  await ui.abrirMisPedidos(page);
  const tarjeta = page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`);
  const cancel = page.waitForResponse((r) => r.url().includes('/cancel'));
  await tarjeta.locator('[data-action="anular-pedido"]').click();
  const rc = await cancel;
  ev.observar('api.anular', { status: rc.status(), estado: (await rc.json()).estado });
  await expect(page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`)).toHaveAttribute('data-estado', 'CANCELADO');
  await ev.captura('pedido_anulado');
  const bdPedido = ev.bd('pedido', 'vu_orders', `db.orders.findOne({_id: "${pedido.id}"}, {estado: 1, liberacionPendiente: 1})`);
  const bdReserva = ev.bd('reserva', 'vu_inventory', `db.reservations.findOne({_id: "${pedido.id}"}, {status: 1})`);
  const stockDespues = ev.bd('stock_despues', 'vu_inventory', 'db.products.findOne({_id: "cipreses-blanco"}, {stock: 1})');
  expect(reservado.stock).toBe(stockAntes.stock - 3);
  expect(rc.status()).toBe(200);
  expect(bdPedido.estado).toBe('CANCELADO');
  expect(bdReserva.status).toBe('RELEASED');
  expect(stockDespues.stock).toBe(stockAntes.stock);
});

test('P15 Inventory (gRPC) indisponible al crear el pedido: no se crea nada y el reintento posterior funciona sin duplicar', {
  annotation: ficha({
    flujo: 'F04', requisito: 'R04, R12, R17', criterio: 'CA15', escenario: 'fallo y recuperación (gRPC)',
    esperado: 'Con inventory detenido, POST /orders responde 503 (orders no puede cotizar/reservar por gRPC); la interfaz muestra el error con código; en BD no hay pedido. Al reiniciar inventory, el mismo botón crea el pedido (201) con la misma Idempotency-Key: 1 pedido.',
  }),
}, async ({ page, ev, request }) => {
  const cli = await prepararCarritoConSesion(page, request, 'grpcdown', [['kuyen-tinto', 1]]);
  await page.locator('#btnCheckout').click();
  await ui.completarEntrega(page);
  await page.route('**/api/v1/payments', (route) => route.abort('failed'));
  await backend.detener('inventory');
  try {
    const rPedido = await ui.confirmarPedido(page);
    const cuerpo = await rPedido.json();
    ev.observar('api.crear_pedido_sin_inventory', { status: rPedido.status(), code: cuerpo.error?.code, key: rPedido.request().headers()['idempotency-key'] });
    await expect(page.locator('#checkoutMensaje .alert-danger')).toBeVisible();
    ev.observar('ui.mensaje', (await page.locator('#checkoutMensaje').innerText()).replace(/\s+/g, ' '));
    await ev.captura('inventory_grpc_caido');
    expect(rPedido.status()).toBe(503);
  } finally {
    await backend.iniciar('inventory');
  }
  const n0 = ev.bd('pedidos_tras_fallo', 'vu_orders', `db.orders.countDocuments({clienteId: "${cli.userId}"})`);
  const r2 = await ui.confirmarPedido(page);
  const p2 = await r2.json();
  ev.observar('api.crear_pedido_reintento', { status: r2.status(), id: p2.id, key: r2.request().headers()['idempotency-key'] });
  await ev.captura('reintento_ok');
  await page.unroute('**/api/v1/payments');
  const n1 = ev.bd('pedidos_tras_reintento', 'vu_orders', `db.orders.countDocuments({clienteId: "${cli.userId}"})`);
  const grpc = backend.logsServicio('orders', new Date(Date.now() - 180000).toISOString(), /grpc|inventory|Dependency|DEPENDENCY/i);
  ev.archivo('logs_orders_grpc.txt', grpc.join('\n') + '\n', 'logs');
  expect(n0).toBe(0);
  expect(r2.status()).toBe(201);
  expect(n1).toBe(1);
});

test('P16 Respuesta demorada controlada (orders pausado): el gateway corta a tiempo y la interfaz se recupera', {
  annotation: ficha({
    flujo: 'F02', requisito: 'R02, R12', criterio: 'CA16', escenario: 'respuesta demorada y recuperación',
    esperado: 'Con el contenedor orders pausado, POST /orders/quote responde 504 UPSTREAM_TIMEOUT en ~8 s (timeout del gateway); el carrito muestra "tardó demasiado" con código de seguimiento y no muestra un total confirmado. Al reanudar orders, abrir el carrito de nuevo obtiene la cotización (200).',
  }),
}, async ({ page, ev }) => {
  await ui.abrirTienda(page);
  await ui.agregarProducto(page, 'kuyen-tinto', 1);
  backend.pausar('orders');
  let t0;
  try {
    t0 = Date.now();
    const q = page.waitForResponse((r) => r.url().includes('/api/v1/orders/quote'), { timeout: 30000 });
    await page.locator('#btnCart').click();
    const r = await q;
    const dur = Date.now() - t0;
    ev.observar('api.quote_demorada', { status: r.status(), code: (await r.json()).error?.code, duracion_ms: dur });
    await expect(page.locator('#cartAviso .alert-danger')).toBeVisible();
    ev.observar('ui.aviso', (await page.locator('#cartAviso').innerText()).replace(/\s+/g, ' '));
    ev.observar('ui.fuente_total', (await page.locator('#cartFuente').innerText()).trim());
    await ev.captura('timeout_controlado');
    expect(r.status()).toBe(504);
    expect(dur).toBeLessThan(15000);
  } finally {
    backend.reanudar('orders');
  }
  await page.locator('#cartSidebar [data-action="cerrar-carrito"]').first().click();
  const q2 = page.waitForResponse((r) => r.url().includes('/api/v1/orders/quote'));
  await page.locator('#btnCart').click();
  const r2 = await q2;
  ev.observar('api.quote_recuperada', r2.status());
  await expect(page.locator('#cartFuente')).toContainText('confirmados');
  await ev.captura('recuperado');
  expect(r2.status()).toBe(200);
});
