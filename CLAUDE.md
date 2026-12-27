# Sistema IoT de Registro y Control de Préstamo de Equipo
Laboratorio de Prototipos — Universidad Mesoamericana

## Contexto del proyecto

Este repositorio es la práctica profesional de José Arturo Monterroso Muñoz
(carné 999020273) para la Maestría en Ingeniería para la Industria con
Especialidad en Ciencias de la Computación (USAC). La práctica cubre 250
horas y está autorizada por la Universidad Mesoamericana, institución
donde el maestrando labora.

**Problema que resuelve:** el Laboratorio de Prototipos no tiene forma
digital de saber qué equipo está prestado, a quién, desde cuándo, y si ya
fue devuelto. El inventario actual es de ~271 activos, de los cuales ~99
son equipo portátil susceptible de préstamo (osciloscopios, generadores de
onda, ponchadoras, peladoras, analizadores de espectro, etc.).

**Decisión de alcance importante:** el sistema NO detecta automáticamente
cuando alguien saca un equipo sin autorización (eso requeriría antenas
RFID de arco o sensores en cada puerta/gabinete — fuera de alcance). El
flujo es por **tap intencional en una terminal operada por el
administrador del laboratorio**: se tapa la tarjeta del estudiante y
luego el tag del equipo, y el sistema registra el préstamo o la
devolución según corresponda.

## Hardware confirmado (BOM)

| Componente | Cantidad | Nota |
|---|---|---|
| ESP32 DevKitC (ESP32-WROOM-32D, 38 pines) | 3 | 1 terminal real + 1 para pruebas de firmware + 1 de repuesto |
| Módulo lector PN532 (I2C) | 3 | Uno por cada ESP32, misma lógica de repuesto/pruebas |
| Tags NTAG213 adhesivos (equipo) | 120 | Cubre 99 equipos actuales + ~21 de repuesto/crecimiento |
| Tarjetas NTAG215 transparentes (personas) | 30 | Pool reasignable, no una tarjeta fija por estudiante (ver abajo) |

**Decisión de diseño — tarjetas de estudiante como pool reasignable:**
la facultad tiene ~300 estudiantes, pero trabajan en grupos de 4-5 y los
que usan el préstamo a la vez son ~15-20. Por eso las tarjetas NTAG215
NO se asignan de forma permanente a cada estudiante; son un pool físico
que el administrador reasigna en la tabla `estudiantes` (actualiza qué
carné/nombre corresponde a cada `nfc_uid`) según quién la tenga en ese
momento, igual que las tarjetas de préstamo de laptops en una
biblioteca. Esto evita comprar 300 tarjetas para una población activa
real de 15-20 personas simultáneas.

## Arquitectura

```
[Tarjeta NFC estudiante]  [Tag NFC equipo]
            \                    /
             \                  /
          Terminal: ESP32 + lector PN532 (I2C)
                       |
                  HTTP POST /api/scan
                       |
                   Backend (API)
                       |
                 Base de datos (Postgres)
                       |
              Dashboard web (tiempo real)
```

## Stack tecnológico

- **Firmware**: ESP32 + PlatformIO (framework Arduino en C++). Se eligió
  PlatformIO sobre el Arduino IDE clásico para tener estructura de
  proyecto versionable y separación de credenciales. Se descartó PIC por
  no traer WiFi/TCP integrado — hubiera significado escribir drivers de
  bajo nivel sin aportar valor al objetivo de la práctica.
- **Lector NFC**: PN532 (modo I2C). Lee UIDs de tags NTAG213 (equipo) y
  tarjetas NTAG215 (estudiantes) — ambos tipos Mifare/ISO14443A, se usa
  solo el UID, no se escribe nada en los tags.
- **Backend**: Node.js + Express + PostgreSQL (`pg`). *(Punto de partida
  propuesto — ajustable si se prefiere otro stack; aún no implementado.)*
- **Base de datos**: PostgreSQL. Esquema en `database/schema.sql`.
- **Dashboard**: pendiente de definir (propuesta: React simple o panel
  server-rendered, consumiendo el mismo backend).

