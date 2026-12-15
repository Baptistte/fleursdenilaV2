/* Anonymise les données clients d'une base de DÉVELOPPEMENT (copie de la production) :
   noms, téléphones, emails, adresses, commentaires, demandes de devis, historique d'emails.
   Les produits, catégories, créneaux, montants et statuts sont conservés pour les tests.

   Usage (sur l'environnement Railway « development ») :
     node scripts/anonymize-dev.js --confirmer-dev
   Refuse de s'exécuter sur l'environnement Railway « production ». */
const path = require('path');

if (process.env.RAILWAY_ENVIRONMENT_NAME === 'production') {
  console.error('Refusé : environnement de production.');
  process.exit(1);
}
if (!process.argv.includes('--confirmer-dev')) {
  console.error('Ajoutez --confirmer-dev pour confirmer qu\'il s\'agit d\'une base de développement.');
  process.exit(1);
}

const Database = require('better-sqlite3');
const db = new Database(process.env.DB_PATH || path.join(__dirname, '..', 'db', 'fleurs-de-nila.sqlite'));

const anonymize = db.transaction(() => {
  const orders = db.prepare('SELECT id, customer_address FROM orders').all();
  const upd = db.prepare(`UPDATE orders SET customer_name = ?, customer_email = '', customer_phone = '0600000000',
    customer_address = ?, customer_note = '', invoice_info = '', recipient_name = '', recipient_phone = '' WHERE id = ?`);
  for (const o of orders) {
    let address = null;
    if (o.customer_address) {
      try {
        const a = JSON.parse(o.customer_address);
        address = JSON.stringify({ ...a, street: '1 rue de Test', extra: null });
      } catch { address = null; }
    }
    upd.run(`Client test ${o.id}`, address, o.id);
  }
  const quotes = db.prepare(`UPDATE quote_requests SET name = 'Demande test ' || id, phone = NULL, email = NULL,
    message = 'Message anonymisé', event_date = NULL`).run().changes;
  const messages = db.prepare('DELETE FROM messages').run().changes;
  return { orders: orders.length, quotes, messages };
});

const r = anonymize();
console.log(`Anonymisé : ${r.orders} commande(s), ${r.quotes} demande(s) de devis ; ${r.messages} email(s) d'historique supprimé(s).`);
