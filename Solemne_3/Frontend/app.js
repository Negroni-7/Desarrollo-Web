/* ==========================================================================
   Viña Urbana - Frontend v2.0 (Evaluación 3: integración frontend–backend)

   Todo dato de negocio viene del backend real a través del API Gateway
   (mismo origen, /api/v1). El navegador nunca decide precios, totales,
   disponibilidad ni el estado de un pago.

   Convenciones:
   - api() agrega X-Requested-With (CSRF del gateway), envía la cookie HttpOnly
     de sesión (credentials: same-origin) y devuelve el X-Request-Id de cada
     respuesta. Ese identificador se muestra en los mensajes de error y queda en
     atributos data-request-id para correlacionar la interfaz con los logs.
   - Cada carga muestra estados de cargando / vacío / error con reintento.
   - Un 401 en una operación con sesión se trata como sesión expirada.
   ========================================================================== */
'use strict';

const API = '/api/v1';
const TIMEOUT_MS = 15000;
const CARRITO_KEY = 'vu_carrito_v2';
const CHECKOUT_KEY = 'vu_checkout_pendiente';
const REGIONES = ['Arica y Parinacota', 'Tarapacá', 'Antofagasta', 'Atacama', 'Coquimbo', 'Valparaíso', 'Metropolitana',
    "O'Higgins", 'Maule', 'Ñuble', 'Biobío', 'La Araucanía', 'Los Ríos', 'Los Lagos', 'Aysén', 'Magallanes'];
const TIPOS = {
    tinto: { etiqueta: 'Tinto', clase: 'bg-danger' },
    blanco: { etiqueta: 'Blanco', clase: 'bg-success' },
    rosado: { etiqueta: 'Rosado', clase: 'bg-warning text-dark' },
    especial: { etiqueta: 'Especial', clase: 'badge-especial-azul' },
};
const ESTADOS_PEDIDO = {
    PENDIENTE_PAGO: ['Pendiente de pago', 'bg-warning text-dark'], PAGADO: ['Pagado', 'bg-success'],
    EN_PREPARACION: ['En preparación', 'bg-info text-dark'], DESPACHADO: ['Despachado', 'bg-primary'],
    ENTREGADO: ['Entregado', 'bg-secondary'], CANCELADO: ['Cancelado', 'bg-dark'],
};

const estado = {
    usuario: null,            // { id, email, rol, nombre }
    productos: new Map(),     // id → producto (contrato S01)
    filtro: 'todos',
    paquetes: [],
    carrito: leerCarrito(),
    cotizacion: null,
};

// ---- utilidades
const $ = (sel, root = document) => root.querySelector(sel);
const clp = (n) => '$' + Number(n || 0).toLocaleString('es-CL');

function esc(texto) {
    return String(texto ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (crypto.getRandomValues(new Uint8Array(1))[0] & 15);
        return (c === 'x' ? r : (r & 3) | 8).toString(16);
    });
}

function store(tipo) {
    try { return tipo === 'session' ? window.sessionStorage : window.localStorage; } catch (e) { return null; }
}

function leerCarrito() {
    try {
        store('local')?.removeItem('carrito'); // formato v1 (identificaba por nombre): se descarta
        const data = JSON.parse(store('local')?.getItem(CARRITO_KEY) || '[]');
        return Array.isArray(data) ? data.filter((i) => i && typeof i.productoId === 'string' && i.cantidad > 0) : [];
    } catch (e) {
        return [];
    }
}

function guardarCarrito() {
    try { store('local')?.setItem(CARRITO_KEY, JSON.stringify(estado.carrito)); } catch (e) { /* sin almacenamiento */ }
}

function fechaLocal(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' });
}

function hoyMas(dias) {
    const d = new Date();
    d.setDate(d.getDate() + dias);
    return d.toISOString().slice(0, 10);
}

// ---- cliente HTTP
class ErrorRed extends Error {
    constructor(motivo) { super(motivo); this.motivo = motivo; }
}

// Llama al API Gateway: devuelve { ok, status, data, requestId } o lanza ErrorRed si no hay respuesta.
async function api(metodo, ruta, cuerpo, { headers = {}, sesion = false, timeout = TIMEOUT_MS } = {}) {
    const h = { Accept: 'application/json', ...headers };
    if (metodo !== 'GET') h['X-Requested-With'] = 'XMLHttpRequest';
    if (cuerpo !== undefined) h['Content-Type'] = 'application/json';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    let resp;
    try {
        resp = await fetch(API + ruta, {
            method: metodo, headers: h, credentials: 'same-origin', signal: ctrl.signal,
            body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined,
        });
    } catch (e) {
        throw new ErrorRed(e.name === 'AbortError' ? 'timeout' : 'sin-conexion');
    } finally {
        clearTimeout(timer);
    }
    let data = null;
    try { data = await resp.json(); } catch (e) { data = null; }
    const resultado = { ok: resp.ok, status: resp.status, data, requestId: resp.headers.get('X-Request-Id') || data?.error?.requestId || '' };
    if (resp.status === 401 && sesion) sesionExpirada();
    return resultado;
}

function mensajeError(r) {
    if (r instanceof ErrorRed) {
        return r.motivo === 'timeout'
            ? 'El servidor tardó demasiado en responder. Revisa tu conexión e inténtalo de nuevo.'
            : 'No pudimos conectarnos con la tienda. Revisa tu conexión e inténtalo de nuevo.';
    }
    const code = r.data?.error?.code;
    const porCodigo = {
        CSRF_CHECK_FAILED: 'La solicitud fue rechazada por seguridad. Recarga la página.',
        RATE_LIMITED: 'Hiciste demasiadas solicitudes seguidas. Espera un minuto e inténtalo otra vez.',
        UNAUTHENTICATED: 'Tu sesión expiró o no has iniciado sesión.',
        FORBIDDEN: 'Tu cuenta no tiene permiso para esta operación.',
        DEPENDENCY_UNAVAILABLE: 'Un servicio de la tienda no está disponible en este momento. Inténtalo en unos minutos.',
        AUTH_UNAVAILABLE: 'El servicio de autenticación no está disponible. Inténtalo en unos minutos.',
        UPSTREAM_TIMEOUT: 'El servicio tardó demasiado en responder. Inténtalo de nuevo.',
        SECRETS_UNAVAILABLE: 'La tienda no está disponible temporalmente. Inténtalo en unos minutos.',
        VALIDATION_ERROR: 'Revisa los datos ingresados.',
    };
    let msg = porCodigo[code] || r.data?.error?.message || `Error inesperado (HTTP ${r.status}).`;
    const detalles = r.data?.error?.details;
    if (code === 'VALIDATION_ERROR' && Array.isArray(detalles) && detalles.length) {
        msg += ' ' + detalles.map((d) => `${d.field || d.campo || ''}: ${d.message || d.mensaje || ''}`.trim()).join('; ');
    }
    return msg;
}

function htmlError(r, accionReintento) {
    const id = r && !(r instanceof ErrorRed) ? r.requestId : '';
    return `<div class="alert alert-danger mb-0" role="alert" data-error-code="${esc(r?.data?.error?.code || (r?.motivo || ''))}" data-request-id="${esc(id)}">
        <i class="bi bi-exclamation-octagon me-2"></i>${esc(mensajeError(r))}
        ${id ? `<div class="small text-muted mt-1">Código de seguimiento: <code>${esc(id)}</code></div>` : ''}
        ${accionReintento ? `<button class="btn btn-sm btn-outline-danger mt-2" data-action="${accionReintento}">Reintentar</button>` : ''}
    </div>`;
}

function htmlCargando(texto) {
    return `<div class="text-muted"><span class="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>${esc(texto)}</div>`;
}

function aviso(texto, tipo = 'success', requestId = '') {
    const area = $('#toastArea');
    const div = document.createElement('div');
    div.className = `alert alert-${tipo} aviso alert-dismissible fade show`;
    div.setAttribute('role', tipo === 'danger' ? 'alert' : 'status');
    if (requestId) div.dataset.requestId = requestId;
    div.innerHTML = `${esc(texto)}<button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Cerrar"></button>`;
    area.appendChild(div);
    // Máximo 2 avisos a la vez (en móvil tapaban el checkout).
    while (area.children.length > 2) area.firstElementChild.remove();
    setTimeout(() => div.remove(), 4000);
}

function ocupado(boton, si, texto) {
    if (!boton) return;
    if (si) {
        boton.dataset.textoOriginal = boton.innerHTML;
        boton.disabled = true;
        boton.innerHTML = `<span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>${esc(texto || 'Procesando...')}`;
    } else {
        boton.disabled = false;
        if (boton.dataset.textoOriginal) boton.innerHTML = boton.dataset.textoOriginal;
    }
}

function modal(id) {
    return bootstrap.Modal.getOrCreateInstance(document.getElementById(id));
}

