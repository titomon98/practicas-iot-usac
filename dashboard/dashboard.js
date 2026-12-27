const $ = (selector, raiz = document) => raiz.querySelector(selector);
const $$ = (selector, raiz = document) => [...raiz.querySelectorAll(selector)];
const REFRESCO_MS = 5000;
const ESTADOS = { disponible: 'Disponible', prestado: 'Prestado', mantenimiento: 'En mantenimiento' };

// sessionStorage: la clave se olvida al cerrar la pestaña.
const clave = {
  leer: () => sessionStorage.getItem('clave'),
  guardar: (v) => sessionStorage.setItem('clave', v),
  borrar: () => sessionStorage.removeItem('clave'),
};

// ---- Utilidades ----

let relojAviso;
function avisar(mensaje, { fijo = false } = {}) {
  clearTimeout(relojAviso);
  $('#aviso').textContent = mensaje;
  if (mensaje && !fijo) relojAviso = setTimeout(() => avisar(''), 6000);
}

async function api(metodo, ruta, cuerpo) {
  let r;
  try {
    r = await fetch(ruta, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', 'X-API-Key': clave.leer() ?? '' },
      body: cuerpo && JSON.stringify(cuerpo),
    });
  } catch {
    throw new Error('No se pudo conectar con el servidor. Revisa que esté encendido.');
  }
  if (r.status === 401) {
    mostrarAcceso();
    $('#error-acceso').textContent = 'La clave no es correcta.';
    throw new Error('La clave no es correcta.');
  }
  const datos = await r.json();
  if (!r.ok) {
    const campo = datos.campo ?? (datos.error.startsWith('uid_') ? 'nfc_uid' : undefined);
    throw Object.assign(new Error(datos.mensaje), { campo });
  }
  return datos;
}

// Los textos entran con append, nunca como HTML.
function el(etiqueta, props = {}, ...hijos) {
  const nodo = Object.assign(document.createElement(etiqueta), props);
  nodo.append(...hijos.filter((h) => h !== null && h !== undefined && h !== false));
  return nodo;
}

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const normalizar = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// Las apps de lectura NFC suelen mostrar el UID como 04:A1:B2…
const limpiarUid = (s) => s.replace(/[\s:-]/g, '');
const fecha = (iso) => new Date(iso).toLocaleString('es-GT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function duracion(horas) {
  const min = Math.max(0, Math.floor(Number(horas) * 60));
  if (min < 60) return `${min} min`;
  if (min < 1440) return `${Math.floor(min / 60)} h ${min % 60} min`;
  return `${plural(Math.floor(min / 1440), 'día', 'días')} ${Math.floor((min % 1440) / 60)} h`;
}

// En teléfono el CSS cambia el display de la tabla; los roles explícitos
// conservan su significado para lectores de pantalla.
function ponerRoles(tabla) {
  tabla.setAttribute('role', 'table');
  $$('thead, tbody', tabla).forEach((n) => n.setAttribute('role', 'rowgroup'));
  $$('tr', tabla).forEach((n) => n.setAttribute('role', 'row'));
  $$('th', tabla).forEach((n) => n.setAttribute('role', 'columnheader'));
  $$('td', tabla).forEach((n) => n.setAttribute('role', 'cell'));
}

function celda(contenido, { clase = '', etiqueta } = {}) {
  const td = el('td', { className: clase }, ...[contenido].flat());
  if (etiqueta) td.dataset.etiqueta = etiqueta;
  return td;
}

function filaVacia(tabla, ...contenido) {
  const td = celda(contenido, { clase: 'vacio' });
  td.colSpan = $$('th', tabla).length;
  return el('tr', { className: 'sin-filas' }, td);
}

// Evita envíos dobles y muestra el error junto al campo que lo causó.
async function enviar(form, accion) {
  const botones = $$('button', form);
  const error = $('.error', form);
  error.textContent = '';
  $$('[aria-invalid]', form).forEach((n) => n.removeAttribute('aria-invalid'));
  botones.forEach((b) => { b.disabled = true; });
  try {
    await accion();
  } catch (err) {
    error.textContent = err.message;
    const campo = err.campo && form.elements[err.campo];
    if (campo) {
      campo.setAttribute('aria-invalid', 'true');
      campo.focus();
    }
  } finally {
    botones.forEach((b) => { b.disabled = false; });
  }
}

// ---- Préstamos ----

