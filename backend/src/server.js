import pg from 'pg';
import { crearApp } from './app.js';

const { DATABASE_URL, ADMIN_API_KEY, TERMINAL_API_KEY, PORT = 3000 } = process.env;
if (!DATABASE_URL || !ADMIN_API_KEY || !TERMINAL_API_KEY) {
  console.error('Faltan DATABASE_URL, ADMIN_API_KEY o TERMINAL_API_KEY en backend/.env');
  process.exit(1);
}

if (ADMIN_API_KEY === TERMINAL_API_KEY) {
  console.error('ADMIN_API_KEY y TERMINAL_API_KEY deben ser distintas');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DATABASE_URL });
// Sin este manejador, perder una conexión inactiva tumba el proceso.
pool.on('error', (err) => console.error('Conexión a Postgres perdida:', err.message));

crearApp({ pool, adminKey: ADMIN_API_KEY, terminalKey: TERMINAL_API_KEY }).listen(PORT, (err) => {
  if (err) throw err;
  console.log(`API de préstamos en el puerto ${PORT}`);
});
