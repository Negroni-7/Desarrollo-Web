// Degustaciones, contacto, administración y secretos
const { test, expect, ficha } = require('../lib/evidencia');
const ui = require('../lib/ui');
const backend = require('../lib/backend');

function fechaHabil(minDias, maxDias) {
  // Fecha aleatoria (lunes a sábado) para que ejecuciones distintas no compartan cupos.
  for (;;) {
    const d = new Date();
    d.setDate(d.getDate() + minDias + Math.floor(Math.random() * (maxDias - minDias)));
    if (d.getDay() !== 0) return d.toISOString().slice(0, 10);
  }
}

async function reservarUI(page, { paquete = 'maridaje-gourmet', fecha, hora = '18:00', personas = '2' }) {
  await page.locator('#formulario-reserva').scrollIntoViewIfNeeded();
  await page.locator('#resTelefono').fill('+56 9 3333 4444');
  await page.locator('#resPaquete').selectOption(paquete);
  const disp = page.waitForResponse((r) => r.url().includes('/api/v1/tastings/availability'));
  await page.locator('#resFecha').fill(fecha); // fill() dispara el evento change del input
  await disp;
  await expect(page.locator(`#resHora option[value="${hora}"]`)).toHaveCount(1);
  await page.locator('#resHora').selectOption(hora);
  await page.locator('#resPersonas').selectOption(personas);
}