let existenciasPintadas;
async function cargarPrestamos() {
  const [prestamos, existencias] = await Promise.all([
    api('GET', '/api/prestamos/activos'), api('GET', '/api/existencias')]);

  const vencidos = prestamos.filter((p) => p.vencido).length;
  $('#titulo-prestamos').textContent = prestamos.length
    ? plural(prestamos.length, 'equipo prestado', 'equipos prestados') : 'No hay equipo prestado';
  $('#resumen-prestamos').textContent = [
    vencidos && `${plural(vencidos, 'vencido', 'vencidos')}.`,
    `Actualizado a las ${new Date().toLocaleTimeString('es-GT', { hourCycle: 'h23' })}.`,
  ].filter(Boolean).join(' ');

  const tabla = $('#tabla-prestamos');
  tabla.hidden = !prestamos.length;
  tabla.tBodies[0].replaceChildren(...prestamos.map((p) => el('tr', {},
    celda([el('span', { className: 'principal' }, p.equipo), el('span', { className: 'sub' }, p.codigo_inventario)]),
    celda([p.estudiante, el('span', { className: 'sub' }, p.carnet)]),
    celda(fecha(p.fecha_prestamo), { clase: 'corto', etiqueta: 'Desde' }),
    celda([duracion(p.horas_prestado), p.vencido && el('span', { className: 'sub vencido' }, 'Vencido')], { clase: 'principal' }))));
  ponerRoles(tabla);

  // Solo se redibuja si cambió, para no quitar el foco de sus botones cada 5 s.
  const huella = JSON.stringify(existencias);
  if (huella === existenciasPintadas) return;
  existenciasPintadas = huella;
  const suma = (campo) => existencias.reduce((t, e) => t + e[campo], 0);
  const total = suma('total');
  $('.leyenda').hidden = !total;
  $('#resumen-existencias').textContent = total
    ? `${suma('disponibles')} de ${plural(total, 'equipo', 'equipos')} en el laboratorio y ${suma('disponibles') === 1 ? 'listo' : 'listos'} para prestar.`
    : 'Aún no hay equipos registrados.';
  const mayor = Math.max(...existencias.map((e) => e.total));
  $('#existencias').replaceChildren(...existencias.map((e) => {
    const mantenimiento = e.total - e.disponibles - e.prestados;
    const barra = el('span', { className: 'barra' });
    barra.setAttribute('aria-hidden', 'true');
    for (const [clase, n] of [['disponible', e.disponibles], ['prestado', e.prestados], ['mantenimiento', mantenimiento]]) {
      if (!n) continue;
      const tramo = el('i', { className: clase });
      tramo.style.width = `${(n / mayor) * 100}%`;
      barra.append(tramo);
    }
    const detalle = [e.prestados && plural(e.prestados, 'prestado', 'prestados'), mantenimiento && `${mantenimiento} en mantenimiento`]
      .filter(Boolean).join(', ');
    return el('li', {}, el('button', { type: 'button', onclick: () => verCategoria(e.categoria) },
      el('span', { className: 'nombre' }, e.categoria),
      el('span', { className: e.disponibles ? '' : 'alerta' }, `${e.disponibles} de ${e.total}`),
      el('span', { className: 'oculto' }, ` disponibles${detalle && `, ${detalle}`}. Ver equipos`),
      barra));
  }));
}

function verCategoria(categoria) {
  const seccion = $('#equipos');
  $$('[data-filtro]', seccion).forEach((c) => { c.value = ''; });
  const select = $('[data-filtro="categoria"]', seccion);
  if (![...select.options].some((o) => o.value === categoria)) select.append(new Option(categoria, categoria));
  select.value = categoria;
  location.hash = '#/equipos';
}

// ---- Listas con edición en la fila (equipos y estudiantes) ----

function filtrar(seccion) {
  const valor = (n) => $(`[data-filtro="${n}"]`, seccion)?.value ?? '';
  const texto = normalizar(valor('texto').trim());
  const uid = normalizar(limpiarUid(valor('texto')));
  const filas = $$('tr.item', seccion);
  let visibles = 0;
  for (const tr of filas) {
    const { busqueda, categoria, marcas } = tr.datos;
    const pasa = (busqueda.includes(texto) || (uid && busqueda.includes(uid)))
      && (!valor('categoria') || categoria === valor('categoria'))
      && (!valor('estado') || marcas.includes(valor('estado')));
    tr.hidden = !pasa;
    if (tr.editor) tr.editor.hidden = !pasa; // conserva lo escrito
    visibles += pasa;
  }
  const nombre = seccion.id === 'equipos' ? ['equipo', 'equipos'] : ['estudiante', 'estudiantes'];
  const hayFiltro = $$('[data-filtro]', seccion).some((c) => c.value);
  $('.alcance span', seccion).textContent = hayFiltro
    ? `${visibles} de ${plural(filas.length, ...nombre)}` : plural(filas.length, ...nombre);
  $('.quitar', seccion).hidden = !hayFiltro;

  const tabla = $('table', seccion);
  $('.sin-filas', tabla)?.remove();
  if (!visibles) {
    tabla.tBodies[0].append(filaVacia(tabla, filas.length
      ? 'Nada coincide con estos filtros.'
      : `Aún no hay ${nombre[1]} registrados.`));
    ponerRoles(tabla);
  }
}