// ---- verificación de edad
function iniciarEdad() {
    if (store('session')?.getItem('vu_edad') === 'ok') return;
    // Si se confirma durante la animación de entrada, se cierra al terminar (Bootstrap ignora hide()).
    document.getElementById('ageModal').addEventListener('shown.bs.modal', () => {
        if (edadConfirmada) modal('ageModal').hide();
    });
    modal('ageModal').show();
}

let edadConfirmada = false;
function confirmarEdad() {
    edadConfirmada = true;
    store('session')?.setItem('vu_edad', 'ok');
    modal('ageModal').hide();
}

// ---- catálogo
async function cargarCatalogo() {
    const grid = $('#catalogoGrid');
    const est = $('#catalogoEstado');
    grid.dataset.estado = 'cargando';
    grid.innerHTML = '';
    est.innerHTML = htmlCargando('Cargando catálogo...');
    const ruta = estado.filtro === 'todos' ? '/products' : `/products?tipo=${encodeURIComponent(estado.filtro)}`;
    let r;
    try {
        r = await api('GET', ruta);
    } catch (e) {
        r = e;
    }
    if (r instanceof ErrorRed || !r.ok) {
        grid.dataset.estado = 'error';
        est.innerHTML = htmlError(r, 'recargar-catalogo');
        return;
    }
    const items = r.data.items || [];
    items.forEach((p) => estado.productos.set(p.id, p));
    grid.dataset.requestId = r.requestId;
    if (!items.length) {
        grid.dataset.estado = 'vacio';
        est.innerHTML = '<div class="text-muted"><i class="bi bi-inbox me-2"></i>No hay vinos para este filtro.</div>';
        return;
    }
    est.innerHTML = '';
    grid.dataset.estado = 'ok';
    grid.innerHTML = items.map(tarjetaVino).join('');
    actualizarCarrito(); // los nombres y precios del carrito salen del catálogo oficial
}

function tarjetaVino(p) {
    const t = TIPOS[p.tipo] || { etiqueta: p.tipo, clase: 'bg-secondary' };
    return `<div class="col-lg-4 col-md-6 wine-card" data-tipo="${esc(p.tipo)}" data-producto-id="${esc(p.id)}">
        <div class="card h-100">
            <img src="${esc(p.imagen)}" class="card-img-top" alt="${esc(p.nombre)}" loading="lazy">
            <div class="card-body d-flex flex-column">
                <span class="badge ${t.clase} mb-2 align-self-start">${esc(t.etiqueta)}</span>
                <h5 class="card-title">${esc(p.nombre)}</h5>
                <p class="card-text text-muted">${esc(p.vina)} - ${esc(p.volumenMl)}ml - ${esc(String(p.gradoAlcohol).replace('.', ','))}%</p>
                <p class="fw-bold fs-4 precio txt-acento" data-precio="${esc(p.precio)}">${clp(p.precio)}</p>
                <button class="btn btn-acento w-100 mt-auto" data-action="agregar" data-id="${esc(p.id)}" ${p.disponible ? '' : 'disabled'}>
                    ${p.disponible ? 'Agregar al Carrito' : 'Sin stock'}
                </button>
            </div>
        </div>
    </div>`;
}

function filtrar(tipo) {
    estado.filtro = tipo;
    document.querySelectorAll('.filter-btn').forEach((b) => {
        const activo = b.dataset.filter === tipo;
        b.classList.toggle('active', activo);
        b.classList.toggle('btn-acento', activo);
        b.classList.toggle('btn-outline-secondary', !activo);
    });
    cargarCatalogo();
}

async function cargarRecomendados() {
    const track = $('#carouselTrack');
    const est = $('#recomendadosEstado');
    est.innerHTML = htmlCargando('Cargando recomendaciones...');
    let r;
    try { r = await api('GET', '/products?recomendado=true'); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) {
        est.innerHTML = htmlError(r, 'recargar-recomendados');
        return;
    }
    const items = r.data.items || [];
    est.innerHTML = items.length ? '' : '<div class="text-muted">Pronto tendremos recomendaciones para ti.</div>';
    track.innerHTML = items.map((p) => {
        const t = TIPOS[p.tipo] || { etiqueta: p.tipo, clase: 'bg-secondary' };
        return `<div class="carousel-card"><div class="card h-100">
            <img src="${esc(p.imagen)}" class="card-img-top" alt="${esc(p.nombre)}" loading="lazy">
            <div class="card-body">
                <span class="badge ${t.clase} mb-2">${esc(t.etiqueta)}</span>
                <h5 class="card-title">${esc(p.nombre)}</h5>
                <p class="card-text text-muted">${esc(p.vina)} - ${esc(p.volumenMl)}ml - ${esc(String(p.gradoAlcohol).replace('.', ','))}%</p>
                <p class="fw-bold txt-acento">${clp(p.precio)}</p>
                <button class="btn btn-sm btn-acento" data-action="agregar" data-id="${esc(p.id)}" ${p.disponible ? '' : 'disabled'}>Agregar</button>
            </div></div></div>`;
    }).join('');
    items.forEach((p) => estado.productos.set(p.id, p));
}

let carouselPosition = 0;
function moverCarrusel(direccion) {
    const track = $('#carouselTrack');
    const cards = track.querySelectorAll('.carousel-card');
    if (!cards.length) return;
    const cardWidth = cards[0].offsetWidth + 20;
    const visibles = Math.max(1, Math.floor(track.parentElement.offsetWidth / cardWidth));
    const max = Math.max(0, cards.length - visibles);
    carouselPosition = Math.min(max, Math.max(0, carouselPosition + direccion));
    track.style.transform = `translateX(-${carouselPosition * cardWidth}px)`;
}

// ---- carrito
function agregarAlCarrito(id) {
    const p = estado.productos.get(id);
    if (!p) return;
    const item = estado.carrito.find((i) => i.productoId === id);
    if (item) {
        if (item.cantidad >= 24) { aviso('Máximo 24 unidades por producto.', 'warning'); return; }
        item.cantidad++;
    } else {
        estado.carrito.push({ productoId: id, cantidad: 1 });
    }
    guardarCarrito();
    actualizarCarrito();
    aviso(`${p.nombre} agregado al carrito`);
}

function cambiarCantidad(id, delta) {
    const item = estado.carrito.find((i) => i.productoId === id);
    if (!item) return;
    item.cantidad = Math.min(24, item.cantidad + delta);
    if (item.cantidad <= 0) estado.carrito = estado.carrito.filter((i) => i.productoId !== id);
    guardarCarrito();
    actualizarCarrito();
    if ($('#cartSidebar').classList.contains('open')) cotizarCarrito();
}

function eliminarDelCarrito(id) {
    estado.carrito = estado.carrito.filter((i) => i.productoId !== id);
    guardarCarrito();
    actualizarCarrito();
    if ($('#cartSidebar').classList.contains('open')) cotizarCarrito();
}

function vaciarCarrito() {
    estado.carrito = [];
    estado.cotizacion = null;
    guardarCarrito();
    actualizarCarrito();
}

function actualizarCarrito() {
    const count = estado.carrito.reduce((s, i) => s + i.cantidad, 0);
    $('#cartCount').textContent = count;
    const cont = $('#cartItems');
    if (!estado.carrito.length) {
        cont.innerHTML = `<div class="text-center py-5">
            <i class="bi bi-cart-x display-1 text-muted"></i>
            <h5 class="mt-3 text-muted">Tu carrito está vacío</h5>
            <p class="text-muted">Explora nuestro catálogo para encontrar vinos increíbles</p></div>`;
        $('#cartSubtotal').textContent = clp(0);
        $('#cartTotal').textContent = clp(0);
        $('#cartFuente').textContent = '';
        $('#cartAviso').innerHTML = '';
        $('#btnCheckout').disabled = true;
        return;
    }
    $('#btnCheckout').disabled = false;
    const cot = estado.cotizacion;
    cont.innerHTML = estado.carrito.map((i) => {
        const p = estado.productos.get(i.productoId) || {};
        const linea = cot?.items?.find((l) => l.productoId === i.productoId);
        const precio = linea ? linea.precioUnitario : p.precio;
        const sinStock = cot?.noDisponibles?.includes(i.productoId);
        return `<div class="d-flex gap-3 mb-3 p-2 border-bottom cart-item" data-producto-id="${esc(i.productoId)}">
            <img src="${esc(p.imagen || linea?.imagen || '')}" alt="${esc(p.nombre || i.productoId)}" class="cart-thumb">
            <div class="flex-grow-1">
                <h6 class="mb-1 small">${esc(p.nombre || linea?.nombre || i.productoId)}</h6>
                <p class="mb-1 fw-bold txt-acento">${precio != null ? clp(precio) : '—'}</p>
                ${sinStock ? '<p class="mb-1 small text-danger">No disponible: quítalo para continuar</p>' : ''}
                <div class="d-flex align-items-center gap-2">
                    <button class="btn btn-sm btn-outline-secondary btn-cantidad" data-action="cantidad" data-id="${esc(i.productoId)}" data-delta="-1" aria-label="Quitar uno">-</button>
                    <span class="fw-bold cantidad">${i.cantidad}</span>
                    <button class="btn btn-sm btn-outline-secondary btn-cantidad" data-action="cantidad" data-id="${esc(i.productoId)}" data-delta="1" aria-label="Agregar uno">+</button>
                    <button class="btn btn-sm text-danger ms-auto" data-action="eliminar" data-id="${esc(i.productoId)}" aria-label="Eliminar"><i class="bi bi-trash"></i></button>
                </div>
            </div>
        </div>`;
    }).join('');
    if (cot) {
        $('#cartSubtotal').textContent = clp(cot.subtotal);
        $('#cartTotal').textContent = clp(cot.total);
        $('#cartFuente').textContent = 'Precios confirmados por la tienda. El despacho se calcula en el checkout.';
    } else {
        const estimado = estado.carrito.reduce((s, i) => s + (estado.productos.get(i.productoId)?.precio || 0) * i.cantidad, 0);
        $('#cartSubtotal').textContent = clp(estimado);
        $('#cartTotal').textContent = clp(estimado);
        $('#cartFuente').textContent = 'Total estimado: se confirmará con la tienda.';
    }
}