test('P26 Reserva de degustación: se confirma, ocupa cupos, aparece en Mis reservas y se puede cancelar', {
  annotation: ficha({
    flujo: 'F07', requisito: 'R11', criterio: 'CA26', escenario: 'exitoso y cambio de estado',
    esperado: 'POST /tastings/reservations 201 (CONFIRMADA, total = precio por persona del servidor × personas); la disponibilidad del horario baja en ese número de personas; vu_tastings guarda la reserva; en "Mis reservas" aparece y al cancelarla queda CANCELADA y los cupos vuelven.',
  }),
}, async ({ page, ev, request }) => {
  const cli = await ui.crearClienteAPI(request, 'reserva');
  const fecha = fechaHabil(3, 80);
  await ui.abrirTienda(page);
  await ui.loginUI(page, cli.email, cli.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  await ui.cerrarModalCuenta(page);
  await reservarUI(page, { fecha });
  const cuposAntes = Number(await page.locator('#resHora option[value="18:00"]').getAttribute('data-cupos'));
  const res = page.waitForResponse((r) => r.url().endsWith('/api/v1/tastings/reservations'));
  await page.locator('#btnReservar').click();
  const rr = await res;
  const reserva = await rr.json();
  ev.observar('api.reservar', { status: rr.status(), id: reserva.id, total: reserva.total, estado: reserva.estado });
  await expect(page.locator('#resMensaje .alert-success')).toBeVisible();
  await expect.poll(async () => Number(await page.locator('#resHora option[value="18:00"]').getAttribute('data-cupos'))).toBe(cuposAntes - 2);
  ev.observar('ui.cupos', { antes: cuposAntes, despues: Number(await page.locator('#resHora option[value="18:00"]').getAttribute('data-cupos')) });
  await ev.captura('reserva_confirmada');
  const bd = ev.bd('reserva', 'vu_tastings', `db.reservations.findOne({_id: "${reserva.id}"}, {estado: 1, personas: 1, total: 1, clienteId: 1})`);
  await ui.abrirModalCuenta(page);
  const lst = page.waitForResponse((r) => r.url().includes('/tastings/reservations/me'));
  await page.locator('#tabsSesion [data-tab="reservas"]').click();
  await lst;
  const card = page.locator(`#contenidoSesion [data-reserva-id="${reserva.id}"]`);
  await expect(card).toHaveAttribute('data-estado', 'CONFIRMADA');
  const cancel = page.waitForResponse((r) => r.url().includes('/cancel'));
  await card.locator('[data-action="cancelar-reserva"]').click();
  ev.observar('api.cancelar', (await cancel).status());
  await expect(page.locator(`#contenidoSesion [data-reserva-id="${reserva.id}"]`)).toHaveAttribute('data-estado', 'CANCELADA');
  await ev.captura('reserva_cancelada');
  const bd2 = ev.bd('reserva_cancelada', 'vu_tastings', `db.reservations.findOne({_id: "${reserva.id}"}, {estado: 1})`);
  const slot = ev.bd('cupo', 'vu_tastings', `db.sessions.findOne({_id: "${fecha}#18:00"})`);
  expect(rr.status()).toBe(201);
  expect(reserva.total).toBe(28000 * 2);
  expect(bd.clienteId).toBe(cli.userId);
  expect(bd2.estado).toBe('CANCELADA');
  expect(slot.ocupados).toBe(12 - cuposAntes);
});

test('P27 Límite de capacidad: no se puede reservar más cupos que los disponibles', {
  annotation: ficha({
    flujo: 'F07', requisito: 'R11', criterio: 'CA27', escenario: 'límite',
    esperado: 'Con 11 de 12 cupos ocupados en un horario, la interfaz muestra "(1 cupos)"; una reserva de 2 personas responde 409 NO_CAPACITY, la interfaz muestra el motivo y vuelve a consultar la disponibilidad; la ocupación en BD sigue en 11.',
  }),
}, async ({ page, ev, request, playwright }) => {
  const fecha = fechaHabil(3, 80);
  const lleno = await ui.crearClienteAPI(request, 'llena');
  const ctx = await playwright.request.newContext({ baseURL: backend.BASE_URL, ignoreHTTPSErrors: true, extraHTTPHeaders: { 'X-Requested-With': 'XMLHttpRequest' } });
  await ctx.post('/api/v1/auth/login', { data: { email: lleno.email, password: lleno.password } });
  const prep = await ctx.post('/api/v1/tastings/reservations', { data: { paqueteId: 'iniciacion-cata', fecha, hora: '12:00', personas: 11,
    contacto: { nombre: 'Grupo Grande', email: lleno.email, telefono: '+56911110000' } } });
  ev.observar('preparacion.reserva_11', prep.status());
  ev.correlacionar(prep.headers()['x-request-id']);
  await ctx.dispose();
  const cli = await ui.crearClienteAPI(request, 'capacidad');
  await ui.abrirTienda(page);
  await ui.loginUI(page, cli.email, cli.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  await ui.cerrarModalCuenta(page);
  await reservarUI(page, { paquete: 'iniciacion-cata', fecha, hora: '12:00', personas: '2' });
  ev.observar('ui.opcion_hora', (await page.locator('#resHora option[value="12:00"]').innerText()).trim());
  const res = page.waitForResponse((r) => r.url().endsWith('/api/v1/tastings/reservations'));
  await page.locator('#btnReservar').click();
  const rr = await res;
  ev.observar('api.reservar', { status: rr.status(), code: (await rr.json()).error?.code });
  await expect(page.locator('#resMensaje .alert-danger')).toBeVisible();
  ev.observar('ui.mensaje', (await page.locator('#resMensaje').innerText()).replace(/\s+/g, ' '));
  await ev.captura('sin_capacidad');
  const slot = ev.bd('cupo', 'vu_tastings', `db.sessions.findOne({_id: "${fecha}#12:00"})`);
  expect(prep.status()).toBe(201);
  expect(rr.status()).toBe(409);
  expect(slot.ocupados).toBe(11);
});

test('P28 Contacto: el mensaje se guarda y el administrador lo ve en su panel', {
  annotation: ficha({
    flujo: 'F08', requisito: 'R16', criterio: 'CA28', escenario: 'exitoso',
    esperado: 'POST /contact 201 con id; vu_clients.contact_messages guarda el mensaje (PENDIENTE); el ADMIN lo ve en la pestaña "Mensajes" del frontend con el mismo asunto.',
  }),
}, async ({ page, ev, browser }) => {
  await ui.abrirTienda(page);
  const marca = `E2E-${Date.now()}`;
  await page.locator('#contacto').scrollIntoViewIfNeeded();
  await page.locator('#ctNombre').fill('Persona Contacto');
  await page.locator('#ctEmail').fill('contacto.e2e@correo.cl');
  await page.locator('#ctAsunto').selectOption('Pedido especial');
  await page.locator('#ctMensaje').fill(`Necesito 12 botellas para un evento. ${marca}`);
  const r = page.waitForResponse((x) => x.url().endsWith('/api/v1/contact'));
  await page.locator('#btnContacto').click();
  const rc = await r;
  const id = (await rc.json()).id;
  ev.observar('api.contacto', { status: rc.status(), id });
  await expect(page.locator('#ctResultado .alert-success')).toBeVisible();
  await ev.captura('mensaje_enviado');
  const bd = ev.bd('mensaje', 'vu_clients', `db.contact_messages.findOne({_id: "${id}"}, {asunto: 1, estado: 1})`);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: backend.BASE_URL });
  const pa = await ctx.newPage();
  pa.on('response', (x) => ev.registrarRespuesta(x));
  await ui.abrirTienda(pa);
  await ui.loginComo(pa, 'ADMIN');
  const l = pa.waitForResponse((x) => x.url().includes('/api/v1/admin/contact'));
  await pa.locator('#tabsSesion [data-tab="admin-mensajes"]').click();
  await l;
  const visto = pa.locator(`#contenidoSesion [data-mensaje-id="${id}"]`);
  await expect(visto).toBeVisible();
  ev.observar('admin.ve_mensaje', (await visto.innerText()).replace(/\s+/g, ' ').slice(0, 200));
  await pa.screenshot({ path: require('path').join(ev.dir, 'E97_admin_mensajes.png'), animations: 'disabled' });
  ev.evidencias.push({ id: `${ev.prueba}-admin`, tipo: 'captura', archivo: 'E97_admin_mensajes.png', descripcion: 'Mensaje visto por el ADMIN' });
  await ctx.close();
  expect(rc.status()).toBe(201);
  expect(bd.estado).toBe('PENDIENTE');
  expect(bd.asunto).toBe('Pedido especial');
});