function cerrarEditor(tr) {
  tr.editor?.remove();
  tr.editor = null;
  tr.classList.remove('abierta');
  const b = $('.accion button', tr);
  b.setAttribute('aria-expanded', 'false');
  b.textContent = 'Editar';
}

function crearFila({ id, nombre, celdas, datos, editor }) {
  const boton = el('button', { type: 'button', className: 'contorno' }, 'Editar');
  boton.setAttribute('aria-expanded', 'false');
  boton.setAttribute('aria-description', nombre);
  const tr = el('tr', { className: 'item' }, ...celdas, celda(boton, { clase: 'accion' }));
  tr.dataset.id = id;
  tr.datos = datos;
  boton.addEventListener('click', () => {
    if (tr.editor) return cerrarEditor(tr);
    $$('tr.item', tr.parentElement).filter((f) => f.editor).forEach(cerrarEditor);
    const td = celda(editor());
    td.colSpan = tr.cells.length;
    tr.editor = el('tr', { className: 'editor' }, td);
    tr.editor.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      cerrarEditor(tr);
      boton.focus();
    });
    tr.after(tr.editor);
    tr.classList.add('abierta');
    boton.setAttribute('aria-expanded', 'true');
    boton.textContent = 'Cerrar';
    ponerRoles(tr.closest('table'));
    $('input', tr.editor).focus();
  });
  return tr;
}

// Al guardar se recarga la lista y el foco vuelve a la misma fila, o a la
// siguiente visible si el cambio la sacó del filtro.
async function recargarTras(seccion, id, mensaje) {
  const orden = $$('tr.item:not([hidden])', seccion).map((tr) => tr.dataset.id);
  const siguientes = orden.slice(orden.indexOf(String(id)));
  await cargar[seccion.id]();
  avisar(mensaje);
  const visibles = new Map($$('tr.item:not([hidden])', seccion).map((tr) => [tr.dataset.id, tr]));
  const destino = siguientes.map((i) => visibles.get(i)).find(Boolean) ?? [...visibles.values()].at(-1);
  (destino ? $('.accion button', destino) : $('[data-filtro="texto"]', seccion)).focus();
}

// Formulario que se abre bajo la fila: UID, acciones extra y una nota.
function formularioUid({ etiqueta, valor, nota, guardar, textoGuardar, extras }) {
  const input = el('input', { name: 'nfc_uid', className: 'uid', value: valor ?? '', required: true, autocomplete: 'off', spellcheck: false });
  const form = el('form', {},
    el('div', { className: 'linea' }, el('label', {}, etiqueta, input), el('button', {}, textoGuardar),
      ...extras.filter(Boolean).map(({ texto, accion }) => el('button', {
        type: 'button', className: 'contorno', onclick: () => enviar(form, accion),
      }, texto))),
    el('p', { className: 'error', role: 'alert' }),
    nota && el('p', { className: 'tenue' }, nota));
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    enviar(form, () => guardar(limpiarUid(input.value)));
  });
  return form;
}

function pintarLista(seccion, filas) {
  const tabla = $('table', seccion);
  tabla.tBodies[0].replaceChildren(...filas);
  ponerRoles(tabla);
  filtrar(seccion);
}

