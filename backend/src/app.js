import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';

const DASHBOARD = fileURLToPath(new URL('../../dashboard', import.meta.url));

class ErrorApi extends Error {
  constructor(status, codigo, mensaje) {
    super(mensaje);
    this.status = status;
    this.codigo = codigo;
  }
}

// Errores de Postgres causados por los datos recibidos, no por el servidor.
const ERRORES_PG = {
  23505: [409, 'duplicado', 'Ya existe un registro con ese valor'],
  '22P02': [400, 'dato_invalido', 'Formato de dato inválido'],
  22003: [400, 'dato_invalido', 'Número fuera de rango'],
  22001: [400, 'dato_invalido', 'Texto demasiado largo'],
};

const CAMPOS_UNICOS = { carnet: 'carné', codigo_inventario: 'código de inventario', nfc_uid: 'UID' };

function texto(cuerpo, campo, { opcional = false } = {}) {
  const valor = cuerpo?.[campo];
  if (opcional && (valor === undefined || valor === null || valor === '')) return null;
  if (typeof valor !== 'string' || !valor.trim()) {
    throw new ErrorApi(400, 'dato_invalido', `Falta el campo "${campo}"`);
  }
  return valor.trim();
}

// Mismo formato que envía el firmware: hexadecimal en mayúsculas, 4, 7 o 10 bytes.
function leerUid(cuerpo, campo, opciones) {
  const uid = texto(cuerpo, campo, opciones)?.toUpperCase() ?? null;
  if (uid !== null && !/^([0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/.test(uid)) {
    throw new ErrorApi(400, 'uid_invalido', 'El UID debe ser hexadecimal de 4, 7 o 10 bytes');
  }
  return uid;
}

async function transaccion(pool, fn) {
  const db = await pool.connect();
  let fallo;
  try {
    await db.query('BEGIN');
    const resultado = await fn(db);
    await db.query('COMMIT');
    return resultado;
  } catch (err) {
    await db.query('ROLLBACK').catch((e) => { fallo = e; });
    throw err;
  } finally {
    db.release(fallo); // con error, descarta la conexión en vez de reutilizarla
  }
}

// Un UID no puede ser a la vez tarjeta de estudiante y tag de equipo.
async function exigirUidLibreEn(db, tabla, uid) {
  if (uid === null) return;
  const { rowCount } = await db.query(`SELECT 1 FROM ${tabla} WHERE nfc_uid = $1`, [uid]);
  if (rowCount) throw new ErrorApi(409, 'uid_en_uso', `Ese UID ya está registrado en ${tabla}`);
}

const hash = (s) => createHash('sha256').update(s).digest();

function exigirClave(clave) {
  const esperada = hash(clave);
  return (req, res, next) => {
    if (!timingSafeEqual(hash(req.get('X-API-Key') ?? ''), esperada)) {
      throw new ErrorApi(401, 'no_autorizado', 'X-API-Key inválida o ausente');
    }
    next();
  };
}

export function crearApp({ pool, adminKey, terminalKey, esperaMs = 15_000 }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
    });
    next();
  });
  app.use(express.static(DASHBOARD));
  app.use(express.json());

  // reader_id -> { id, uid, expira }
  // ponytail: en memoria, sirve con un solo proceso; pasar a tabla si se corre más de uno.
  const enEspera = new Map();

  app.post('/api/scan', exigirClave(terminalKey), async (req, res) => {
    const uid = leerUid(req.body, 'uid');
    const lector = texto(req.body, 'reader_id');

    const { rows: [estudiante] } = await pool.query(
      'SELECT id, carnet, nombre_completo FROM estudiantes WHERE nfc_uid = $1', [uid]);
    if (estudiante) {
      enEspera.set(lector, { id: estudiante.id, uid, expira: Date.now() + esperaMs });
      return res.json({
        ok: true, accion: 'estudiante_en_espera', estudiante,
        mensaje: `Hola ${estudiante.nombre_completo}, acerca el equipo`,
      });
    }

    // Cada tap de tarjeta vale para un solo equipo: si el tag se queda sobre el
    // lector, la segunda lectura no convierte el préstamo en devolución.
    const espera = enEspera.get(lector);
    enEspera.delete(lector);

    const resultado = await transaccion(pool, async (db) => {
      // Orden de bloqueo: estudiante y luego equipo.
      const vigente = espera && espera.expira > Date.now();
      const { rows: [est] } = vigente
        ? await db.query(
          'SELECT id, carnet, nombre_completo, activo FROM estudiantes WHERE id = $1 AND nfc_uid = $2 FOR UPDATE',
          [espera.id, espera.uid])
        : { rows: [] };
      const { rows: [equipo] } = await db.query(
        'SELECT id, codigo_inventario, nombre, estado FROM equipos WHERE nfc_uid = $1 FOR UPDATE', [uid]);

      if (!equipo) throw new ErrorApi(404, 'uid_desconocido', `UID ${uid} no registrado`);
      if (!est) throw new ErrorApi(409, 'sin_estudiante', 'Tap primero tu tarjeta');
      if (equipo.estado === 'mantenimiento') {
        throw new ErrorApi(409, 'en_mantenimiento', `${equipo.nombre} está en mantenimiento`);
      }

      let accion;
      if (equipo.estado === 'disponible') {
        if (!est.activo) throw new ErrorApi(403, 'estudiante_inactivo', 'El estudiante está inactivo');
        await db.query('INSERT INTO prestamos (estudiante_id, equipo_id) VALUES ($1, $2)', [est.id, equipo.id]);
        accion = 'prestamo';
      } else {
        const { rowCount } = await db.query(
          `UPDATE prestamos SET estado = 'devuelto', fecha_devolucion_real = NOW()
           WHERE equipo_id = $1 AND estudiante_id = $2 AND estado = 'activo'`, [equipo.id, est.id]);
        if (!rowCount) {
          throw new ErrorApi(409, 'prestado_a_otro', `${equipo.nombre} está prestado a otro estudiante`);
        }
        accion = 'devolucion';
      }
      await db.query('UPDATE equipos SET estado = $1 WHERE id = $2',
        [accion === 'prestamo' ? 'prestado' : 'disponible', equipo.id]);

      return {
        ok: true, accion,
        mensaje: `${accion === 'prestamo' ? 'Préstamo' : 'Devolución'} de ${equipo.nombre} registrado para ${est.nombre_completo}`,
        estudiante: { id: est.id, carnet: est.carnet, nombre_completo: est.nombre_completo },
        equipo: { id: equipo.id, codigo_inventario: equipo.codigo_inventario, nombre: equipo.nombre },
      };
    });
    res.json(resultado);
  });

  // ---- Rutas administrativas: todo lo que sigue exige la clave de administrador ----
  app.use('/api', exigirClave(adminKey));

  app.get('/api/estudiantes', async (req, res) => {
    res.json((await pool.query('SELECT * FROM estudiantes ORDER BY nombre_completo')).rows);
  });

  app.post('/api/estudiantes', async (req, res) => {
    const uid = leerUid(req.body, 'nfc_uid', { opcional: true });
    await exigirUidLibreEn(pool, 'equipos', uid);
    const { rows } = await pool.query(
      `INSERT INTO estudiantes (carnet, nombre_completo, correo, telefono, nfc_uid)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [texto(req.body, 'carnet'), texto(req.body, 'nombre_completo'),
        texto(req.body, 'correo', { opcional: true }), texto(req.body, 'telefono', { opcional: true }), uid]);
    res.status(201).json(rows[0]);
  });

  // Asigna una tarjeta del pool a un estudiante; { "nfc_uid": null } se la retira.
  app.put('/api/estudiantes/:id/tarjeta', async (req, res) => {
    if (req.body?.nfc_uid === undefined) throw new ErrorApi(400, 'dato_invalido', 'Falta el campo "nfc_uid"');
    const uid = leerUid(req.body, 'nfc_uid', { opcional: true });

    const actualizado = await transaccion(pool, async (db) => {
      await exigirUidLibreEn(db, 'equipos', uid);
      const { rows } = await db.query(
        'SELECT id, nfc_uid FROM estudiantes WHERE id = $1 OR nfc_uid = $2 ORDER BY id FOR UPDATE',
        [req.params.id, uid]);
      const destino = rows.find((e) => e.id === Number(req.params.id));
      if (!destino) throw new ErrorApi(404, 'no_encontrado', 'Estudiante no encontrado');

      // Quien se queda sin tarjeta: el dueño anterior, o el propio estudiante si se le retira.
      const pierde = uid === null ? destino : rows.find((e) => e.id !== destino.id);
      if (pierde) {
        const { rowCount } = await db.query(
          "SELECT 1 FROM prestamos WHERE estudiante_id = $1 AND estado = 'activo' LIMIT 1", [pierde.id]);
        if (rowCount) {
          throw new ErrorApi(409, 'prestamos_activos', 'Quien tiene la tarjeta debe devolver sus equipos primero');
        }
        await db.query('UPDATE estudiantes SET nfc_uid = NULL WHERE id = $1', [pierde.id]);
      }
      return (await db.query('UPDATE estudiantes SET nfc_uid = $1 WHERE id = $2 RETURNING *', [uid, destino.id])).rows[0];
    });
    res.json(actualizado);
  });

  app.get('/api/equipos', async (req, res) => {
    res.json((await pool.query('SELECT * FROM equipos ORDER BY codigo_inventario')).rows);
  });

  app.post('/api/equipos', async (req, res) => {
    const uid = leerUid(req.body, 'nfc_uid', { opcional: true });
    await exigirUidLibreEn(pool, 'estudiantes', uid);
    const { rows } = await pool.query(
      `INSERT INTO equipos (codigo_inventario, nombre, categoria, marca, modelo, serie, nfc_uid)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [texto(req.body, 'codigo_inventario'), texto(req.body, 'nombre'), texto(req.body, 'categoria'),
        ...['marca', 'modelo', 'serie'].map((c) => texto(req.body, c, { opcional: true })), uid]);
    res.status(201).json(rows[0]);
  });

  // Un UPDATE de equipos no tocó filas: o no existe, o lo impidió un préstamo abierto.
  async function errorEquipo(id) {
    const { rowCount } = await pool.query('SELECT 1 FROM equipos WHERE id = $1', [id]);
    return rowCount
      ? new ErrorApi(409, 'equipo_prestado', 'El equipo está prestado; primero debe devolverse')
      : new ErrorApi(404, 'no_encontrado', 'Equipo no encontrado');
  }

  // Pega un tag a un equipo; { "nfc_uid": null } lo retira. Sin tag no se podría
  // devolver, así que no se retira mientras esté prestado.
  app.put('/api/equipos/:id/tag', async (req, res) => {
    if (req.body?.nfc_uid === undefined) throw new ErrorApi(400, 'dato_invalido', 'Falta el campo "nfc_uid"');
    const uid = leerUid(req.body, 'nfc_uid', { opcional: true });
    await exigirUidLibreEn(pool, 'estudiantes', uid);
    const { rows: [equipo] } = await pool.query(
      `UPDATE equipos SET nfc_uid = $1
       WHERE id = $2 AND ($1::text IS NOT NULL OR estado <> 'prestado') RETURNING *`, [uid, req.params.id]);
    if (!equipo) throw await errorEquipo(req.params.id);
    res.json(equipo);
  });

  // 'prestado' solo lo pone /api/scan, para que siempre exista su préstamo.
  app.put('/api/equipos/:id/estado', async (req, res) => {
    const estado = texto(req.body, 'estado');
    if (!['disponible', 'mantenimiento'].includes(estado)) {
      throw new ErrorApi(400, 'dato_invalido', 'El estado debe ser "disponible" o "mantenimiento"');
    }
    const { rows: [equipo] } = await pool.query(
      "UPDATE equipos SET estado = $1 WHERE id = $2 AND estado <> 'prestado' RETURNING *", [estado, req.params.id]);
    if (!equipo) throw await errorEquipo(req.params.id);
    res.json(equipo);
  });

  app.get('/api/prestamos/activos', async (req, res) => {
    res.json((await pool.query('SELECT * FROM vista_prestamos_activos')).rows);
  });

  app.get('/api/existencias', async (req, res) => {
    // COUNT devuelve bigint, que pg entrega como texto.
    res.json((await pool.query(
      `SELECT categoria, total::int, disponibles::int, prestados::int
       FROM vista_existencias_por_categoria ORDER BY categoria`)).rows);
  });

  app.use((req, res) => {
    res.status(404).json({ ok: false, error: 'ruta_no_encontrada', mensaje: 'Ruta no encontrada' });
  });

  // Express reconoce este manejador por sus 4 parámetros; no quitar "next".
  app.use((err, req, res, next) => {
    let { status, codigo, message: mensaje } = err;
    if (ERRORES_PG[err.code]) [status, codigo, mensaje] = ERRORES_PG[err.code];
    // El nombre de la restricción dice qué campo se repitió (p. ej. equipos_nfc_uid_key).
    const campo = err.code === '23505' ? Object.keys(CAMPOS_UNICOS).find((c) => err.constraint?.endsWith(`_${c}_key`)) : undefined;
    if (campo) mensaje = `Ese ${CAMPOS_UNICOS[campo]} ya está registrado`;
    if (!status || status >= 500) {
      console.error(err);
      [status, codigo, mensaje] = [500, 'error_interno', 'Error interno del servidor'];
    }
    res.status(status).json({ ok: false, error: codigo ?? 'solicitud_invalida', mensaje, campo });
  });

  return app;
}