test('P29 Contacto: límite de 5 mensajes por minuto por IP y mensaje comprensible al superarlo', {
  annotation: ficha({
    flujo: 'F08', requisito: 'R16, R13', criterio: 'CA29', escenario: 'límite (abuso)',
    esperado: 'Enviando mensajes seguidos desde el formulario, a más tardar el 6.º en el mismo minuto responde 429 RATE_LIMITED con Retry-After; la interfaz pide esperar un minuto; los mensajes rechazados no se guardan.',
  }),
}, async ({ page, ev }) => {
  await ui.abrirTienda(page);
  await page.locator('#contacto').scrollIntoViewIfNeeded();
  const marca = `LIM-${Date.now()}`;
  const estados = [];
  for (let i = 1; i <= 7; i++) {
    await page.locator('#ctNombre').fill('Prueba Limite');
    await page.locator('#ctEmail').fill('limite.e2e@correo.cl');
    await page.locator('#ctAsunto').selectOption('Otro');
    await page.locator('#ctMensaje').fill(`Mensaje ${i} ${marca}`);
    const r = page.waitForResponse((x) => x.url().endsWith('/api/v1/contact'));
    await page.locator('#btnContacto').click();
    const rc = await r;
    estados.push({ i, status: rc.status(), retryAfter: rc.headers()['retry-after'] });
    await expect(page.locator('#btnContacto')).toBeEnabled();
    if (rc.status() === 429) break;
  }
  ev.observar('api.estados', estados);
  await expect(page.locator('#ctResultado [data-error-code="RATE_LIMITED"]')).toBeVisible();
  ev.observar('ui.mensaje', (await page.locator('#ctResultado').innerText()).replace(/\s+/g, ' '));
  await ev.captura('limite_contacto');
  const guardados = ev.bd('mensajes_guardados', 'vu_clients', `db.contact_messages.countDocuments({mensaje: /${marca}/})`);
  const ok = estados.filter((e) => e.status === 201).length;
  expect(estados[estados.length - 1].status).toBe(429);
  expect(estados.length).toBeLessThanOrEqual(6);
  expect(estados[estados.length - 1].retryAfter).toBe('60');
  expect(guardados).toBe(ok);
});