async function cotizarCarrito(destino) {
    if (!estado.carrito.length) { estado.cotizacion = null; actualizarCarrito(); return null; }
    const cuerpo = { items: estado.carrito.map((i) => ({ productoId: i.productoId, cantidad: i.cantidad })) };
    if (destino) cuerpo.destino = destino;
    let r;
    try { r = await api('POST', '/orders/quote', cuerpo); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) {
        estado.cotizacion = null;
        $('#cartAviso').innerHTML = htmlError(r);
        actualizarCarrito();
        return { error: r };
    }
    estado.cotizacion = r.data;
    $('#cartAviso').innerHTML = r.data.noDisponibles?.length
        ? '<div class="alert alert-warning py-2 mb-0">Algunos productos ya no están disponibles.</div>' : '';
    actualizarCarrito();
    return r;
}

function abrirCarrito() {
    $('#cartSidebar').classList.add('open');
    $('#cartOverlay').classList.add('show');
    document.body.style.overflow = 'hidden';
    actualizarCarrito();
    cotizarCarrito();
}

function cerrarCarrito() {
    $('#cartSidebar').classList.remove('open');
    $('#cartOverlay').classList.remove('show');
    document.body.style.overflow = '';
}

// ---- cuenta
async function cargarSesion() {
    let r;
    try { r = await api('GET', '/auth/session'); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) {
        establecerUsuario(null);
        return;
    }
    await establecerUsuario({ id: r.data.userId, email: r.data.email, rol: r.data.rol });
}

async function establecerUsuario(u) {
    estado.usuario = u;
    if (u && u.rol === 'CLIENTE' && !u.nombre) {
        try {
            const p = await api('GET', '/clients/me', undefined, { sesion: true });
            if (p.ok) u.nombre = p.data.nombre;
        } catch (e) { /* el nombre es opcional en la cabecera */ }
    }
    const label = $('#userLabel');
    label.textContent = u ? (u.nombre || u.email).split(' ')[0] : '';
    $('#btnUser').dataset.sesion = u ? u.rol : 'anonimo';
    $('#panelAnonimo').classList.toggle('d-none', !!u);
    $('#panelSesion').classList.toggle('d-none', !u);
    if (u) {
        $('#sesionNombre').textContent = u.nombre || u.email;
        $('#sesionEmail').textContent = u.email;
        $('#sesionRol').textContent = u.rol;
        prellenarFormularios();
        construirTabsSesion();
    }
}

function sesionExpirada() {
    if (!estado.usuario) return;
    establecerUsuario(null);
    aviso('Tu sesión expiró. Inicia sesión nuevamente para continuar.', 'warning');
    $('#loginAviso').innerHTML = '<div class="alert alert-warning py-2" data-sesion-expirada="1">Tu sesión expiró. Vuelve a iniciar sesión.</div>';
}

function prellenarFormularios() {
    const u = estado.usuario;
    if (!u) return;
    if (!$('#resNombre').value && u.nombre) $('#resNombre').value = u.nombre;
    if (!$('#resEmail').value) $('#resEmail').value = u.email;
    if (!$('#chNombre').value && u.nombre) $('#chNombre').value = u.nombre;
}

function mostrarTab(tab) {
    $('#tabBtnLogin').classList.toggle('active', tab === 'login');
    $('#tabBtnRegister').classList.toggle('active', tab !== 'login');
    $('#tabLogin').classList.toggle('d-none', tab !== 'login');
    $('#tabRegister').classList.toggle('d-none', tab === 'login');
}

function abrirUsuario(pestana) {
    if (estado.usuario && pestana) mostrarPestanaSesion(pestana);
    else if (estado.usuario) mostrarPestanaSesion(document.querySelector('#tabsSesion .nav-link.active')?.dataset.tab || primeraPestana());
    modal('userModal').show();
}

function validar(form, extra) {
    form.classList.add('was-validated');
    if (extra) extra();
    return form.checkValidity();
}

async function login(ev) {
    ev.preventDefault();
    const form = ev.target;
    const msg = $('#loginMensaje');
    msg.innerHTML = '';
    if (!validar(form)) return;
    const btn = $('#btnLogin');
    ocupado(btn, true, 'Ingresando...');
    let r;
    try {
        r = await api('POST', '/auth/login', { email: form.email.value.trim(), password: form.password.value });
    } catch (e) { r = e; }
    ocupado(btn, false);
    if (r instanceof ErrorRed || !r.ok) {
        msg.innerHTML = r.status === 401
            ? `<div class="alert alert-danger" data-error-code="INVALID_CREDENTIALS" data-request-id="${esc(r.requestId)}">Correo o contraseña incorrectos.</div>`
            : htmlError(r);
        return;
    }
    form.reset();
    form.classList.remove('was-validated');
    $('#loginAviso').innerHTML = '';
    await establecerUsuario({ ...r.data.user });
    aviso(`Bienvenido/a, ${estado.usuario.nombre || estado.usuario.email}`, 'success', r.requestId);
    mostrarPestanaSesion(primeraPestana());
    const pendiente = store('session')?.getItem('vu_despues_login');
    if (pendiente) {
        store('session')?.removeItem('vu_despues_login');
        if (pendiente === 'checkout') { modal('userModal').hide(); abrirCheckout(); }
        if (pendiente === 'reserva') { modal('userModal').hide(); document.getElementById('formulario-reserva').scrollIntoView(); }
    }
}

function edad(fechaIso) {
    const n = new Date(fechaIso + 'T00:00:00');
    const h = new Date();
    let e = h.getFullYear() - n.getFullYear();
    if (h.getMonth() < n.getMonth() || (h.getMonth() === n.getMonth() && h.getDate() < n.getDate())) e--;
    return e;
}

async function registrar(ev) {
    ev.preventDefault();
    const form = ev.target;
    const msg = $('#regMensaje');
    msg.innerHTML = '';
    const ok = validar(form, () => {
        const pass = form.password.value;
        form.password.setCustomValidity(pass.length >= 8 && /[A-Za-z]/.test(pass) && /\d/.test(pass) ? '' : 'débil');
        const f = form.fechaNacimiento.value;
        form.fechaNacimiento.setCustomValidity(f && edad(f) >= 18 ? '' : 'menor');
    });
    if (!ok) return;
    const cuerpo = {
        nombre: form.nombre.value.trim(), email: form.email.value.trim(), password: form.password.value,
        fechaNacimiento: form.fechaNacimiento.value, aceptaTerminos: form.aceptaTerminos.checked,
    };
    if (form.telefono.value.trim()) cuerpo.telefono = form.telefono.value.trim();
    const btn = $('#btnRegistro');
    ocupado(btn, true, 'Creando cuenta...');
    let r;
    try { r = await api('POST', '/auth/register', cuerpo); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) {
        ocupado(btn, false);
        msg.innerHTML = r.status === 409
            ? `<div class="alert alert-warning" data-error-code="EMAIL_IN_USE" data-request-id="${esc(r.requestId)}">Ya existe una cuenta con ese correo. Inicia sesión.</div>`
            : htmlError(r);
        return;
    }
    // Registro exitoso: se inicia sesión con las mismas credenciales.
    let l;
    try { l = await api('POST', '/auth/login', { email: cuerpo.email, password: cuerpo.password }); } catch (e) { l = e; }
    ocupado(btn, false);
    form.reset();
    form.classList.remove('was-validated');
    if (l instanceof ErrorRed || !l.ok) {
        mostrarTab('login');
        $('#loginAviso').innerHTML = '<div class="alert alert-success py-2">Cuenta creada. Inicia sesión para continuar.</div>';
        return;
    }
    await establecerUsuario({ ...l.data.user, nombre: cuerpo.nombre });
    aviso('¡Cuenta creada! Ya puedes comprar y reservar.', 'success', r.requestId);
    mostrarPestanaSesion(primeraPestana());
}