async function cargarEquipos() {
  const seccion = $('#equipos');
  const [equipos, prestamos] = await Promise.all([api('GET', '/api/equipos'), api('GET', '/api/prestamos/activos')]);
  const prestamoDe = new Map(prestamos.map((p) => [p.codigo_inventario, p]));

  const categorias = [...new Set(equipos.map((e) => e.categoria))].sort((a, b) => a.localeCompare(b, 'es'));
  $('#categorias').replaceChildren(...categorias.map((c) => new Option(c, c)));
  const select = $('[data-filtro="categoria"]', seccion);
  const elegida = select.value;
  select.replaceChildren(new Option('Todas', ''), ...categorias.map((c) => new Option(c, c)));
  select.value = categorias.includes(elegida) ? elegida : '';

  pintarLista(seccion, equipos.map((e) => {
    const prestamo = prestamoDe.get(e.codigo_inventario);
    const nombre = `${e.nombre}, ${e.codigo_inventario}`;
    const marca = [e.marca, e.modelo].filter(Boolean).join(' ');
    const ponerTag = async (nfc_uid) => {
      await api('PUT', `/api/equipos/${e.id}/tag`, { nfc_uid });
      await recargarTras(seccion, e.id, `Tag ${nfc_uid ? 'guardado' : 'retirado'}: ${nombre}`);
    };
    const ponerEstado = async (estado) => {
      await api('PUT', `/api/equipos/${e.id}/estado`, { estado });
      await recargarTras(seccion, e.id, `${nombre}: ${ESTADOS[estado].toLowerCase()}`);
    };
    return crearFila({
      id: e.id,
      nombre,
      datos: {
        busqueda: normalizar([e.nombre, e.codigo_inventario, e.categoria, marca, e.serie, e.nfc_uid, prestamo?.estudiante].filter(Boolean).join(' ')),
        categoria: e.categoria,
        marcas: [e.estado, !e.nfc_uid && 'sin-uid'],
      },
      celdas: [
        celda([el('span', { className: 'principal' }, e.nombre), marca && el('span', { className: 'sub' }, marca)]),
        celda(e.codigo_inventario, { clase: 'corto' }),
        celda(e.categoria),
        celda(e.nfc_uid ?? 'Sin tag', { clase: e.nfc_uid ? 'uid' : 'alerta', etiqueta: e.nfc_uid && 'Tag' }),
        celda([
          el('span', { className: e.estado === 'prestado' ? 'alerta' : '' }, ESTADOS[e.estado]),
          prestamo && el('span', { className: 'sub' }, prestamo.estudiante),
        ]),
      ],
      editor: () => formularioUid({
        etiqueta: 'UID del tag',
        valor: e.nfc_uid,
        textoGuardar: 'Guardar tag',
        guardar: ponerTag,
        extras: e.estado === 'prestado' ? [] : [
          e.nfc_uid && { texto: 'Retirar tag', accion: () => ponerTag(null) },
          e.estado === 'mantenimiento'
            ? { texto: 'Marcar disponible', accion: () => ponerEstado('disponible') }
            : { texto: 'Enviar a mantenimiento', accion: () => ponerEstado('mantenimiento') },
        ],
        nota: [
          e.serie && `Serie ${e.serie}.`,
          prestamo && `Lo tiene ${prestamo.estudiante} desde el ${fecha(prestamo.fecha_prestamo)}. Debe devolverlo antes de retirar el tag o enviarlo a mantenimiento.`,
          !e.nfc_uid && 'Sin tag, este equipo no se puede prestar.',
        ].filter(Boolean).join(' '),
      }),
    });
  }));
}

async function cargarEstudiantes() {
  const seccion = $('#estudiantes');
  const [estudiantes, prestamos] = await Promise.all([api('GET', '/api/estudiantes'), api('GET', '/api/prestamos/activos')]);

  pintarLista(seccion, estudiantes.map((e) => {
    const suyos = prestamos.filter((p) => p.carnet === e.carnet);
    const contacto = [e.correo, e.telefono].filter(Boolean).join(', ');
    const ponerTarjeta = async (nfc_uid) => {
      await api('PUT', `/api/estudiantes/${e.id}/tarjeta`, { nfc_uid });
      await recargarTras(seccion, e.id, `Tarjeta ${nfc_uid ? 'guardada' : 'retirada'}: ${e.nombre_completo}`);
    };
    return crearFila({
      id: e.id,
      nombre: `${e.nombre_completo}, ${e.carnet}`,
      datos: {
        busqueda: normalizar([e.nombre_completo, e.carnet, contacto, e.nfc_uid].filter(Boolean).join(' ')),
        marcas: [e.nfc_uid ? 'con-uid' : 'sin-uid'],
      },
      celdas: [
        celda([el('span', { className: 'principal' }, e.nombre_completo), contacto && el('span', { className: 'sub' }, contacto)]),
        celda(e.carnet, { etiqueta: 'Carné' }),
        celda(e.nfc_uid ?? 'Sin tarjeta', { clase: e.nfc_uid ? 'uid' : '', etiqueta: e.nfc_uid && 'Tarjeta' }),
        celda(suyos.length ? suyos.map((p) => p.equipo).join(', ') : 'Ninguno', { etiqueta: 'Equipo:' }),
      ],
      editor: () => formularioUid({
        etiqueta: 'UID de la tarjeta',
        valor: e.nfc_uid,
        textoGuardar: 'Guardar tarjeta',
        guardar: ponerTarjeta,
        extras: [e.nfc_uid && !suyos.length && { texto: 'Retirar tarjeta', accion: () => ponerTarjeta(null) }],
        nota: suyos.length
          ? `Tiene ${plural(suyos.length, 'equipo prestado', 'equipos prestados')}. Debe devolver todo antes de retirarle la tarjeta.`
          : 'Si otra persona tiene esa tarjeta, dejará de estar a su nombre.',
      }),
    });
  }));
}