test('P30 Administración: el ADMIN avanza el despacho de un pedido pagado y el cliente ve el nuevo estado', {
  annotation: ficha({
    flujo: 'F10', requisito: 'R10', criterio: 'CA30', escenario: 'cambio de estado con rol',
    esperado: 'En la pestaña "Pedidos" del ADMIN, "→ EN_PREPARACION" sobre un pedido PAGADO llama PATCH /admin/orders/{id}/status (200); vu_orders queda EN_PREPARACION con historial; el cliente dueño ve "En preparación" en Mis pedidos (GraphQL). Una transición inválida (ENTREGADO directo desde EN_PREPARACION) responde 409.',
  }),
}, async ({ page, ev, request, browser }) => {
  const cli = await ui.crearClienteAPI(request, 'despacho');
  await ui.abrirTienda(page);
  await ui.loginUI(page, cli.email, cli.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  await ui.cerrarModalCuenta(page);
  await ui.agregarProducto(page, 'pinot-rosado', 3);
  await ui.abrirCarrito(page);
  await page.locator('#btnCheckout').click();
  await ui.completarEntrega(page);
  const pedido = await (await ui.confirmarPedido(page)).json();
  await ui.decidirEnProveedor(page, true);
  await expect.poll(() => backend.mongo('vu_orders', `db.orders.findOne({_id: "${pedido.id}"}).estado`), { timeout: 20000 }).toBe('PAGADO');
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: backend.BASE_URL });
  const pa = await ctx.newPage();
  pa.on('response', (x) => ev.registrarRespuesta(x));
  await ui.abrirTienda(pa);
  await ui.loginComo(pa, 'ADMIN');
  const l = pa.waitForResponse((x) => x.url().includes('/api/v1/admin/orders'));
  await pa.locator('#tabsSesion [data-tab="admin-pedidos"]').click();
  await l;
  const fila = pa.locator(`#contenidoSesion tr[data-pedido-id="${pedido.id}"]`);
  const patch = pa.waitForResponse((x) => x.url().includes('/status'));
  await fila.locator('[data-action="avanzar-pedido"]').click();
  const rp = await patch;
  ev.observar('api.avanzar', { status: rp.status(), estado: (await rp.json()).estado });
  await expect(pa.locator(`#contenidoSesion tr[data-pedido-id="${pedido.id}"]`)).toHaveAttribute('data-estado', 'EN_PREPARACION');
  await pa.screenshot({ path: require('path').join(ev.dir, 'E96_admin_pedido_en_preparacion.png'), animations: 'disabled' });
  ev.evidencias.push({ id: `${ev.prueba}-admin`, tipo: 'captura', archivo: 'E96_admin_pedido_en_preparacion.png', descripcion: 'Pedido avanzado por el ADMIN' });
  const invalida = await ui.fetchNavegador(pa, 'PATCH', `/api/v1/admin/orders/${pedido.id}/status`, { estado: 'ENTREGADO' });
  ev.observar('api.transicion_invalida', invalida);
  ev.correlacionar(invalida.requestId);
  await ctx.close();
  const bd = ev.bd('pedido', 'vu_orders', `db.orders.findOne({_id: "${pedido.id}"}, {estado: 1, "historial.estado": 1})`);
  await page.locator('#pagoModal [data-action="ver-pedidos"]').click();
  await expect(page.locator(`#contenidoSesion [data-pedido-id="${pedido.id}"]`)).toHaveAttribute('data-estado', 'EN_PREPARACION');
  await ev.captura('cliente_ve_en_preparacion');
  expect(rp.status()).toBe(200);
  expect(invalida.status).toBe(409);
  expect(bd.estado).toBe('EN_PREPARACION');
});

