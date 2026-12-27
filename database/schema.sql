-- =====================================================
-- Esquema de base de datos
-- Sistema IoT de Registro y Control de Préstamo de Equipo
-- Laboratorio de Prototipos - Universidad Mesoamericana
-- =====================================================

CREATE TABLE estudiantes (
    id              SERIAL PRIMARY KEY,
    carnet          VARCHAR(20) UNIQUE NOT NULL,
    nombre_completo VARCHAR(150) NOT NULL,
    correo          VARCHAR(150),
    telefono        VARCHAR(20),
    nfc_uid         VARCHAR(32) UNIQUE,            -- UID de la tarjeta NTAG215 que tiene ahora; NULL = sin tarjeta
    fecha_registro  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    activo          BOOLEAN DEFAULT TRUE
);

CREATE TABLE equipos (
    id                  SERIAL PRIMARY KEY,
    codigo_inventario   VARCHAR(30) UNIQUE NOT NULL,   -- ej. 'MESO 1448'
    nombre              VARCHAR(150) NOT NULL,          -- ej. 'Osciloscopio digital'
    categoria           VARCHAR(80) NOT NULL,           -- ej. 'OSCILOSCOPIO'
    marca               VARCHAR(80),
    modelo              VARCHAR(80),
    serie               VARCHAR(80),
    nfc_uid             VARCHAR(32) UNIQUE,             -- UID de su tag NTAG213; NULL = aún sin etiquetar
    estado              VARCHAR(20) DEFAULT 'disponible' -- 'disponible' | 'prestado' | 'mantenimiento'
        CHECK (estado IN ('disponible','prestado','mantenimiento')),
    fecha_ingreso       TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE prestamos (
    id                      SERIAL PRIMARY KEY,
    estudiante_id           INTEGER NOT NULL REFERENCES estudiantes(id),
    equipo_id               INTEGER NOT NULL REFERENCES equipos(id),
    fecha_prestamo          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    fecha_devolucion_est    TIMESTAMP,                  -- opcional: límite esperado
    fecha_devolucion_real   TIMESTAMP,                  -- NULL mientras está prestado
    estado                  VARCHAR(20) DEFAULT 'activo' -- 'activo' | 'devuelto' (vencido se calcula en la vista)
        CHECK (estado IN ('activo','devuelto'))
);

-- Evita que un mismo equipo tenga dos préstamos activos al mismo tiempo
CREATE UNIQUE INDEX idx_un_prestamo_activo_por_equipo
    ON prestamos (equipo_id)
    WHERE estado = 'activo';

-- Vista para el dashboard en tiempo real: qué está prestado y quién lo tiene
CREATE VIEW vista_prestamos_activos AS
SELECT
    p.id            AS prestamo_id,
    e.codigo_inventario,
    e.nombre        AS equipo,
    e.categoria,
    s.carnet,
    s.nombre_completo AS estudiante,
    p.fecha_prestamo,
    EXTRACT(EPOCH FROM (NOW() - p.fecha_prestamo))/3600 AS horas_prestado,
    COALESCE(p.fecha_devolucion_est < NOW(), FALSE) AS vencido
FROM prestamos p
JOIN equipos e ON e.id = p.equipo_id
JOIN estudiantes s ON s.id = p.estudiante_id
WHERE p.estado = 'activo'
ORDER BY p.fecha_prestamo;

-- Vista rápida de conteo de existencias por categoría
CREATE VIEW vista_existencias_por_categoria AS
SELECT
    categoria,
    COUNT(*) AS total,
    COUNT(*) FILTER (WHERE estado = 'disponible') AS disponibles,
    COUNT(*) FILTER (WHERE estado = 'prestado')   AS prestados
FROM equipos
GROUP BY categoria;