async function logout() {
    const btn = $('#btnLogout');
    ocupado(btn, true, 'Cerrando...');
    let r;
    try { r = await api('POST', '/auth/logout'); } catch (e) { r = e; }
    ocupado(btn, false);
    if (r instanceof ErrorRed || (!r.ok && r.status !== 401)) {
        aviso(mensajeError(r), 'danger', r.requestId);
        return;
    }
    await establecerUsuario(null);
    mostrarTab('login');
    aviso('Sesión cerrada.', 'info', r.requestId);
}

// ---- panel de sesión (pestañas por rol)
function pestanasPorRol(rol) {
    if (rol === 'ADMIN') return [['panel', 'Panel de ventas'], ['admin-pedidos', 'Pedidos'], ['admin-reservas', 'Reservas'], ['admin-mensajes', 'Mensajes']];
    if (rol === 'SOMMELIER') return [['admin-reservas', 'Reservas']];
    return [['pedidos', 'Mis pedidos'], ['reservas', 'Mis reservas'], ['perfil', 'Mi perfil']];
}

function primeraPestana() {
    return pestanasPorRol(estado.usuario?.rol)[0][0];
}

function construirTabsSesion() {
    const tabs = pestanasPorRol(estado.usuario.rol);
    $('#tabsSesion').innerHTML = tabs.map(([id, txt], i) =>
        `<li class="nav-item"><button class="nav-link ${i === 0 ? 'active' : ''}" data-action="tab-sesion" data-tab="${id}">${txt}</button></li>`).join('');
    $('#contenidoSesion').innerHTML = '';
}

function mostrarPestanaSesion(tab) {
    if (!estado.usuario) return;
    document.querySelectorAll('#tabsSesion .nav-link').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    const acciones = {
        pedidos: cargarMisPedidos, reservas: cargarMisReservas, perfil: cargarPerfil,
        panel: cargarPanelVentas, 'admin-pedidos': cargarPedidosAdmin, 'admin-reservas': cargarReservasStaff,
        'admin-mensajes': cargarMensajesAdmin,
    };
    (acciones[tab] || (() => {}))();
}

// ---- GraphQL
async function graphql(query, variables) {
    return api('POST', '/graphql', { query, variables }, { sesion: true });
}

const Q_MIS_PEDIDOS = `query MisPedidos($pagina: Int) {
  misPedidos(pagina: $pagina, tamano: 5) {
    total pagina
    items {
      id numero estado creadoEn venceEn subtotal despacho total
      items { productoId nombre cantidad precioUnitario subtotal }
      pago { id estado monto boleta { folio neto iva total } }
    }
  }
}`;

