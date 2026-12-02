/* Export d'une base SQLite Fleurs de Nila vers un fichier SQL importable dans MySQL / MariaDB
   (phpMyAdmin → Importer). Le schéma est lu dans la base elle-même : les colonnes ajoutées
   par migration sont donc toujours incluses.

   Usage : node api/scripts/export-mysql.js <base.sqlite> <sortie.sql>

   Choix de conversion (compatibles MySQL 5.7+ et MariaDB 10.2+) :
   - clé primaire entière            → INT AUTO_INCREMENT (compteur repris de SQLite)
   - INTEGER / REAL                  → INT / DOUBLE
   - TEXT clé, unique ou indexé      → VARCHAR(190) (limite des index en utf8mb4)
   - created_at DEFAULT datetime(now) → DATETIME DEFAULT CURRENT_TIMESTAMP
   - autres TEXT                     → TEXT (sans valeur par défaut : non supporté partout) */
const path = require('path');
const fs = require('fs');
const Database = require(path.join(__dirname, '..', 'node_modules', 'better-sqlite3'));

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error('Usage : node api/scripts/export-mysql.js <base.sqlite> <sortie.sql>');
  process.exit(1);
}

const db = new Database(src, { readonly: true });
const SECRET_KEY = /token|secret|password|api_key/i;   // réglages exclus de l'export
const q = id => '`' + id.replace(/`/g, '``') + '`';

function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (Buffer.isBuffer(v)) return `0x${v.toString('hex')}`;
  return "'" + String(v)
    .replace(/\\/g, '\\\\').replace(/'/g, "''").replace(/\0/g, '')
    .replace(/\r/g, '\\r').replace(/\n/g, '\\n') + "'";
}

// Valeur par défaut SQLite → MySQL (NULL si non transposable)
function defaultFor(col) {
  const d = col.dflt_value;
  if (d === null || d === undefined) return null;
  if (/^-?\d+(\.\d+)?$/.test(d)) return d;
  if (/^'.*'$/.test(d)) return d;
  return null;
}

const tables = db.prepare(
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
).all().map(r => r.name);

let sql = `-- Fleurs de Nila : export MySQL/MariaDB (importable dans phpMyAdmin)
-- Généré le ${new Date().toISOString()} depuis ${path.basename(src)}
-- Créer d'abord une base vide (interclassement utf8mb4_unicode_ci), la sélectionner, puis Importer.
SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;
SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';

`;

const summary = [];
for (const t of tables) {
  const cols = db.prepare(`PRAGMA table_info(${q(t).replace(/`/g, '"')})`).all();
  const indexes = db.prepare(`PRAGMA index_list("${t}")`).all();
  const indexed = new Set();
  const uniques = [];
  const plain = [];
  for (const ix of indexes) {
    const ixCols = db.prepare(`PRAGMA index_info("${ix.name}")`).all().map(c => c.name);
    ixCols.forEach(c => indexed.add(c));
    if (ix.origin === 'pk') continue;
    (ix.unique ? uniques : plain).push(ixCols);
  }
  const pkCols = cols.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => c.name);
  const createSql = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(t).sql || '';
  const autoInc = /AUTOINCREMENT/i.test(createSql) || (pkCols.length === 1 && /INTEGER/i.test(cols.find(c => c.pk)?.type || ''));

  const defs = cols.map(c => {
    const type = (c.type || '').toUpperCase();
    const isPk = pkCols.includes(c.name);
    let def;
    if (isPk && pkCols.length === 1 && /INT/.test(type)) {
      def = `${q(c.name)} INT NOT NULL${autoInc ? ' AUTO_INCREMENT' : ''}`;
      return def;
    }
    if (/INT/.test(type)) def = `${q(c.name)} INT`;
    else if (/REAL|FLOA|DOUB|NUM/.test(type)) def = `${q(c.name)} DOUBLE`;
    else if (c.name === 'created_at' && /datetime\('now'\)/i.test(c.dflt_value || '')) {
      return `${q(c.name)} DATETIME DEFAULT CURRENT_TIMESTAMP`;
    } else if (isPk || indexed.has(c.name)) def = `${q(c.name)} VARCHAR(190)`;
    else def = `${q(c.name)} TEXT`;

    if (c.notnull || isPk) def += ' NOT NULL';
    const d = defaultFor(c);
    if (d !== null && !/ TEXT$/.test(def.replace(/ NOT NULL$/, ''))) def += ` DEFAULT ${d}`;
    return def;
  });
  if (pkCols.length) defs.push(`PRIMARY KEY (${pkCols.map(q).join(', ')})`);
  uniques.forEach((u, i) => defs.push(`UNIQUE KEY ${q(`${t}_uniq_${i}`)} (${u.map(q).join(', ')})`));
  plain.forEach((u, i) => defs.push(`KEY ${q(`${t}_idx_${i}`)} (${u.map(q).join(', ')})`));

  sql += `-- ----- ${t} -----\nDROP TABLE IF EXISTS ${q(t)};\nCREATE TABLE ${q(t)} (\n  ${defs.join(',\n  ')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;\n`;

  let rows = db.prepare(`SELECT * FROM "${t}"`).all();
  // Les secrets (jeton Instagram, etc.) restent sur le serveur : jamais dans un fichier d'export
  if (t === 'settings') rows = rows.filter(r => !SECRET_KEY.test(r.key));
  if (rows.length) {
    const names = cols.map(c => c.name);
    // Paquets de 200 lignes : évite de dépasser max_allowed_packet sur les hébergements mutualisés
    for (let i = 0; i < rows.length; i += 200) {
      sql += `INSERT INTO ${q(t)} (${names.map(q).join(', ')}) VALUES\n` +
        rows.slice(i, i + 200).map(r => '(' + names.map(n => literal(r[n])).join(', ') + ')').join(',\n') + ';\n';
    }
  }
  const seq = autoInc ? db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(t) : null;
  if (seq) sql += `ALTER TABLE ${q(t)} AUTO_INCREMENT = ${seq.seq + 1};\n`;
  sql += '\n';
  summary.push(`${t}: ${rows.length}`);
}
sql += 'SET FOREIGN_KEY_CHECKS = 1;\n';

fs.writeFileSync(out, sql);
fs.chmodSync(out, 0o600);   // contient des données clients
console.log(`Export écrit : ${out} (${Math.round(sql.length / 1024)} Ko)`);
console.log(summary.join('\n'));