test('P31 Secretos: cada componente lee sólo sus secretos en Vault y, si Vault se demora, usa la caché sin exponer valores', {
  annotation: ficha({
    flujo: 'Transversal', requisito: 'R14', criterio: 'CA31', escenario: 'verificación y fallo controlado',
    esperado: 'Tras una compra desde el frontend, la auditoría de Vault muestra lecturas de rutas secret/data/internal/<destino>/<llamador> y secret/data/db/<servicio> hechas por el token del servicio correspondiente (política vu-gateway, vu-orders, ...; las de política root son de vault-init en el arranque), sin valores en claro. Con Vault pausado, el catálogo y la cotización siguen respondiendo 200 (secretos en caché). Ningún log de servicios contiene la contraseña de Mongo ni el token raíz.',
  }),
}, async ({ page, ev }) => {
  const desde = new Date(Date.now() - 2000).toISOString();
  await ui.abrirTienda(page);
  await ui.agregarProducto(page, 'kuyen-tinto', 1);
  await ui.abrirCarrito(page);
  backend.pausar('vault');
  try {
    const q = page.waitForResponse((r) => r.url().includes('/api/v1/orders/quote'));
    await page.locator('#cartSidebar [data-action="cerrar-carrito"]').first().click();
    await page.locator('#btnCart').click();
    const rq = await q;
    const rp = await ui.fetchNavegador(page, 'GET', '/api/v1/products');
    ev.observar('vault_pausado.quote', rq.status());
    ev.observar('vault_pausado.products', rp.status);
    ev.correlacionar(rp.requestId);
    await ev.captura('vault_pausado_tienda_operativa');
    expect(rq.status()).toBe(200);
    expect(rp.status).toBe(200);
  } finally {
    backend.reanudar('vault');
  }
  const audit = backend.dockerCompose(['logs', '--no-color', '--no-log-prefix', '--since', new Date(Date.now() - 600000).toISOString(), 'vault'], { timeout: 60000 })
    .split('\n').filter((l) => l.includes('"type":"response"') && l.includes('secret/data/'));
  const lecturas = [];
  for (const l of audit) {
    try {
      const j = JSON.parse(l);
      lecturas.push({ componente: j.auth?.display_name, politicas: j.auth?.policies, ruta: j.request?.path, datos: j.response?.data ? Object.keys(j.response.data.data || {}).length + ' campos (valores en HMAC)' : null });
    } catch (e) { /* línea no JSON */ }
  }
  const unicas = [...new Map(lecturas.map((x) => [`${x.componente}|${x.ruta}`, x])).values()];
  ev.archivo('auditoria_vault_lecturas.json', unicas, 'auditoría');
  const env = require('fs').readFileSync(require('path').join(backend.COMPOSE_DIR, '.env'), 'utf8');
  const secretos = env.split('\n').filter((l) => /PASSWORD|TOKEN/.test(l)).map((l) => l.split('=')[1]).filter((v) => v && v.length > 8);
  const logs = backend.dockerCompose(['logs', '--no-color', '--since', desde, 'gateway', 'auth', 'clients', 'inventory', 'orders', 'payments', 'tastings', 'analytics', 'graphql'], { timeout: 60000 });
  const filtrados = secretos.filter((s) => logs.includes(s)).length;
  const crudos = audit.some((l) => secretos.some((s) => l.includes(s)));
  ev.observar('auditoria.lecturas_unicas', unicas.length);
  ev.observar('logs.secretos_encontrados', filtrados);
  ev.observar('auditoria.valores_en_claro', crudos);
  // Las lecturas con política "root" son de vault-init; el resto, un token por servicio.
  const coherentes = unicas.filter((x) => x.ruta && !(x.politicas || []).includes('root')).every((x) => {
    const pol = (x.politicas || []).find((p) => p.startsWith('vu-'));
    const svc = pol ? pol.slice(3) : '?';
    return x.ruta.endsWith(`/${svc}`) || x.ruta.includes(`/internal/${svc}/`) || x.ruta === `secret/data/db/${svc}` ||
      (svc === 'auth' && x.ruta === 'secret/data/auth/jwt') || (svc === 'payments' && x.ruta.startsWith('secret/data/payments/')) || (svc === 'sandbox' && x.ruta === 'secret/data/sandbox/merchant');
  });
  ev.observar('auditoria.rutas_coherentes_con_el_servicio', coherentes);
  expect(unicas.some((x) => (x.politicas || []).includes('vu-gateway'))).toBe(true);
  expect(coherentes).toBe(true);
  expect(filtrados).toBe(0);
  expect(crudos).toBe(false);
});