let paginaPedidos = 1;
async function cargarMisPedidos(pagina) {
    if (typeof pagina === 'number') paginaPedidos = pagina;
    const cont = $('#contenidoSesion');
    cont.innerHTML = htmlCargando('Cargando tus pedidos...');
    let r;
    try { r = await graphql(Q_MIS_PEDIDOS, { pagina: paginaPedidos }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok || (!r.data?.data?.misPedidos && r.data?.errors)) {
        if (!(r instanceof ErrorRed) && r.ok && r.data?.errors) {
            cont.innerHTML = htmlErrorGraphql(r, 'recargar-pedidos');
        } else {
            cont.innerHTML = htmlError(r, 'recargar-pedidos');
        }
        return;
    }
    const pag = r.data.data.misPedidos;
    const parcial = (r.data.errors || []).filter((e) => e.extensions?.code === 'DEPENDENCY_UNAVAILABLE' || e.extensions?.code === 'DEPENDENCY_ERROR');
    const servicios = [...new Set(parcial.map((e) => e.extensions?.service).filter(Boolean))];
    let html = `<div data-lista="pedidos" data-request-id="${esc(r.requestId)}" data-total="${pag.total}" data-parcial="${parcial.length ? '1' : '0'}">`;
    if (parcial.length) {
        html += `<div class="alert alert-warning py-2" data-aviso-parcial="${esc(servicios.join(','))}">
            <i class="bi bi-exclamation-triangle me-2"></i>Información incompleta: el estado del pago no está disponible en este momento
            (${esc(servicios.join(', ') || 'servicio')}). Los datos del pedido sí están actualizados. Código: <code>${esc(r.requestId)}</code>
            <button class="btn btn-sm btn-outline-dark ms-2" data-action="recargar-pedidos">Reintentar</button></div>`;
    }
    if (!pag.items.length) {
        html += '<div class="text-muted text-center py-4"><i class="bi bi-bag me-2"></i>Aún no tienes pedidos.</div></div>';
        cont.innerHTML = html;
        return;
    }
    html += pag.items.map((o) => tarjetaPedido(o, parcial.length > 0)).join('');
    const paginas = Math.ceil(pag.total / 5);
    if (paginas > 1) {
        html += `<nav class="d-flex justify-content-between align-items-center"><button class="btn btn-sm btn-outline-secondary" data-action="pagina-pedidos" data-pagina="${pag.pagina - 1}" ${pag.pagina <= 1 ? 'disabled' : ''}>Anterior</button>
            <span class="small">Página ${pag.pagina} de ${paginas}</span>
            <button class="btn btn-sm btn-outline-secondary" data-action="pagina-pedidos" data-pagina="${pag.pagina + 1}" ${pag.pagina >= paginas ? 'disabled' : ''}>Siguiente</button></nav>`;
    }
    cont.innerHTML = html + '</div>';
}

function htmlErrorGraphql(r, accion) {
    const e = r.data.errors[0] || {};
    return `<div class="alert alert-danger" data-error-code="${esc(e.extensions?.code || '')}" data-request-id="${esc(r.requestId)}">
        ${esc(e.message || 'No fue posible obtener la información.')}
        <div class="small text-muted mt-1">Código de seguimiento: <code>${esc(r.requestId)}</code></div>
        ${accion ? `<button class="btn btn-sm btn-outline-danger mt-2" data-action="${accion}">Reintentar</button>` : ''}</div>`;
}

function tarjetaPedido(o, pagoDesconocido) {
    const [txt, clase] = ESTADOS_PEDIDO[o.estado] || [o.estado, 'bg-secondary'];
    let pago;
    if (o.pago) {
        pago = `<div class="small">Pago: <strong data-pago-estado="${esc(o.pago.estado)}">${esc(o.pago.estado)}</strong>${o.pago.boleta
            ? ` · Boleta folio <strong data-folio="${esc(o.pago.boleta.folio)}">${esc(o.pago.boleta.folio)}</strong> (neto ${clp(o.pago.boleta.neto)}, IVA ${clp(o.pago.boleta.iva)})` : ''}</div>`;
    } else if (pagoDesconocido) {
        pago = '<div class="small text-warning" data-pago-estado="DESCONOCIDO">Pago: información no disponible</div>';
    } else {
        pago = '<div class="small text-muted" data-pago-estado="SIN_PAGO">Pago: no iniciado</div>';
    }
    const acciones = o.estado === 'PENDIENTE_PAGO'
        ? `<div class="mt-2 d-flex gap-2 flex-wrap">
            <button class="btn btn-sm btn-acento" data-action="pagar-pedido" data-id="${esc(o.id)}">Pagar</button>
            <button class="btn btn-sm btn-outline-danger" data-action="anular-pedido" data-id="${esc(o.id)}">Anular</button>
            ${o.venceEn ? `<span class="small text-muted align-self-center">Paga antes de ${esc(fechaLocal(o.venceEn))}</span>` : ''}</div>` : '';
    return `<div class="pedido-card" data-pedido-id="${esc(o.id)}" data-numero="${esc(o.numero)}" data-estado="${esc(o.estado)}">
        <div class="d-flex justify-content-between flex-wrap gap-2">
            <strong>Pedido #${esc(o.numero)}</strong>
            <span class="badge ${clase}">${esc(txt)}</span>
        </div>
        <div class="small text-muted">${esc(fechaLocal(o.creadoEn))}</div>
        <ul class="small mb-1 ps-3">${o.items.map((i) => `<li>${esc(i.cantidad)} × ${esc(i.nombre)} — ${clp(i.subtotal)}</li>`).join('')}</ul>
        <div class="small">Subtotal ${clp(o.subtotal)} · Despacho ${clp(o.despacho)} · <strong>Total <span data-total-pedido="${esc(o.total)}">${clp(o.total)}</span></strong></div>
        ${pago}${acciones}
    </div>`;
}

async function anularPedido(id, btn) {
    ocupado(btn, true, 'Anulando...');
    let r;
    try { r = await api('POST', `/orders/${encodeURIComponent(id)}/cancel`, undefined, { sesion: true }); } catch (e) { r = e; }
    ocupado(btn, false);
    if (r instanceof ErrorRed || !r.ok) { aviso(mensajeError(r), 'danger', r.requestId); return; }
    aviso(`Pedido #${r.data.numero} anulado. El stock fue liberado.`, 'info', r.requestId);
    cargarMisPedidos();
}

// ---- checkout
function leerEntrega() {
    const f = $('#formCheckout');
    const e = {
        nombreReceptor: f.nombreReceptor.value.trim(), calle: f.calle.value.trim(), numero: f.numero.value.trim(),
        comuna: f.comuna.value.trim(), region: f.region.value, telefono: f.telefono.value.trim(),
    };
    if (f.depto.value.trim()) e.depto = f.depto.value.trim();
    if (f.indicaciones.value.trim()) e.indicaciones = f.indicaciones.value.trim();
    return e;
}

function abrirCheckout() {
    if (!estado.carrito.length) { aviso('Tu carrito está vacío.', 'warning'); return; }
    cerrarCarrito();
    if (!estado.usuario) {
        store('session')?.setItem('vu_despues_login', 'checkout');
        mostrarTab('login');
        $('#loginAviso').innerHTML = '<div class="alert alert-info py-2">Inicia sesión o crea una cuenta para finalizar tu compra.</div>';
        modal('userModal').show();
        return;
    }
    if (estado.usuario.rol !== 'CLIENTE') {
        aviso('Sólo las cuentas de cliente pueden comprar.', 'warning');
        return;
    }
    prellenarFormularios();
    $('#checkoutMensaje').innerHTML = '';
    modal('checkoutModal').show();
    recotizarCheckout();
}

async function recotizarCheckout() {
    const caja = $('#checkoutResumen');
    const f = $('#formCheckout');
    const destino = f.comuna.value.trim().length >= 2 && f.region.value ? { comuna: f.comuna.value.trim(), region: f.region.value } : null;
    caja.innerHTML = htmlCargando('Calculando con la tienda...');
    const r = await cotizarCarrito(destino || undefined);
    if (!r || r.error) { caja.innerHTML = r ? htmlError(r.error, 'recotizar') : ''; return; }
    const c = r.data;
    caja.dataset.requestId = r.requestId;
    caja.innerHTML = `<ul class="list-unstyled mb-2 small">${c.items.map((l) =>
        `<li class="d-flex justify-content-between"><span>${esc(l.cantidad)} × ${esc(l.nombre)}${l.disponible ? '' : ' <span class="text-danger">(sin stock)</span>'}</span><span>${clp(l.subtotal)}</span></li>`).join('')}</ul>
        <div class="d-flex justify-content-between"><span>Subtotal</span><strong id="ckSubtotal">${clp(c.subtotal)}</strong></div>
        <div class="d-flex justify-content-between"><span>Despacho</span><strong id="ckDespacho">${c.despacho == null ? 'Ingresa comuna y región' : (c.despacho === 0 ? 'Gratis' : clp(c.despacho))}</strong></div>
        <div class="d-flex justify-content-between fs-5"><span>Total</span><strong class="txt-acento" id="ckTotal" data-total="${c.total}">${clp(c.total)}</strong></div>
        ${c.subtotal < c.envioGratisDesde ? `<div class="small text-muted">Despacho gratis en Providencia sobre ${clp(c.envioGratisDesde)}.</div>` : ''}`;
}

// Si la sesión vence con el checkout abierto, pide iniciar sesión y luego vuelve al checkout.
function volverALoginDesdeCheckout() {
    store('session')?.setItem('vu_despues_login', 'checkout');
    const abrirLogin = () => {
        mostrarTab('login');
        $('#loginAviso').innerHTML = '<div class="alert alert-warning py-2" data-sesion-expirada="1">Tu sesión expiró. Vuelve a iniciar sesión y continuarás con tu compra.</div>';
        modal('userModal').show();
    };
    const ck = document.getElementById('checkoutModal');
    if (ck.classList.contains('show')) {
        ck.addEventListener('hidden.bs.modal', abrirLogin, { once: true }); // Bootstrap no abre un modal mientras otro se cierra
        modal('checkoutModal').hide();
    } else {
        abrirLogin();
    }
}

async function confirmarPedido() {
    const form = $('#formCheckout');
    const msg = $('#checkoutMensaje');
    msg.innerHTML = '';
    if (!validar(form)) { msg.innerHTML = '<div class="alert alert-warning py-2">Completa los datos de entrega marcados.</div>'; return; }
    const btn = $('#btnPagar');
    ocupado(btn, true, 'Creando pedido...');
    // Misma Idempotency-Key en reintentos: el backend no duplica el pedido.
    const items = estado.carrito.map((i) => ({ productoId: i.productoId, cantidad: i.cantidad }));
    const firma = JSON.stringify(items);
    let pendiente = null;
    try { pendiente = JSON.parse(store('session')?.getItem(CHECKOUT_KEY) || 'null'); } catch (e) { pendiente = null; }
    if (!pendiente || pendiente.firma !== firma) {
        pendiente = { clave: uuid(), firma };
        try { store('session')?.setItem(CHECKOUT_KEY, JSON.stringify(pendiente)); } catch (e) { /* sin almacenamiento */ }
    }
    let r;
    try {
        r = await api('POST', '/orders', { items, entrega: leerEntrega() }, { sesion: true, headers: { 'Idempotency-Key': pendiente.clave } });
    } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) {
        ocupado(btn, false);
        if (r.status === 401) { volverALoginDesdeCheckout(); return; }
        msg.innerHTML = htmlError(r);
        if (r.status === 409) recotizarCheckout();
        return;
    }
    const pedido = r.data;
    msg.innerHTML = `<div class="alert alert-success py-2" data-pedido-id="${esc(pedido.id)}" data-request-id="${esc(r.requestId)}">
        Pedido #${esc(pedido.numero)} creado por ${clp(pedido.total)}${r.status === 200 ? ' (recuperado, no se duplicó)' : ''}. Redirigiendo al pago...</div>`;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Conectando con el proveedor de pagos...';
    await iniciarPago(pedido.id, msg, btn);
}

async function iniciarPago(pedidoId, msgEl, btn) {
    let p;
    try { p = await api('POST', '/payments', { pedidoId }, { sesion: true }); } catch (e) { p = e; }
    if (p instanceof ErrorRed || !p.ok) {
        ocupado(btn, false);
        if (p.status === 401 && msgEl) { volverALoginDesdeCheckout(); return; }
        const html = htmlError(p) + '<div class="small mt-2">Tu pedido quedó pendiente de pago: puedes pagarlo desde "Mis pedidos" (15 minutos).</div>';
        if (msgEl) msgEl.insertAdjacentHTML('beforeend', html); else aviso(mensajeError(p), 'danger', p.requestId);
        return;
    }
    try { store('session')?.setItem('vu_pago_en_curso', JSON.stringify({ pagoId: p.data.pagoId, pedidoId })); } catch (e) { /* opcional */ }
    window.location.assign(p.data.redirectUrl);
}

