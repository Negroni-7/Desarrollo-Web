// Cuenta de cliente: registro, inicio de sesión y perfil (auth + clients)
const { test, expect, ficha } = require('../lib/evidencia');
const ui = require('../lib/ui');
const backend = require('../lib/backend');

test('P05 Registro desde el frontend crea credencial y perfil, y deja la sesión iniciada', {
  annotation: ficha({
    flujo: 'F03', requisito: 'R03', criterio: 'CA05', escenario: 'exitoso',
    esperado: 'POST /auth/register responde 201 y POST /auth/login 200 con cookie HttpOnly; la cabecera muestra el nombre; existe 1 credencial (rol CLIENTE, hash argon2id) en vu_auth y 1 perfil en vu_clients con el mismo id; al recargar la página la sesión se mantiene.',
  }),
}, async ({ page, ev }) => {
  const email = `e2e.registro.${Date.now()}@correo.cl`;
  await ui.abrirTienda(page);
  const reg = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/register'));
  await ui.registrarUI(page, { nombre: 'Valentina Prueba', email, password: 'ClaveSegura2026' });
  const r = await reg;
  ev.observar('api.register', { status: r.status() });
  await expect(page.locator('#panelSesion')).toBeVisible();
  ev.observar('ui.nombre_cabecera', (await page.locator('#userLabel').innerText()).trim());
  await ev.captura('registro_ok');
  const cookies = await page.context().cookies();
  const sesion = cookies.find((c) => c.name === 'vu_session');
  ev.observar('cookie', sesion ? { httpOnly: sesion.httpOnly, secure: sesion.secure, sameSite: sesion.sameSite, path: sesion.path } : null);
  const cred = ev.bd('credencial', 'vu_auth', `db.credentials.findOne({email: "${email}"}, {rol: 1, estado: 1, hashArgon2id: {$regexMatch: {input: "$passwordHash", regex: /^\\$argon2id\\$/}}})`);
  const perfil = ev.bd('perfil', 'vu_clients', `db.profiles.findOne({email: "${email}"}, {nombre: 1, estado: 1})`);
  await page.reload();
  await expect(page.locator('#btnUser')).toHaveAttribute('data-sesion', 'CLIENTE');
  ev.observar('ui.sesion_tras_recarga', await page.locator('#btnUser').getAttribute('data-sesion'));
  expect(r.status()).toBe(201);
  expect(sesion.httpOnly && sesion.secure && sesion.sameSite === 'Strict' && sesion.path === '/api').toBe(true);
  expect(cred.rol).toBe('CLIENTE');
  expect(cred.hashArgon2id).toBe(true);
  expect(perfil._id).toBe(cred._id);
  expect(perfil.nombre).toBe('Valentina Prueba');
});

test('P06 Registro rechazado: menor de edad (cliente y servidor) y correo duplicado', {
  annotation: ficha({
    flujo: 'F03', requisito: 'R03, R13', criterio: 'CA06', escenario: 'rechazo',
    esperado: 'Con fecha de nacimiento de un menor el formulario no se envía (validación de interfaz) y, si se envía directo a la API, el servidor responde 422 UNDERAGE; con un correo existente la API responde 409 y la interfaz lo explica. En ningún caso se crea una credencial nueva.',
  }),
}, async ({ page, ev }) => {
  const email = `e2e.menor.${Date.now()}@correo.cl`;
  const menor = new Date(); menor.setFullYear(menor.getFullYear() - 16);
  const nacimiento = menor.toISOString().slice(0, 10);
  await ui.abrirTienda(page);
  let llamadas = 0;
  page.on('request', (rq) => { if (rq.url().endsWith('/api/v1/auth/register')) llamadas += 1; });
  await ui.registrarUI(page, { nombre: 'Menor Prueba', email, password: 'ClaveSegura2026', nacimiento });
  await expect(page.locator('#regNacimiento')).toHaveClass(/form-control/);
  const invalido = await page.locator('#regNacimiento').evaluate((el) => !el.checkValidity());
  ev.observar('ui.fecha_invalida', invalido);
  const llamadasInterfaz = llamadas;
  ev.observar('ui.solicitudes_enviadas', llamadasInterfaz);
  await ev.captura('menor_bloqueado_en_interfaz');
  // Control del servidor (la interfaz no permite enviar este caso): misma sesión del navegador
  const directo = await ui.fetchNavegador(page, 'POST', '/api/v1/auth/register',
    { nombre: 'Menor Prueba', email, password: 'ClaveSegura2026', fechaNacimiento: nacimiento, aceptaTerminos: true });
  ev.observar('api.register_menor', directo);
  ev.correlacionar(directo.requestId);
  // Correo duplicado desde la interfaz
  const existente = ui.CRED().CLIENTE.email;
  await page.locator('#regEmail').fill(existente);
  await page.locator('#regNacimiento').fill('1990-01-01');
  const dup = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/register'));
  await page.locator('#btnRegistro').click();
  const rd = await dup;
  await expect(page.locator('#regMensaje [data-error-code="EMAIL_IN_USE"]')).toBeVisible();
  ev.observar('api.register_duplicado', rd.status());
  ev.observar('ui.mensaje_duplicado', (await page.locator('#regMensaje').innerText()).trim());
  await ev.captura('correo_duplicado');
  const n = ev.bd('credenciales_menor', 'vu_auth', `db.credentials.countDocuments({email: "${email}"})`);
  const nd = ev.bd('credenciales_correo_existente', 'vu_auth', `db.credentials.countDocuments({email: "${existente}"})`);
  expect(invalido).toBe(true);
  expect(llamadasInterfaz).toBe(0); // la interfaz no envió el registro del menor
  expect(directo.status).toBe(422);
  expect(directo.data.error.code).toBe('UNDERAGE');
  expect(rd.status()).toBe(409);
  expect(n).toBe(0);
  expect(nd).toBe(1);
});