test('P32 Regresión INC-07: cambiar la fecha de la reserva conserva la hora y las personas elegidas si siguen disponibles', {
  annotation: ficha({
    flujo: 'F07', requisito: 'R11', criterio: 'CA32', escenario: 'regresión de incidencia',
    esperado: 'Con hora 18:00 y 2 personas elegidas, al cambiar la fecha a otro día hábil la interfaz consulta de nuevo la disponibilidad (GET /tastings/availability) y mantiene 18:00 y 2 personas seleccionadas; sólo se aplica la respuesta de la última consulta.',
  }),
}, async ({ page, ev }) => {
  await ui.abrirTienda(page);
  await reservarUI(page, { fecha: fechaHabil(5, 30) });
  ev.observar('ui.seleccion_inicial', { hora: await page.locator('#resHora').inputValue(), personas: await page.locator('#resPersonas').inputValue() });
  const otra = fechaHabil(31, 80);
  const d = page.waitForResponse((r) => r.url().includes(`/api/v1/tastings/availability?fecha=${otra}`));
  await page.locator('#resFecha').fill(otra);
  await d;
  await page.waitForTimeout(300);
  const hora = await page.locator('#resHora').inputValue();
  const personas = await page.locator('#resPersonas').inputValue();
  ev.observar('ui.seleccion_tras_cambiar_fecha', { fecha: otra, hora, personas });
  await ev.captura('seleccion_conservada');
  expect(hora).toBe('18:00');
  expect(personas).toBe('2');
});

test('P33 Regresión INC-08: en móvil los avisos no tapan el formulario (a lo más un aviso visible) @movil', {
  annotation: ficha({
    flujo: 'F02/F04', requisito: 'R15', criterio: 'CA33', escenario: 'regresión de incidencia (responsivo)',
    esperado: 'En el viewport móvil, tras agregar 3 productos seguidos e iniciar sesión, hay como máximo 1 aviso visible en pantalla (en escritorio, como máximo 2).',
  }),
}, async ({ page, ev }) => {
  await ui.abrirTienda(page);
  await ui.agregarProducto(page, 'kuyen-tinto', 2);
  await ui.agregarProducto(page, 'pinot-rosado', 1);
  await ui.loginComo(page, 'CLIENTE');
  const visibles = await page.locator('#toastArea .aviso:visible').count();
  ev.observar('ui.avisos_visibles', visibles);
  await ev.captura('avisos');
  expect(visibles).toBeLessThanOrEqual(ev.proyecto === 'movil' ? 1 : 2);
});