// ---- retorno del proveedor
async function procesarRetornoPago() {
    const params = new URLSearchParams(window.location.search);
    const pagoId = params.get('pago');
    if (!pagoId || !/^[A-Za-z0-9-]{1,64}$/.test(pagoId)) return;
    history.replaceState(null, '', window.location.pathname + window.location.hash);
    const cont = $('#pagoResultado');
    cont.innerHTML = htmlCargando('Confirmando el pago con la tienda...');
    store('session')?.setItem('vu_edad', 'ok');
    modal('pagoModal').show();
    let r;
    try { r = await api('POST', `/payments/${encodeURIComponent(pagoId)}/verify`, undefined, { sesion: true }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) {
        cont.innerHTML = htmlError(r, 'reverificar-pago') ;
        cont.dataset.pagoId = pagoId;
        return;
    }
    mostrarResultadoPago(r);
}

function mostrarResultadoPago(r) {
    const cont = $('#pagoResultado');
    const p = r.data;
    cont.dataset.pagoId = p.pagoId;
    cont.dataset.estadoPago = p.estado;
    cont.dataset.requestId = r.requestId;
    if (p.estado === 'APROBADO') {
        vaciarCarrito();
        store('session')?.removeItem(CHECKOUT_KEY);
        const b = p.boleta || {};
        cont.innerHTML = `<div class="text-center mb-3"><i class="bi bi-check-circle-fill text-success icono-grande"></i></div>
            <h5 class="text-center" id="pagoEstadoTexto">¡Pago aprobado!</h5>
            <table class="table table-sm mt-3"><tbody>
                <tr><th>Boleta folio</th><td id="boletaFolio">${esc(b.folio)}</td></tr>
                <tr><th>Neto</th><td>${clp(b.neto)}</td></tr><tr><th>IVA (19%)</th><td>${clp(b.iva)}</td></tr>
                <tr><th>Total</th><td id="boletaTotal" data-total="${esc(b.total)}"><strong>${clp(b.total)}</strong></td></tr>
            </tbody></table><p class="small text-muted mb-0">Código de seguimiento: <code>${esc(r.requestId)}</code></p>`;
    } else if (p.estado === 'RECHAZADO') {
        store('session')?.removeItem(CHECKOUT_KEY);
        cont.innerHTML = `<div class="text-center mb-3"><i class="bi bi-x-circle-fill text-danger icono-grande"></i></div>
            <h5 class="text-center" id="pagoEstadoTexto">Pago rechazado</h5>
            <p class="text-center">No se realizó ningún cobro. Tu pedido sigue pendiente: puedes intentar pagarlo nuevamente desde "Mis pedidos" o anularlo.</p>`;
    } else if (p.estado === 'INICIADO') {
        cont.innerHTML = `<h5 class="text-center" id="pagoEstadoTexto">Pago en proceso</h5>
            <p class="text-center">El proveedor aún no confirma el resultado.</p>
            <div class="text-center"><button class="btn btn-acento" data-action="reverificar-pago">Consultar nuevamente</button></div>`;
    } else {
        cont.innerHTML = `<h5 class="text-center" id="pagoEstadoTexto">Pago en revisión (${esc(p.estado)})</h5>
            <p class="text-center">Revisaremos tu pago y te contactaremos. Código: <code>${esc(r.requestId)}</code></p>`;
    }
}

async function reverificarPago() {
    const cont = $('#pagoResultado');
    const pagoId = cont.dataset.pagoId;
    if (!pagoId) return;
    cont.innerHTML = htmlCargando('Consultando...');
    let r;
    try { r = await api('POST', `/payments/${encodeURIComponent(pagoId)}/verify`, undefined, { sesion: true }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) { cont.innerHTML = htmlError(r, 'reverificar-pago'); cont.dataset.pagoId = pagoId; return; }
    mostrarResultadoPago(r);
}

// ---- degustaciones
async function cargarPaquetes() {
    const grid = $('#paquetesGrid');
    const est = $('#paquetesEstado');
    est.innerHTML = htmlCargando('Cargando paquetes...');
    let r;
    try { r = await api('GET', '/tastings/packages'); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) { est.innerHTML = htmlError(r, 'recargar-paquetes'); return; }
    estado.paquetes = r.data.items || [];
    est.innerHTML = estado.paquetes.length ? '' : '<div class="text-muted">No hay paquetes disponibles por ahora.</div>';
    const iconos = ['bi-cup-straw', 'bi-calendar-heart', 'bi-star'];
    grid.innerHTML = estado.paquetes.map((p, i) => `<div class="col-lg-4 col-md-6">
        <div class="card h-100 text-center degustacion-card" data-paquete-id="${esc(p.id)}">
            <img src="${esc(p.imagen)}" class="card-img-top" alt="${esc(p.nombre)}" loading="lazy">
            <div class="card-body p-4 d-flex flex-column">
                <i class="bi ${iconos[i % 3]} fs-1 mb-3 txt-acento"></i>
                <h4 class="card-title">${esc(p.nombre)}</h4>
                <p class="text-muted mb-3">${esc(p.descripcion)}</p>
                <ul class="list-unstyled text-start">${p.incluye.map((x) => `<li class="mb-2"><i class="bi bi-check-circle-fill me-2 txt-acento"></i>${esc(x)}</li>`).join('')}</ul>
                <p class="fw-bold fs-3 mt-auto txt-acento">${clp(p.precioPorPersona)} <span class="fs-6 text-muted">por persona</span></p>
                <button class="btn btn-acento w-100 mt-2" data-action="elegir-paquete" data-id="${esc(p.id)}">Reservar</button>
            </div></div></div>`).join('');
    const sel = $('#resPaquete');
    sel.innerHTML = '<option value="" selected>Seleccionar...</option>' + estado.paquetes.map((p) =>
        `<option value="${esc(p.id)}">${esc(p.nombre)} - ${clp(p.precioPorPersona)} por persona</option>`).join('');
}

function elegirPaquete(id) {
    $('#resPaquete').value = id;
    actualizarTotalReserva();
    const f = document.getElementById('formulario-reserva');
    window.scrollTo({ top: f.getBoundingClientRect().top + window.pageYOffset - 80, behavior: 'smooth' });
}

function actualizarTotalReserva() {
    const p = estado.paquetes.find((x) => x.id === $('#resPaquete').value);
    const n = Number($('#resPersonas').value || 0);
    $('#resTotal').textContent = p && n ? `Total referencial: ${clp(p.precioPorPersona * n)} (lo confirma la tienda)` : '';
}

let consultaDisponibilidad = 0;
async function cargarDisponibilidad() {
    // Sólo se aplica la última consulta y se conservan hora y personas si siguen válidas.
    const turno = ++consultaDisponibilidad;
    const fecha = $('#resFecha').value;
    const sel = $('#resHora');
    const personas = $('#resPersonas');
    const horaPrevia = sel.value;
    const personasPrevias = personas.value;
    sel.innerHTML = '<option value="">Consultando cupos...</option>';
    if (!fecha) { sel.innerHTML = '<option value="">Elige primero la fecha</option>'; return; }
    let r;
    try { r = await api('GET', `/tastings/availability?fecha=${encodeURIComponent(fecha)}`); } catch (e) { r = e; }
    if (turno !== consultaDisponibilidad) return; // llegó una respuesta antigua
    const msg = $('#resMensaje');
    if (r instanceof ErrorRed || !r.ok) {
        sel.innerHTML = '<option value="">Sin horarios</option>';
        msg.innerHTML = `<div data-origen="disponibilidad">${htmlError(r)}</div>`;
        return;
    }
    // Sólo se borra el error de la consulta de cupos; el resultado de la reserva sigue visible.
    if (msg.querySelector('[data-origen="disponibilidad"]')) msg.innerHTML = '';
    sel.innerHTML = '<option value="" selected>Seleccionar...</option>' + r.data.horarios.map((h) =>
        `<option value="${esc(h.hora)}" data-cupos="${h.cuposDisponibles}" ${h.cuposDisponibles <= 0 ? 'disabled' : ''}>${esc(h.hora)} (${h.cuposDisponibles} cupos)</option>`).join('');
    sel.dataset.requestId = r.requestId;
    const max = r.data.capacidad;
    personas.innerHTML = '<option value="" selected>Seleccionar...</option>' +
        Array.from({ length: max }, (_, i) => `<option value="${i + 1}">${i + 1} ${i ? 'personas' : 'persona'}</option>`).join('');
    const opcion = horaPrevia && sel.querySelector(`option[value="${horaPrevia}"]:not([disabled])`);
    if (opcion) sel.value = horaPrevia;
    if (personasPrevias) personas.value = personasPrevias;
}

async function reservar(ev) {
    ev.preventDefault();
    const form = ev.target;
    const msg = $('#resMensaje');
    msg.innerHTML = '';
    if (!validar(form)) return;
    if (!estado.usuario) {
        store('session')?.setItem('vu_despues_login', 'reserva');
        mostrarTab('login');
        $('#loginAviso').innerHTML = '<div class="alert alert-info py-2">Inicia sesión o crea una cuenta para confirmar tu reserva.</div>';
        modal('userModal').show();
        return;
    }
    if (estado.usuario.rol !== 'CLIENTE') { msg.innerHTML = '<div class="alert alert-warning">Sólo las cuentas de cliente pueden reservar.</div>'; return; }
    const cuerpo = {
        paqueteId: form.paqueteId.value, fecha: form.fecha.value, hora: form.hora.value, personas: Number(form.personas.value),
        contacto: { nombre: form.nombre.value.trim(), email: form.email.value.trim(), telefono: form.telefono.value.trim() },
    };
    if (form.comentarios.value.trim()) cuerpo.comentarios = form.comentarios.value.trim();
    const btn = $('#btnReservar');
    ocupado(btn, true, 'Reservando...');
    let r;
    try { r = await api('POST', '/tastings/reservations', cuerpo, { sesion: true }); } catch (e) { r = e; }
    ocupado(btn, false);
    if (r instanceof ErrorRed || !r.ok) {
        msg.innerHTML = htmlError(r);
        if (r.status === 409) cargarDisponibilidad();
        return;
    }
    const res = r.data;
    msg.innerHTML = `<div class="alert alert-success" data-reserva-id="${esc(res.id)}" data-request-id="${esc(r.requestId)}">
        <i class="bi bi-check-circle me-2"></i>Reserva confirmada: ${esc(res.paquete)}, ${esc(res.fecha)} a las ${esc(res.hora)} para ${esc(res.personas)} persona(s). Total ${clp(res.total)}.</div>`;
    form.classList.remove('was-validated');
    form.comentarios.value = '';
    cargarDisponibilidad();
}

async function cargarMisReservas() {
    const cont = $('#contenidoSesion');
    cont.innerHTML = htmlCargando('Cargando tus reservas...');
    let r;
    try { r = await api('GET', '/tastings/reservations/me', undefined, { sesion: true }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) { cont.innerHTML = htmlError(r, 'recargar-reservas'); return; }
    const items = r.data.items || [];
    if (!items.length) { cont.innerHTML = '<div class="text-muted text-center py-4" data-lista="reservas" data-total="0">No tienes reservas.</div>'; return; }
    cont.innerHTML = `<div data-lista="reservas" data-total="${items.length}" data-request-id="${esc(r.requestId)}">${items.map((x) => `
        <div class="pedido-card" data-reserva-id="${esc(x.id)}" data-estado="${esc(x.estado)}">
            <div class="d-flex justify-content-between flex-wrap"><strong>${esc(x.paquete)}</strong><span class="badge ${x.estado === 'CONFIRMADA' ? 'bg-success' : 'bg-secondary'}">${esc(x.estado)}</span></div>
            <div class="small">${esc(x.fecha)} · ${esc(x.hora)} · ${esc(x.personas)} persona(s) · ${clp(x.total)}</div>
            ${x.estado === 'CONFIRMADA' ? `<button class="btn btn-sm btn-outline-danger mt-2" data-action="cancelar-reserva" data-id="${esc(x.id)}">Cancelar</button>` : ''}
        </div>`).join('')}</div>`;
}

async function cancelarReserva(id, btn) {
    ocupado(btn, true, 'Cancelando...');
    let r;
    try { r = await api('POST', `/tastings/reservations/${encodeURIComponent(id)}/cancel`, undefined, { sesion: true }); } catch (e) { r = e; }
    ocupado(btn, false);
    if (r instanceof ErrorRed || !r.ok) { aviso(mensajeError(r), 'danger', r.requestId); return; }
    aviso('Reserva cancelada. Los cupos quedaron liberados.', 'info', r.requestId);
    cargarMisReservas();
}

// ---- perfil
async function cargarPerfil() {
    const cont = $('#contenidoSesion');
    cont.innerHTML = htmlCargando('Cargando perfil...');
    let r;
    try { r = await api('GET', '/clients/me', undefined, { sesion: true }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) { cont.innerHTML = htmlError(r, 'recargar-perfil'); return; }
    const p = r.data;
    cont.innerHTML = `<form id="formPerfil" novalidate data-request-id="${esc(r.requestId)}">
        <div class="row"><div class="col-md-6 mb-3"><label class="form-label" for="pfNombre">Nombre</label>
            <input class="form-control" id="pfNombre" name="nombre" value="${esc(p.nombre)}" required minlength="2" maxlength="80"><div class="invalid-feedback">Mínimo 2 caracteres.</div></div>
        <div class="col-md-6 mb-3"><label class="form-label" for="pfTelefono">Teléfono</label>
            <input class="form-control" id="pfTelefono" name="telefono" value="${esc(p.telefono || '')}" pattern="\\+?[0-9 ]{8,16}"><div class="invalid-feedback">Formato: +56 9 1234 5678.</div></div></div>
        <p class="small text-muted">Correo: ${esc(p.email)} · Nacimiento: ${esc(p.fechaNacimiento)}</p>
        <div id="pfMensaje" class="mb-2"></div>
        <button class="btn btn-acento" id="btnPerfil" type="submit">Guardar cambios</button></form>`;
    $('#formPerfil').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const f = ev.target;
        if (!validar(f)) return;
        const btn = $('#btnPerfil');
        ocupado(btn, true, 'Guardando...');
        let u;
        try {
            u = await api('PUT', '/clients/me', { nombre: f.nombre.value.trim(), telefono: f.telefono.value.trim() || null, direccion: p.direccion || null }, { sesion: true });
        } catch (e) { u = e; }
        ocupado(btn, false);
        if (u instanceof ErrorRed || !u.ok) { $('#pfMensaje').innerHTML = htmlError(u); return; }
        estado.usuario.nombre = u.data.nombre;
        $('#userLabel').textContent = u.data.nombre.split(' ')[0];
        $('#sesionNombre').textContent = u.data.nombre;
        $('#pfMensaje').innerHTML = `<div class="alert alert-success py-2" data-request-id="${esc(u.requestId)}">Perfil actualizado.</div>`;
    });
}

// ---- contacto
async function enviarContacto(ev) {
    ev.preventDefault();
    const form = ev.target;
    const res = $('#ctResultado');
    res.innerHTML = '';
    if (!validar(form)) return;
    const btn = $('#btnContacto');
    ocupado(btn, true, 'Enviando...');
    let r;
    try {
        r = await api('POST', '/contact', {
            nombre: form.nombre.value.trim(), email: form.email.value.trim(), asunto: form.asunto.value, mensaje: form.mensaje.value.trim(),
        });
    } catch (e) { r = e; }
    ocupado(btn, false);
    if (r instanceof ErrorRed || !r.ok) { res.innerHTML = htmlError(r); return; }
    res.innerHTML = `<div class="alert alert-success" data-mensaje-id="${esc(r.data.id || '')}" data-request-id="${esc(r.requestId)}">
        <i class="bi bi-check-circle me-2"></i>¡Mensaje enviado! Te responderemos a la brevedad.</div>`;
    form.reset();
    form.classList.remove('was-validated');
}

// ---- administración y personal
const Q_PANEL = `query Panel($desde: String!, $hasta: String!) {
  panelVentas(desde: $desde, hasta: $hasta) {
    totalVentas pedidosPagados ticketPromedio pedidosCancelados generadoEn
    topProductos { nombre unidades ventas }
    ventasPorTipo { tipo ventas unidades }
    reservasPorPaquete { paquete reservas personas }
    stockBajo { id nombre stock }
  }
}`;

async function cargarPanelVentas() {
    const cont = $('#contenidoSesion');
    cont.innerHTML = htmlCargando('Calculando panel...');
    let r;
    try { r = await graphql(Q_PANEL, { desde: hoyMas(-30), hasta: hoyMas(0) }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) { cont.innerHTML = htmlError(r, 'recargar-panel'); return; }
    const d = r.data.data?.panelVentas;
    if (!d) { cont.innerHTML = htmlErrorGraphql(r, 'recargar-panel'); return; }
    const parcial = (r.data.errors || []).length > 0;
    cont.innerHTML = `<div data-panel="ventas" data-request-id="${esc(r.requestId)}" data-parcial="${parcial ? '1' : '0'}">
        ${parcial ? `<div class="alert alert-warning py-2" data-aviso-parcial="inventory">El stock bajo no está disponible (inventory). Las ventas sí están actualizadas. Código: <code>${esc(r.requestId)}</code></div>` : ''}
        <div class="row g-2 text-center mb-3">
            <div class="col-6 col-md-3"><div class="resumen-box"><div class="small text-muted">Ventas 30 días</div><strong id="pvTotal">${clp(d.totalVentas)}</strong></div></div>
            <div class="col-6 col-md-3"><div class="resumen-box"><div class="small text-muted">Pedidos pagados</div><strong id="pvPagados">${d.pedidosPagados}</strong></div></div>
            <div class="col-6 col-md-3"><div class="resumen-box"><div class="small text-muted">Ticket promedio</div><strong>${clp(d.ticketPromedio)}</strong></div></div>
            <div class="col-6 col-md-3"><div class="resumen-box"><div class="small text-muted">Cancelados</div><strong>${d.pedidosCancelados}</strong></div></div>
        </div>
        <h6>Productos más vendidos</h6>
        <ul class="small">${d.topProductos.map((t) => `<li>${esc(t.nombre)}: ${t.unidades} u. (${clp(t.ventas)})</li>`).join('') || '<li>Sin ventas en el período</li>'}</ul>
        <h6>Stock bajo (≤ 5)</h6>
        <ul class="small" id="pvStock">${d.stockBajo == null ? '<li class="text-warning">No disponible</li>' : (d.stockBajo.map((s) => `<li>${esc(s.nombre)}: ${s.stock}</li>`).join('') || '<li>Sin alertas</li>')}</ul>
        <p class="small text-muted">Generado: ${esc(fechaLocal(d.generadoEn))} (analítica se actualiza por eventos; puede tardar unos segundos)</p></div>`;
}

async function cargarPedidosAdmin() {
    const cont = $('#contenidoSesion');
    cont.innerHTML = htmlCargando('Cargando pedidos...');
    let r;
    try { r = await api('GET', '/admin/orders?tamano=20', undefined, { sesion: true }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) { cont.innerHTML = htmlError(r, 'recargar-admin-pedidos'); return; }
    const sig = { PAGADO: 'EN_PREPARACION', EN_PREPARACION: 'DESPACHADO', DESPACHADO: 'ENTREGADO' };
    const items = r.data.items || [];
    cont.innerHTML = `<div class="table-responsive" data-lista="admin-pedidos" data-request-id="${esc(r.requestId)}"><table class="table table-sm tabla-admin">
        <thead><tr><th>#</th><th>Estado</th><th>Total</th><th>Comuna</th><th></th></tr></thead><tbody>
        ${items.map((o) => `<tr data-pedido-id="${esc(o.id)}" data-estado="${esc(o.estado)}"><td>${esc(o.numero)}</td><td>${esc(o.estado)}</td><td>${clp(o.total)}</td><td>${esc(o.entrega?.comuna)}</td>
            <td>${sig[o.estado] ? `<button class="btn btn-sm btn-outline-primary" data-action="avanzar-pedido" data-id="${esc(o.id)}" data-estado="${sig[o.estado]}">→ ${sig[o.estado]}</button>` : ''}</td></tr>`).join('')
            || '<tr><td colspan="5" class="text-muted">Sin pedidos</td></tr>'}
        </tbody></table></div>`;
}

async function avanzarPedido(id, nuevo, btn) {
    ocupado(btn, true, '...');
    let r;
    try { r = await api('PATCH', `/admin/orders/${encodeURIComponent(id)}/status`, { estado: nuevo }, { sesion: true }); } catch (e) { r = e; }
    ocupado(btn, false);
    if (r instanceof ErrorRed || !r.ok) { aviso(mensajeError(r), 'danger', r.requestId); return; }
    aviso(`Pedido #${r.data.numero} → ${r.data.estado}`, 'success', r.requestId);
    cargarPedidosAdmin();
}

async function cargarReservasStaff() {
    const cont = $('#contenidoSesion');
    cont.innerHTML = htmlCargando('Cargando reservas...');
    let r;
    try { r = await api('GET', '/admin/tastings/reservations', undefined, { sesion: true }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) { cont.innerHTML = htmlError(r, 'recargar-admin-reservas'); return; }
    const items = r.data.items || [];
    cont.innerHTML = `<div class="table-responsive" data-lista="admin-reservas" data-request-id="${esc(r.requestId)}"><table class="table table-sm tabla-admin">
        <thead><tr><th>Fecha</th><th>Hora</th><th>Paquete</th><th>Pers.</th><th>Contacto</th><th>Estado</th><th></th></tr></thead><tbody>
        ${items.map((x) => `<tr data-reserva-id="${esc(x.id)}"><td>${esc(x.fecha)}</td><td>${esc(x.hora)}</td><td>${esc(x.paquete)}</td><td>${esc(x.personas)}</td>
            <td>${esc(x.contacto?.nombre)}</td><td>${esc(x.estado)}</td>
            <td>${x.estado === 'CONFIRMADA' ? `<button class="btn btn-sm btn-outline-success" data-action="gestionar-reserva" data-id="${esc(x.id)}" data-estado="ASISTIDA">Asistió</button>` : ''}</td></tr>`).join('')
            || '<tr><td colspan="7" class="text-muted">Sin reservas próximas</td></tr>'}
        </tbody></table></div>`;
}

async function gestionarReserva(id, nuevo, btn) {
    ocupado(btn, true, '...');
    let r;
    try { r = await api('PATCH', `/admin/tastings/reservations/${encodeURIComponent(id)}/status`, { estado: nuevo }, { sesion: true }); } catch (e) { r = e; }
    ocupado(btn, false);
    if (r instanceof ErrorRed || !r.ok) { aviso(mensajeError(r), 'danger', r.requestId); return; }
    aviso('Reserva actualizada', 'success', r.requestId);
    cargarReservasStaff();
}

async function cargarMensajesAdmin() {
    const cont = $('#contenidoSesion');
    cont.innerHTML = htmlCargando('Cargando mensajes...');
    let r;
    try { r = await api('GET', '/admin/contact?tamano=20', undefined, { sesion: true }); } catch (e) { r = e; }
    if (r instanceof ErrorRed || !r.ok) { cont.innerHTML = htmlError(r, 'recargar-admin-mensajes'); return; }
    const items = r.data.items || [];
    cont.innerHTML = `<div data-lista="admin-mensajes" data-request-id="${esc(r.requestId)}">${items.map((m) => `
        <div class="pedido-card" data-mensaje-id="${esc(m.id)}"><div class="d-flex justify-content-between flex-wrap"><strong>${esc(m.asunto)}</strong><span class="badge bg-secondary">${esc(m.estado)}</span></div>
        <div class="small text-muted">${esc(m.nombre)} · ${esc(m.email)} · ${esc(fechaLocal(m.recibidoEn || m.creadoEn))}</div><div class="small">${esc(m.mensaje)}</div></div>`).join('')
        || '<div class="text-muted">Sin mensajes</div>'}</div>`;
}

// ---- eventos (delegación, sin JS en línea por la CSP)
const ACCIONES = {
    'edad-si': () => confirmarEdad(),
    'edad-no': () => { window.location.href = 'https://www.google.com'; },
    filtrar: (el) => filtrar(el.dataset.filter),
    'filtrar-enlace': (el) => filtrar(el.dataset.filter),
    'recargar-catalogo': () => cargarCatalogo(),
    'recargar-recomendados': () => cargarRecomendados(),
    'recargar-paquetes': () => cargarPaquetes(),
    carrusel: (el) => moverCarrusel(Number(el.dataset.dir)),
    agregar: (el) => agregarAlCarrito(el.dataset.id),
    cantidad: (el) => cambiarCantidad(el.dataset.id, Number(el.dataset.delta)),
    eliminar: (el) => eliminarDelCarrito(el.dataset.id),
    'abrir-carrito': () => abrirCarrito(),
    'cerrar-carrito': () => cerrarCarrito(),
    checkout: () => abrirCheckout(),
    recotizar: () => recotizarCheckout(),
    'confirmar-pedido': () => confirmarPedido(),
    'abrir-usuario': () => abrirUsuario(),
    'tab-cuenta': (el) => mostrarTab(el.dataset.tab),
    'tab-sesion': (el) => mostrarPestanaSesion(el.dataset.tab),
    logout: () => logout(),
    'recargar-pedidos': () => cargarMisPedidos(),
    'pagina-pedidos': (el) => cargarMisPedidos(Number(el.dataset.pagina)),
    'pagar-pedido': (el) => { ocupado(el, true, 'Conectando...'); iniciarPago(el.dataset.id, null, el); },
    'anular-pedido': (el) => anularPedido(el.dataset.id, el),
    'ver-pedidos': () => { modal('pagoModal').hide(); abrirUsuario('pedidos'); },
    'reverificar-pago': () => reverificarPago(),
    'elegir-paquete': (el) => elegirPaquete(el.dataset.id),
    'recargar-reservas': () => cargarMisReservas(),
    'cancelar-reserva': (el) => cancelarReserva(el.dataset.id, el),
    'recargar-perfil': () => cargarPerfil(),
    'recargar-panel': () => cargarPanelVentas(),
    'recargar-admin-pedidos': () => cargarPedidosAdmin(),
    'avanzar-pedido': (el) => avanzarPedido(el.dataset.id, el.dataset.estado, el),
    'recargar-admin-reservas': () => cargarReservasStaff(),
    'gestionar-reserva': (el) => gestionarReserva(el.dataset.id, el.dataset.estado, el),
    'recargar-admin-mensajes': () => cargarMensajesAdmin(),
};

document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el || !ACCIONES[el.dataset.action]) return;
    if (el.tagName === 'A') ev.preventDefault();
    if (el.dataset.action === 'filtrar-enlace') document.getElementById('catalogo').scrollIntoView();
    ACCIONES[el.dataset.action](el);
});

document.addEventListener('DOMContentLoaded', () => {
    $('#chRegion').innerHTML = '<option value="">Seleccionar...</option>' + REGIONES.map((r) => `<option>${esc(r)}</option>`).join('');
    $('#resFecha').min = hoyMas(1);
    $('#resFecha').max = hoyMas(90);
    $('#regNacimiento').max = hoyMas(0);
    $('#formLogin').addEventListener('submit', login);
    $('#formRegistro').addEventListener('submit', registrar);
    $('#formContacto').addEventListener('submit', enviarContacto);
    $('#formReserva').addEventListener('submit', reservar);
    $('#resFecha').addEventListener('change', cargarDisponibilidad);
    $('#resPaquete').addEventListener('change', actualizarTotalReserva);
    $('#resPersonas').addEventListener('change', actualizarTotalReserva);
    let t;
    ['chComuna', 'chRegion'].forEach((id) => $('#' + id).addEventListener('change', () => { clearTimeout(t); t = setTimeout(recotizarCheckout, 200); }));
    actualizarCarrito();
    cargarCatalogo();
    cargarRecomendados();
    cargarPaquetes();
    cargarSesion().then(procesarRetornoPago);
    iniciarEdad();
});