test('P07 Inicio de sesión con contraseña incorrecta se rechaza sin revelar si la cuenta existe', {
  annotation: ficha({
    flujo: 'F03', requisito: 'R03', criterio: 'CA07', escenario: 'rechazo',
    esperado: 'POST /auth/login responde 401 INVALID_CREDENTIALS tanto para un correo existente con clave errónea como para uno inexistente; la interfaz muestra "Correo o contraseña incorrectos" y no queda cookie de sesión.',
  }),
}, async ({ page, ev }) => {
  await ui.abrirTienda(page);
  const r1p = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/login'));
  await ui.loginUI(page, ui.CRED().CLIENTE.email, 'ClaveIncorrecta123');
  const r1 = await r1p;
  await expect(page.locator('#loginMensaje [data-error-code="INVALID_CREDENTIALS"]')).toBeVisible();
  const b1 = await r1.json();
  ev.observar('api.login_clave_erronea', { status: r1.status(), code: b1.error.code, message: b1.error.message });
  await ev.captura('login_rechazado');
  const r2p = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/login'));
  await ui.loginUI(page, `no.existe.${Date.now()}@correo.cl`, 'ClaveIncorrecta123', { abrir: false });
  const r2 = await r2p;
  const b2 = await r2.json();
  ev.observar('api.login_inexistente', { status: r2.status(), code: b2.error.code, message: b2.error.message });
  const cookies = (await page.context().cookies()).filter((c) => c.name === 'vu_session');
  ev.observar('cookies_sesion', cookies.length);
  expect(r1.status()).toBe(401);
  expect(r2.status()).toBe(401);
  expect(b1.error.message).toBe(b2.error.message);
  expect(cookies.length).toBe(0);
});

test('P08 Perfil: el cambio se persiste y se ve en una sesión nueva', {
  annotation: ficha({
    flujo: 'F03', requisito: 'R03', criterio: 'CA08', escenario: 'exitoso (persistencia)',
    esperado: 'PUT /clients/me responde 200; vu_clients.profiles guarda el nuevo nombre; en un contexto de navegador nuevo (otra sesión) GET /clients/me devuelve el nuevo nombre.',
  }),
}, async ({ page, ev, browser, request }) => {
  const cli = await ui.crearClienteAPI(request, 'perfil');
  await ui.abrirTienda(page);
  await ui.loginUI(page, cli.email, cli.password);
  await expect(page.locator('#panelSesion')).toBeVisible();
  const g = page.waitForResponse((r) => r.url().endsWith('/api/v1/clients/me') && r.request().method() === 'GET');
  await page.locator('#tabsSesion [data-tab="perfil"]').click();
  await g;
  await page.locator('#pfNombre').fill('Nombre Actualizado E2E');
  const put = page.waitForResponse((r) => r.url().endsWith('/api/v1/clients/me') && r.request().method() === 'PUT');
  await page.locator('#btnPerfil').click();
  const rp = await put;
  await expect(page.locator('#pfMensaje .alert-success')).toBeVisible();
  ev.observar('api.put', rp.status());
  await ev.captura('perfil_actualizado');
  const bd = ev.bd('perfil', 'vu_clients', `db.profiles.findOne({_id: "${cli.userId}"}, {nombre: 1})`);
  const ctx2 = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: backend.BASE_URL });
  const p2 = await ctx2.newPage();
  await p2.goto('/');
  const login2 = await ui.fetchNavegador(p2, 'POST', '/api/v1/auth/login', { email: cli.email, password: cli.password });
  const me2 = await ui.fetchNavegador(p2, 'GET', '/api/v1/clients/me');
  ev.observar('nueva_sesion.login', login2.status);
  ev.observar('nueva_sesion.perfil', me2);
  ev.correlacionar(me2.requestId);
  await ctx2.close();
  expect(rp.status()).toBe(200);
  expect(bd.nombre).toBe('Nombre Actualizado E2E');
  expect(me2.data.nombre).toBe('Nombre Actualizado E2E');
});
