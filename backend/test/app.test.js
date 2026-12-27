// Requiere TEST_DATABASE_URL. Crea un esquema propio y lo borra al final;
// no toca las tablas existentes.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { crearApp } from '../src/app.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('Define TEST_DATABASE_URL para correr las pruebas');

const esquema = `prueba_${process.pid}_${Date.now()}`;
const pool = new pg.Pool({ connectionString, options: `-c search_path=${esquema}` });
const ESPERA_MS = 300;
const ANA = '04AAAAAAAAAAAA', LIBRE = '04BBBBBBBBBBBB', OSC = '04E1E1E1E1E1E1', GEN = '04E2E2E2E2E2E2';
let servidor, base, ana, luis, osc;

async function api(metodo, ruta, cuerpo, clave = 'clave') {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', 'X-API-Key': clave },
    body: cuerpo && JSON.stringify(cuerpo),
  });
  return { status: r.status, datos: await r.json() };
}
const scan = async (uid, reader_id = 't1') => {
  const { status, datos } = await api('POST', '/api/scan', { uid, reader_id }, 'terminal');
  return [status, datos.accion ?? datos.error];
};

before(async () => {
  await pool.query(`CREATE SCHEMA ${esquema}`);
  await pool.query(await readFile(new URL('../../database/schema.sql', import.meta.url), 'utf8'));
  servidor = crearApp({ pool, adminKey: 'clave', terminalKey: 'terminal', esperaMs: ESPERA_MS }).listen(0, '127.0.0.1');
  await new Promise((ok) => servidor.once('listening', ok));
  base = `http://127.0.0.1:${servidor.address().port}`;

  ana = (await api('POST', '/api/estudiantes', { carnet: '1', nombre_completo: 'Ana', nfc_uid: ANA })).datos;
  luis = (await api('POST', '/api/estudiantes', { carnet: '2', nombre_completo: 'Luis' })).datos;
  osc = (await api('POST', '/api/equipos', { codigo_inventario: 'M1', nombre: 'Osciloscopio', categoria: 'OSC', nfc_uid: OSC })).datos;
  await api('POST', '/api/equipos', { codigo_inventario: 'M2', nombre: 'Generador', categoria: 'GEN', nfc_uid: GEN });
});

after(async () => {
  servidor?.close();
  await pool.query(`DROP SCHEMA IF EXISTS ${esquema} CASCADE`);
  await pool.end();
});

test('las rutas administrativas exigen la clave', async () => {
  assert.equal((await api('GET', '/api/estudiantes', undefined, 'mala')).status, 401);
  assert.equal((await api('GET', '/api/estudiantes')).status, 200);
});

test('el dashboard se sirve sin clave y con CSP', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Préstamo de equipo/);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
});

test('cada clave sirve solo para lo suyo', async () => {
  const cuerpo = { uid: OSC, reader_id: 't1' };
  assert.equal((await api('POST', '/api/scan', cuerpo, '')).status, 401);
  assert.equal((await api('POST', '/api/scan', cuerpo, 'clave')).status, 401);
  assert.equal((await api('GET', '/api/estudiantes', undefined, 'terminal')).status, 401);
});

test('scan rechaza entradas inválidas y taps sin tarjeta', async () => {
  assert.deepEqual(await scan('no-es-hex'), [400, 'uid_invalido']);
  assert.deepEqual(await scan('04FFFFFFFFFFFF'), [404, 'uid_desconocido']);
  assert.deepEqual(await scan(OSC), [409, 'sin_estudiante']);
});

test('préstamo, tag olvidado en el lector y devolución', async () => {
  assert.deepEqual(await scan(ANA), [200, 'estudiante_en_espera']);
  assert.deepEqual(await scan(OSC, 't2'), [409, 'sin_estudiante'], 'la espera es por terminal');
  assert.deepEqual(await scan(OSC), [200, 'prestamo']);
  assert.deepEqual(await scan(OSC), [409, 'sin_estudiante'], 'no debe devolverse solo');
  const activos = (await api('GET', '/api/prestamos/activos')).datos;
  assert.deepEqual(activos.map((p) => [p.codigo_inventario, p.estudiante]), [['M1', 'Ana']]);

  await scan(ANA);
  assert.deepEqual(await scan(OSC), [200, 'devolucion']);
  assert.equal((await api('GET', '/api/prestamos/activos')).datos.length, 0);
});

