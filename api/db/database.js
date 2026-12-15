const Database = require('better-sqlite3');
const path = require('path');
const crypto = require('crypto');

// En prod/test (Railway), DB_PATH pointe vers le volume persistant (ex. /data/fleurs-de-nila.sqlite)
const db = new Database(process.env.DB_PATH || path.join(__dirname, 'fleurs-de-nila.sqlite'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    price REAL NOT NULL,
    images TEXT DEFAULT '[]',
    options TEXT DEFAULT '[]',
    stock INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    category_id INTEGER DEFAULT NULL,
    vat_rate REAL NOT NULL DEFAULT 20,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
  );

  -- Catégories du catalogue (permanentes, saisonnières, deuil…). Un produit
  -- appartient à au plus une catégorie (category_id sur products) ; la
  -- supprimer ne supprime pas ses produits, elle les décatégorise (SET NULL).
  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL DEFAULT 'permanente' CHECK(type IN ('permanente', 'saisonniere', 'speciale')),
    position INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    reserved_until TEXT DEFAULT NULL,
    order_id INTEGER DEFAULT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(id)
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sumup_checkout_id TEXT,
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    customer_phone TEXT,
    customer_address TEXT,
    slot_id INTEGER,
    items TEXT NOT NULL,
    total REAL NOT NULL,
    delivery_type TEXT NOT NULL CHECK(delivery_type IN ('delivery', 'pickup')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid', 'cancelled')),
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (slot_id) REFERENCES slots(id)
  );

  CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL
  );

  -- Sessions admin : gardées en base pour survivre aux redémarrages du serveur (chaque
  -- déploiement Railway). Seule l'empreinte SHA-256 du jeton est stockée.
  CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    admin_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS blocked_dates (
    date TEXT PRIMARY KEY
  );

  -- Journal des messages sortants (emails, et SMS à l'avenir).
  -- status : 'sent' (parti via Resend) | 'simulated' (pas de clé configurée) | 'failed'
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel TEXT NOT NULL DEFAULT 'email' CHECK(channel IN ('email', 'sms')),
    template TEXT NOT NULL,
    recipient TEXT NOT NULL,
    subject TEXT,
    order_id INTEGER,
    status TEXT NOT NULL CHECK(status IN ('sent', 'simulated', 'failed')),
    error TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Événements du tunnel de commande (amélioration continue, non affiché en admin).
  -- Ex. : 'payment_page_reached' = le client a validé son créneau et atteint l'étape paiement.
  CREATE TABLE IF NOT EXISTS checkout_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event TEXT NOT NULL,
    slot_id INTEGER,
    mode TEXT,
    cart_total REAL,
    items_count INTEGER,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Réservations temporaires de créneau (10 min) : plusieurs clients peuvent
  -- retenir le même créneau tant que sa capacité n'est pas atteinte.
  CREATE TABLE IF NOT EXISTS slot_holds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slot_id INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (slot_id) REFERENCES slots(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS calendar_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#3b82f6',
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );

  -- Demandes de devis / contact depuis la page « Nos prestations » et l'accueil
  -- (mariage, professionnel, réception, deuil, ou « autre » pour une demande ouverte).
  CREATE TABLE IF NOT EXISTS quote_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL CHECK(category IN ('mariage', 'professionnel', 'reception', 'deuil', 'autre')),
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    event_date TEXT,
    message TEXT,
    status TEXT NOT NULL DEFAULT 'nouvelle' CHECK(status IN ('nouvelle', 'traitee', 'archivee')),
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

// Migrations légères (colonnes ajoutées après la création initiale)
try { db.exec('ALTER TABLE slots ADD COLUMN reservation_token TEXT DEFAULT NULL'); } catch { /* déjà appliquée */ }
try {
  db.exec('ALTER TABLE orders ADD COLUMN validated INTEGER NOT NULL DEFAULT 0');
  // Backfill unique : les commandes payées d'avant la mise en place du workflow sont considérées validées
  db.prepare("UPDATE orders SET validated = 1 WHERE status = 'paid'").run();
} catch { /* déjà appliquée */ }
// Capacité par créneau (nb de commandes acceptées sur le même créneau).
// Les colonnes slots.reserved_until / reservation_token / order_id de l'ancien
// modèle exclusif ne sont plus utilisées (remplacées par slot_holds + comptage des commandes).
try { db.exec('ALTER TABLE slots ADD COLUMN capacity INTEGER NOT NULL DEFAULT 3'); } catch { /* déjà appliquée */ }
// Commentaire libre du client au fleuriste (distinct du message par article, joint au bouquet)
try { db.exec("ALTER TABLE orders ADD COLUMN customer_note TEXT DEFAULT ''"); } catch { /* déjà appliquée */ }
// Demande de facture au moment de la commande (case à cocher + nom/société et adresse
// de facturation facultatifs, à reprendre sur la facture)
try { db.exec('ALTER TABLE orders ADD COLUMN invoice_requested INTEGER NOT NULL DEFAULT 0'); } catch { /* déjà appliquée */ }
try { db.exec("ALTER TABLE orders ADD COLUMN invoice_info TEXT DEFAULT ''"); } catch { /* déjà appliquée */ }
// Destinataire de la livraison, quand ce n'est pas l'acheteur (bouquet offert)
try { db.exec("ALTER TABLE orders ADD COLUMN recipient_name TEXT DEFAULT ''"); } catch { /* déjà appliquée */ }
try { db.exec("ALTER TABLE orders ADD COLUMN recipient_phone TEXT DEFAULT ''"); } catch { /* déjà appliquée */ }
// Horodatage d'acceptation des CGV (preuve de l'acceptation à la commande)
try { db.exec('ALTER TABLE orders ADD COLUMN cgv_accepted_at TEXT'); } catch { /* déjà appliquée */ }
// Catégories de produits (colonne ajoutée après coup sur une base déjà en place)
try { db.exec('ALTER TABLE products ADD COLUMN category_id INTEGER DEFAULT NULL REFERENCES categories(id) ON DELETE SET NULL'); } catch { /* déjà appliquée */ }
// Taux de TVA par produit (20% par défaut à l'ajout de la colonne, voir backfill ciblé plus bas)
try { db.exec('ALTER TABLE products ADD COLUMN vat_rate REAL NOT NULL DEFAULT 20'); } catch { /* déjà appliquée */ }

// Catégorie « autre » (demande ouverte) pour quote_requests : la contrainte CHECK
// d'origine ne l'autorisait pas. SQLite ne permet pas d'altérer un CHECK existant,
// on reconstruit donc la table si elle a été créée avec l'ancienne contrainte.
try {
  const tableDef = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'quote_requests'").get();
  if (tableDef && !tableDef.sql.includes("'autre'")) {
    db.exec(`
      ALTER TABLE quote_requests RENAME TO quote_requests_old_v1;
      CREATE TABLE quote_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL CHECK(category IN ('mariage', 'professionnel', 'reception', 'deuil', 'autre')),
        name TEXT NOT NULL,
        phone TEXT,
        email TEXT,
        event_date TEXT,
        message TEXT,
        status TEXT NOT NULL DEFAULT 'nouvelle' CHECK(status IN ('nouvelle', 'traitee', 'archivee')),
        created_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO quote_requests SELECT * FROM quote_requests_old_v1;
      DROP TABLE quote_requests_old_v1;
    `);
  }
} catch (e) {
  console.error('Erreur lors de la migration de quote_requests (catégorie « autre ») :', e.message);
}

// Compte admin : les variables Railway ADMIN_USER et ADMIN_PASSWORD font foi à chaque démarrage.
// Changer l'une ou l'autre sur Railway (puis redéployer) change l'identifiant ou le mot de passe,
// et déconnecte les sessions ouvertes. Le mot de passe n'est jamais stocké en clair en base.
if (process.env.ADMIN_USER && process.env.ADMIN_PASSWORD) {
  const { hashPassword, verifyPassword } = require('../services/passwords');
  const username = process.env.ADMIN_USER.trim();
  const admins = db.prepare('SELECT * FROM admins').all();
  const current = admins.find(a => a.username.toLowerCase() === username.toLowerCase())
    || (admins.length === 1 ? admins[0] : null);   // un seul compte : l'identifiant a été renommé
  if (!current) {
    db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run(username, hashPassword(process.env.ADMIN_PASSWORD));
    console.log(`Compte admin « ${username} » créé.`);
  } else if (current.username !== username || !verifyPassword(process.env.ADMIN_PASSWORD, current.password_hash)) {
    db.prepare('UPDATE admins SET username = ?, password_hash = ? WHERE id = ?').run(username, hashPassword(process.env.ADMIN_PASSWORD), current.id);
    db.prepare('DELETE FROM admin_sessions WHERE admin_id = ?').run(current.id);
    console.log(`Compte admin « ${username} » mis à jour depuis les variables d'environnement.`);
  }
}

// Catalogue initial (catégories + produits) : installé UNE seule fois, sur une base vide.
// Ensuite, c'est l'admin qui fait foi : un produit supprimé ou renommé par Manon ne doit
// jamais réapparaître au redémarrage suivant (drapeau catalog_seeded_v1).
try {
  const seeded = db.prepare("SELECT 1 FROM settings WHERE key = 'catalog_seeded_v1'").get();
  if (!seeded) {
    const hasProducts = db.prepare('SELECT COUNT(*) AS n FROM products').get().n > 0;
    if (!hasProducts) {
      const { seedCatalog } = require('./seed-catalog');
      const r = seedCatalog(db);
      console.log(`Catalogue : ${r.categoriesCreated} catégorie(s) et ${r.productsCreated} produit(s) initialisés.`);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('catalog_seeded_v1', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  }
} catch (e) {
  console.error('Erreur lors du seed du catalogue :', e.message);
}

// Rétro-remplissage ponctuel du taux de TVA par catégorie (produits "bouquets
// séchés" → 10%, le reste reste au défaut 20%). Protégé par un drapeau en base
// pour ne s'exécuter qu'une seule fois : si Manon modifie ensuite un taux
// manuellement dans l'admin, aucun redémarrage ne doit jamais l'écraser.
try {
  const already = db.prepare("SELECT 1 FROM settings WHERE key = 'vat_rate_backfilled_v1'").get();
  if (!already) {
    const seches = db.prepare("SELECT id FROM categories WHERE slug = 'seches'").get();
    if (seches) {
      db.prepare('UPDATE products SET vat_rate = 10 WHERE category_id = ?').run(seches.id);
    }
    db.prepare(`
      INSERT INTO settings (key, value) VALUES ('vat_rate_backfilled_v1', '1')
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run();
  }
} catch (e) {
  console.error('Erreur lors du rétro-remplissage des taux de TVA :', e.message);
}

// Numéros de commande à partir de 1001 (les commandes déjà passées gardent le leur)
try {
  const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'orders'").get();
  if (!seq) db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('orders', 1000)").run();
  else if (seq.seq < 1000) db.prepare("UPDATE sqlite_sequence SET seq = 1000 WHERE name = 'orders'").run();
} catch (e) {
  console.error('Erreur lors du réglage des numéros de commande :', e.message);
}

// Factures : numéro F-AAAA-NNNN attribué à la première édition puis conservé (suite
// chronologique et continue par année, sans trou). Une facture peut regrouper plusieurs
// commandes d'un même client ; une commande ne figure que sur une seule facture.
db.exec(`
  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    number TEXT NOT NULL UNIQUE,
    year INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    order_ids TEXT NOT NULL,
    issued_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (year, seq)
  );
`);
try { db.exec('ALTER TABLE orders ADD COLUMN invoice_id INTEGER DEFAULT NULL REFERENCES invoices(id)'); } catch { /* déjà appliquée */ }
// IP à l'origine d'une réservation temporaire (plafond de réservations simultanées par IP)
try { db.exec('ALTER TABLE slot_holds ADD COLUMN ip TEXT'); } catch { /* déjà appliquée */ }
// Jeton secret d'une commande : seul le client qui l'a passée peut en consulter le statut
try { db.exec('ALTER TABLE orders ADD COLUMN access_token TEXT'); } catch { /* déjà appliquée */ }
// Motif d'annulation automatique ('retry' : tentative de paiement remplacée par une nouvelle)
try { db.exec('ALTER TABLE orders ADD COLUMN cancel_reason TEXT'); } catch { /* déjà appliquée */ }

module.exports = db;