const cargar = { prestamos: cargarPrestamos, equipos: cargarEquipos, estudiantes: cargarEstudiantes };

for (const seccion of [$('#equipos'), $('#estudiantes')]) {
  $$('[data-filtro]', seccion).forEach((c) => c.addEventListener('input', () => filtrar(seccion)));
  $('.quitar', seccion).addEventListener('click', () => {
    $$('[data-filtro]', seccion).forEach((c) => { c.value = ''; });
    filtrar(seccion);
    $('[data-filtro="texto"]', seccion).focus();
  });

  const alta = $('.alta', seccion);
  alta.addEventListener('submit', (ev) => {
    ev.preventDefault();
    enviar(alta, async () => {
      const cuerpo = Object.fromEntries(new FormData(alta));
      cuerpo.nfc_uid = limpiarUid(cuerpo.nfc_uid);
      const nuevo = await api('POST', alta.dataset.ruta, cuerpo);
      // Se queda en el formulario: lo normal es registrar varios seguidos.
      const { conserva } = alta.dataset;
      alta.reset();
      if (conserva) alta.elements[conserva].value = cuerpo[conserva];
      $('input', alta).focus();
      avisar(`Registrado: ${nuevo.nombre ?? nuevo.nombre_completo}`);
    });
  });
}

// ---- Navegación (#/equipos, #/equipos/nuevo) y acceso ----
// La barra evita que el navegador salte a la sección con ese id.

let vista;
async function navegar({ enfocar = true } = {}) {
  if (!clave.leer()) return mostrarAcceso();
  const [nombre, sub] = location.hash.slice(2).split('/');
  vista = Object.hasOwn(cargar, nombre) ? nombre : 'prestamos';
  $('#acceso').hidden = true;
  $('#panel').hidden = false;
  $$('#panel section').forEach((s) => { s.hidden = s.id !== vista; });
  $$('nav a').forEach((a) => {
    if (a.hash === `#/${vista}`) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const seccion = document.getElementById(vista);
  const alta = $('.alta', seccion);
  if (alta) {
    alta.hidden = sub !== 'nuevo';
    $('.lista', seccion).hidden = sub === 'nuevo';
  }
  avisar('');
  if (enfocar) {
    scrollTo(0, 0);
    $$('h1', seccion).find((h) => h.checkVisibility())?.focus();
  }
  try {
    await cargar[vista]();
  } catch (err) {
    if (clave.leer()) avisar(err.message, { fijo: true });
  }
}
addEventListener('hashchange', () => navegar());

function mostrarAcceso() {
  clave.borrar();
  existenciasPintadas = undefined;
  $$('tbody, #existencias').forEach((n) => n.replaceChildren());
  $('#error-acceso').textContent = '';
  $('#panel').hidden = true;
  $('#acceso').hidden = false;
  avisar('');
  $('#clave').focus();
}

$('#form-acceso').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const form = ev.target;
  enviar(form, async () => {
    clave.guardar(form.elements.clave.value.trim());
    try {
      await api('GET', '/api/existencias');
    } catch (err) {
      clave.borrar();
      throw err;
    }
    form.reset();
    navegar();
  });
});
$('#salir').addEventListener('click', mostrarAcceso);

// Solo Préstamos se refresca solo; en las otras vistas interrumpiría una edición.
let sinConexion = false;
setInterval(async () => {
  if (vista !== 'prestamos' || !clave.leer() || document.hidden) return;
  try {
    await cargarPrestamos();
    if (sinConexion) avisar('');
    sinConexion = false;
  } catch (err) {
    if (!clave.leer()) return;
    sinConexion = true;
    avisar(err.message, { fijo: true });
  }
}, REFRESCO_MS);

navegar({ enfocar: false });