test('la espera del estudiante expira', async () => {
  await scan(ANA);
  await new Promise((ok) => setTimeout(ok, ESPERA_MS + 50));
  assert.deepEqual(await scan(OSC), [409, 'sin_estudiante']);
});

test('equipo en mantenimiento no se presta', async () => {
  const ruta = `/api/equipos/${osc.id}/estado`;
  assert.equal((await api('PUT', ruta, { estado: 'mantenimiento' })).status, 200);
  await scan(ANA);
  assert.deepEqual(await scan(OSC), [409, 'en_mantenimiento']);
  assert.equal((await api('PUT', ruta, { estado: 'prestado' })).status, 400);
  assert.equal((await api('PUT', ruta, { estado: 'disponible' })).status, 200);
});

test('equipo de otro estudiante y reasignación de tarjeta', async () => {
  const tarjeta = (id, nfc_uid) => api('PUT', `/api/estudiantes/${id}/tarjeta`, { nfc_uid });
  assert.equal((await tarjeta(luis.id, LIBRE)).status, 200);
  assert.equal((await tarjeta(luis.id, OSC)).status, 409, 'un tag de equipo no sirve de tarjeta');

  await scan(ANA);
  await scan(OSC);
  await scan(LIBRE);
  assert.deepEqual(await scan(OSC), [409, 'prestado_a_otro']);
  assert.equal((await api('PUT', `/api/equipos/${osc.id}/estado`, { estado: 'disponible' })).status, 409);
  assert.equal((await tarjeta(luis.id, ANA)).datos.error, 'prestamos_activos');
  assert.equal((await tarjeta(ana.id, null)).datos.error, 'prestamos_activos');

  await scan(ANA);
  assert.deepEqual(await scan(OSC), [200, 'devolucion']);

  // Reasignar mientras Ana está en espera no debe prestarle a Ana.
  await scan(ANA);
  assert.equal((await tarjeta(luis.id, ANA)).datos.nfc_uid, ANA);
  assert.deepEqual(await scan(OSC), [409, 'sin_estudiante']);
  const { rows } = await pool.query('SELECT DISTINCT estudiante_id FROM prestamos');
  assert.deepEqual(rows, [{ estudiante_id: ana.id }], 'el historial sigue siendo de Ana');
});

test('equipo sin tag: se registra, se etiqueta y se presta', async () => {
  const TAG = '04E3E3E3E3E3E3';
  const { status, datos: eq } = await api('POST', '/api/equipos', { codigo_inventario: 'M3', nombre: 'Ponchadora', categoria: 'PON' });
  assert.deepEqual([status, eq.nfc_uid], [201, null]);
  const tag = (nfc_uid, id = eq.id) => api('PUT', `/api/equipos/${id}/tag`, { nfc_uid });
  const repetido = await tag(OSC);
  assert.deepEqual([repetido.status, repetido.datos.campo], [409, 'nfc_uid'], 'tag de otro equipo');
  assert.equal((await tag(ANA)).datos.error, 'uid_en_uso', 'tarjeta de estudiante');
  assert.equal((await tag(TAG, 999999)).status, 404);
  assert.equal((await tag(TAG)).datos.nfc_uid, TAG);
  await scan(ANA);
  assert.deepEqual(await scan(TAG), [200, 'prestamo']);
  assert.equal((await tag(null)).datos.error, 'equipo_prestado');
  await scan(ANA);
  assert.deepEqual(await scan(TAG), [200, 'devolucion']);
  assert.equal((await tag(null)).datos.nfc_uid, null);
});

test('dos terminales a la vez: un solo préstamo', async () => {
  await api('POST', '/api/estudiantes', { carnet: '3', nombre_completo: 'Eva', nfc_uid: '04CCCCCCCCCCCC' });
  await scan(ANA, 't1'); // la tarjeta ANA ahora es de Luis
  await scan('04CCCCCCCCCCCC', 't2');
  const r = await Promise.all([scan(GEN, 't1'), scan(GEN, 't2')]);
  assert.deepEqual(r.map(([s]) => s).sort(), [200, 409]);
});
