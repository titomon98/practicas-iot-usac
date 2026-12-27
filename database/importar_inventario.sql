-- Importa database/inventario.csv a la tabla equipos. Desde la raíz del repo:
--   psql -d prestamos -f database/importar_inventario.sql
--
-- Columnas en el orden de inventario.ejemplo.csv, separadas por comas, en UTF-8.
-- Se puede repetir: un código que ya existe actualiza sus datos descriptivos y
-- conserva su tag, su estado y sus préstamos. No borra equipos. Si algo falla,
-- no se guarda nada.
\set ON_ERROR_STOP on
\set QUIET on
SET client_encoding = 'UTF8';
BEGIN;

CREATE TEMP TABLE carga (
    fila SERIAL, codigo_inventario TEXT, nombre TEXT, categoria TEXT, marca TEXT, modelo TEXT, serie TEXT
) ON COMMIT DROP;

\copy carga (codigo_inventario, nombre, categoria, marca, modelo, serie) FROM 'database/inventario.csv' WITH (FORMAT csv, HEADER true)

UPDATE carga SET
    codigo_inventario = NULLIF(TRIM(codigo_inventario), ''),
    nombre            = NULLIF(TRIM(nombre), ''),
    categoria         = NULLIF(UPPER(TRIM(categoria)), ''),
    marca             = NULLIF(TRIM(marca), ''),
    modelo            = NULLIF(TRIM(modelo), ''),
    serie             = NULLIF(TRIM(serie), '');

-- Filas vacías que Excel suele dejar al final
DELETE FROM carga
WHERE COALESCE(codigo_inventario, nombre, categoria, marca, modelo, serie) IS NULL;

DO $$
DECLARE detalle TEXT;
BEGIN
    SELECT string_agg((fila + 1)::text, ', ' ORDER BY fila) INTO detalle
    FROM carga WHERE codigo_inventario IS NULL OR nombre IS NULL OR categoria IS NULL;
    IF detalle IS NOT NULL THEN
        RAISE EXCEPTION 'Falta código, nombre o categoría en las filas: %', detalle;
    END IF;

    SELECT string_agg(codigo_inventario, ', ') INTO detalle
    FROM (SELECT codigo_inventario FROM carga GROUP BY 1 HAVING COUNT(*) > 1 ORDER BY 1) d;
    IF detalle IS NOT NULL THEN
        RAISE EXCEPTION 'Códigos de inventario repetidos en el CSV: %', detalle;
    END IF;
END $$;

SELECT COUNT(*) FILTER (WHERE e.id IS NULL)     AS nuevos,
       COUNT(*) FILTER (WHERE e.id IS NOT NULL) AS actualizados
FROM carga c LEFT JOIN equipos e USING (codigo_inventario);

INSERT INTO equipos (codigo_inventario, nombre, categoria, marca, modelo, serie)
SELECT codigo_inventario, nombre, categoria, marca, modelo, serie FROM carga ORDER BY fila
ON CONFLICT (codigo_inventario) DO UPDATE SET
    nombre = EXCLUDED.nombre, categoria = EXCLUDED.categoria,
    marca = EXCLUDED.marca, modelo = EXCLUDED.modelo, serie = EXCLUDED.serie;

COMMIT;
