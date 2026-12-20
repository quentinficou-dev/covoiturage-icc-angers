// Copie les données d'une base SQLite locale existante vers Turso/libSQL.
// Usage: LOCAL_DB_FILE=./data/covoiturage.sqlite TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... node scripts/migrate-local-to-turso.js
const path = require('node:path');
const { createClient } = require('@libsql/client');
require('dotenv').config();

const sourceUrl = `file:${path.resolve(process.env.LOCAL_DB_FILE || './data/covoiturage.sqlite')}`;
const targetUrl = process.env.TURSO_DATABASE_URL;
const targetToken = process.env.TURSO_AUTH_TOKEN;
if (!targetUrl || !targetToken) {
  console.error('TURSO_DATABASE_URL et TURSO_AUTH_TOKEN sont obligatoires.');
  process.exit(1);
}
const source = createClient({ url: sourceUrl });
const target = createClient({ url: targetUrl, authToken: targetToken });
const tables = ['users', 'sessions', 'registrations', 'rides', 'bookings'];

(async () => {
  try {
    await target.execute('PRAGMA foreign_keys = ON');
    // Le schéma doit être créé par le démarrage de l'application avant la migration.
    for (const table of tables) {
      const rows = (await source.execute(`SELECT * FROM ${table}`)).rows;
      if (!rows.length) {
        console.log(`${table}: aucune ligne`);
        continue;
      }
      const columns = Object.keys(rows[0]);
      const sql = `INSERT OR REPLACE INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`;
      const statements = rows.map(row => ({ sql, args: columns.map(column => row[column]) }));
      for (let i = 0; i < statements.length; i += 100) {
        await target.batch(statements.slice(i, i + 100), 'write');
      }
      console.log(`${table}: ${rows.length} ligne(s) copiée(s)`);
    }
    console.log('Migration terminée. Vérifiez les données avant de basculer le trafic.');
  } catch (error) {
    console.error('Échec de la migration :', error);
    process.exitCode = 1;
  } finally {
    await source.close();
    await target.close();
  }
})();