test('P34 Personal (SOMMELIER): marca la asistencia de una reserva y el cliente ve el cambio; no se puede gestionar dos veces', {
  annotation: ficha({
    flujo: 'F10', requisito: 'R11, R08', criterio: 'CA34', escenario: 'cambio de estado con rol y rechazo de transición repetida',
    esperado: 'El SOMMELIER ve la reserva CONFIRMADA del cliente en su pestaña "Reservas" (GET /admin/tastings/reservations 200); "Asistió" llama PATCH /admin/tastings/reservations/{id}/status (200 ASISTIDA); vu_tastings guarda estado ASISTIDA y gestionadaPor = id del sommelier; un segundo PATCH responde 409 INVALID_TRANSITION; el cliente ve la reserva como ASISTIDA en GET /tastings/reservations/me.',
  }),
}, async ({ page, ev, request, playwright }) => {
  const fecha = fechaHabil(1, 6);
  const cli = await ui.crearClienteAPI(request, 'asistencia');
  const ctx = await playwright.request.newContext({ baseURL: backend.BASE_URL, ignoreHTTPSErrors: true, extraHTTPHeaders: { 'X-Requested-With': 'XMLHttpRequest' } });
  await ctx.post('/api/v1/auth/login', { data: { email: cli.email, password: cli.password } });
  const rr = await ctx.post('/api/v1/tastings/reservations', { data: { paqueteId: 'iniciacion-cata', fecha, hora: '16:00', personas: 2,
    contacto: { nombre: 'Cliente Asistencia', email: cli.email, telefono: '+56922223333' } } });
  const reserva = await rr.json();
  ev.observar('preparacion.reserva', { status: rr.status(), id: reserva.id, estado: reserva.estado });
  ev.correlacionar(rr.headers()['x-request-id']);
  await ui.abrirTienda(page);
  await ui.loginComo(page, 'SOMMELIER');
  const lista = page.waitForResponse((x) => x.url().includes('/api/v1/admin/tastings/reservations'));
  await page.locator('#tabsSesion [data-tab="admin-reservas"]').click();
  const rl = await lista;
  const fila = page.locator(`#contenidoSesion tr[data-reserva-id="${reserva.id}"]`);
  await expect(fila).toBeVisible();
  ev.observar('ui.fila_reserva', (await fila.innerText()).replace(/\s+/g, ' '));
  await ev.captura('sommelier_reservas');
  const patch = page.waitForResponse((x) => x.url().includes(`/admin/tastings/reservations/${reserva.id}/status`));
  await fila.locator('[data-action="gestionar-reserva"]').click();
  const rp = await patch;
  ev.observar('api.marcar_asistencia', { status: rp.status(), estado: (await rp.json()).estado });
  await expect(page.locator(`#contenidoSesion tr[data-reserva-id="${reserva.id}"]`)).toContainText('ASISTIDA');
  await ev.captura('reserva_asistida');
  const repetida = await ui.fetchNavegador(page, 'PATCH', `/api/v1/admin/tastings/reservations/${reserva.id}/status`, { estado: 'NO_ASISTIO' });
  ev.observar('api.segunda_gestion', repetida);
  ev.correlacionar(repetida.requestId);
  const bd = ev.bd('reserva', 'vu_tastings', `db.reservations.findOne({_id: "${reserva.id}"}, {estado: 1, gestionadaPor: 1})`);
  const somm = ev.bd('sommelier', 'vu_auth', `db.credentials.findOne({email: "${ui.CRED().SOMMELIER.email}"}, {_id: 1})`);
  const mias = await ctx.get('/api/v1/tastings/reservations/me');
  const vistaCliente = ((await mias.json()).items || []).find((x) => x.id === reserva.id);
  ev.observar('cliente.reservas_me', { status: mias.status(), estado: vistaCliente && vistaCliente.estado });
  ev.correlacionar(mias.headers()['x-request-id']);
  await ctx.dispose();
  expect(rr.status()).toBe(201);
  expect(rl.status()).toBe(200);
  expect(rp.status()).toBe(200);
  expect(repetida.status).toBe(409);
  expect(repetida.data.error.code).toBe('INVALID_TRANSITION');
  expect(bd.estado).toBe('ASISTIDA');
  expect(bd.gestionadaPor).toBe(somm._id);
  expect(vistaCliente.estado).toBe('ASISTIDA');
});