## Estructura del repositorio

```
firmware/
  platformio.ini
  include/
    config.h.example   -> copiar como config.h (gitignored) con credenciales reales
  src/
    main.cpp            -> firmware de la terminal ESP32 + PN532
database/
  schema.sql            -> tablas: estudiantes, equipos, prestamos + vistas
backend/                -> (por crear)
dashboard/              -> (por crear)
docs/
  propuesta-practica.pdf (opcional, documentación académica)
```

## Cómo compilar y subir el firmware

```bash
cd firmware
cp include/config.h.example include/config.h
# editar config.h con el SSID/password reales y la URL del backend
pio run                  # compila
pio run -t upload        # sube al ESP32
pio device monitor       # ver logs por serial (115200 baudios)
```

## Modelo de datos (resumen)

- `estudiantes`: carné, nombre, nfc_uid (UID de su tarjeta NTAG215)
- `equipos`: código de inventario, categoría, nfc_uid (UID de su tag
  NTAG213), estado (`disponible` | `prestado` | `mantenimiento`)
- `prestamos`: estudiante_id, equipo_id, fecha_prestamo,
  fecha_devolucion_real, estado (`activo` | `devuelto` | `vencido`).
  Restricción: un equipo no puede tener dos préstamos `activo` a la vez.
- Vistas: `vista_prestamos_activos` (para el dashboard en tiempo real),
  `vista_existencias_por_categoria`.

## Lógica de la API (pendiente de implementar)

`POST /api/scan { uid, reader_id }` debe:
1. Buscar el UID en `estudiantes`. Si existe, guardar como "estudiante en
   espera" para esa `reader_id` (con expiración corta, ej. 15s).
2. Si el UID no está en `estudiantes`, buscarlo en `equipos`.
   - Si hay un estudiante en espera para esa terminal:
     - Si el equipo está `disponible` → crear préstamo, marcar equipo
       `prestado`.
     - Si el equipo está `prestado` y el préstamo activo es de ese mismo
       estudiante → cerrar préstamo (`fecha_devolucion_real = now()`),
       marcar equipo `disponible`.
   - Si no hay estudiante en espera → responder error "tap primero tu
     tarjeta".
3. Responder JSON con el resultado para que el firmware lo loguee (y a
   futuro, para feedback en una pantalla/LED en la terminal).

## Hoja de ruta (13 fases, 250 horas — ver propuesta de práctica)

| Fase | Descripción | Horas | Estado |
|---|---|---|---|
| 1 | Requerimientos e inventario | 15 | Hecho |
| 2 | Arquitectura de la solución | 15 | Hecho |
| 3 | Modelo de base de datos | 12 | Hecho (`database/schema.sql`) |
| 4 | Selección de tecnología NFC | 15 | Hecho (PN532 + NTAG213/215) |
| 5 | Backend / API | 40 | Pendiente |
| 6 | Firmware IoT | 28 | En progreso (`firmware/`) |
| 7 | Dashboard administrativo | 38 | Pendiente |
| 8 | Reportes y notificaciones | 14 | Pendiente |
| 9 | Etiquetado e ingreso del inventario real | 15 | Pendiente |
| 10 | Pruebas de integración | 18 | Pendiente |
| 11 | Documentación | 14 | Pendiente |
| 12 | Capacitación al personal | 8 | Pendiente |
| 13 | Ajustes finales y entrega | 18 | Pendiente |

## Convenciones

- Comentarios y nombres de variables de dominio (estudiante, equipo,
  prestamo) en español, para que coincida con la documentación académica
  entregada a la universidad. Nombres de funciones/infraestructura
  pueden ir en inglés si es más natural (ej. librerías).
- No comitear `firmware/include/config.h`, `backend/.env`, ni ninguna
  credencial real. Usar los archivos `.example` como plantilla.
- Cada fase de la hoja de ruta de arriba corresponde a una rama o a un
  conjunto de commits identificable, para poder justificar las horas
  de práctica ante la universidad si se solicita.