test('P36 Regresión INC-11: el motivo del rechazo y la confirmación de la reserva siguen visibles después de refrescar los cupos', {
  annotation: ficha({
    flujo: 'F07', requisito: 'R11, R12', criterio: 'CA36', escenario: 'regresión de incidencia (mensaje que desaparece)',
    esperado: 'Tras un 409 NO_CAPACITY la interfaz vuelve a consultar GET /tastings/availability y, terminada esa consulta, el mensaje de error con su código sigue visible; tras una reserva 201, terminada la consulta de cupos, el mensaje "Reserva confirmada" sigue visible.',
  }),
}, async ({ page, ev, request, playwright }) => {
  const fecha = fechaHabil(3, 80);
  const otro = await ui.crearClienteAPI(request, 'llena36');
  const ctx = await playwright.request.newContext({ baseURL: backend.BASE_URL, ignoreHTTPSErrors: true, extraHTTPHeaders: { 'X-Requested-With': 'XMLHttpRequest' } });
  await ctx.post('/api/v1/auth/login', { data: { email: otro.email, password: otro.password } });
  const prep = await ctx.post('/api/v1/tastings/reservations', { data: { paqueteId: 'iniciacion-cata', fecha, hora: '10:00', personas: 11,
    contacto: { nombre: 'Grupo Grande', email: otro.email, telefono: '+56911110000' } } });
  ev.observar('preparacion.reserva_11', prep.status());
  await ctx.dispose();
  const cli = await ui.crearClienteAPI(request, 'mensaje36');
  await ui.abrirTienda(page);
  await ui.loginUI(page, cli.email, cli.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  await ui.cerrarModalCuenta(page);
  // 1) Rechazo por capacidad: el mensaje debe sobrevivir al refresco de cupos
  await reservarUI(page, { paquete: 'iniciacion-cata', fecha, hora: '10:00', personas: '2' });
  let refresco = page.waitForResponse((r) => r.url().includes('/api/v1/tastings/availability'));
  const res1 = page.waitForResponse((r) => r.url().endsWith('/api/v1/tastings/reservations'));
  await page.locator('#btnReservar').click();
  const r1 = await res1;
  await refresco;
  await page.waitForTimeout(300); // margen para que la interfaz procese la respuesta del refresco
  const errorVisible = await page.locator('#resMensaje [data-error-code="NO_CAPACITY"]').isVisible();
  ev.observar('rechazo', { status: r1.status(), mensajeVisibleTrasRefresco: errorVisible });
  await ev.captura('rechazo_tras_refresco');
  // 2) Reserva exitosa en otro horario: la confirmación debe sobrevivir al refresco de cupos
  await page.locator('#resHora').selectOption('16:00');
  await page.locator('#resPersonas').selectOption('2');
  refresco = page.waitForResponse((r) => r.url().includes('/api/v1/tastings/availability'));
  const res2 = page.waitForResponse((r) => r.url().endsWith('/api/v1/tastings/reservations'));
  await page.locator('#btnReservar').click();
  const r2 = await res2;
  await refresco;
  await page.waitForTimeout(300);
  const okVisible = await page.locator('#resMensaje .alert-success').isVisible();
  ev.observar('confirmacion', { status: r2.status(), mensajeVisibleTrasRefresco: okVisible });
  ev.correlacionar(r1.headers()['x-request-id']); ev.correlacionar(r2.headers()['x-request-id']);
  await ev.captura('confirmacion_tras_refresco');
  expect(r1.status()).toBe(409);
  expect(errorVisible).toBe(true);
  expect(r2.status()).toBe(201);
  expect(okVisible).toBe(true);
});
