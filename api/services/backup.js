/* Sauvegardes de la base SQLite.
   - Une copie par jour (heure de Paris), dans un dossier « backups » à côté de la base
     (donc sur le volume persistant en production : /data/backups).
   - Les 14 dernières copies sont gardées, les plus anciennes supprimées.
   - db.backup() produit une copie cohérente même pendant que le site écrit dans la base.
   Ces copies protègent contre une erreur (suppression, base abîmée) ; contre la perte du volume
   lui-même, il faut en plus les sauvegardes Railway du volume ou le téléchargement depuis l'admin. */
const fs = require('fs');
const path = require('path');
const db = require('../db/database');
const { parisToday } = require('./dates');

const BACKUP_DIR = process.env.BACKUP_DIR
  || path.join(path.dirname(db.name), 'backups');
const KEEP = 14;
const FILE_RE = /^fdn-(\d{4}-\d{2}-\d{2})\.sqlite$/;

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter(f => FILE_RE.test(f)).sort();
}

let running = false;

async function runDailyBackup() {
  if (running) return;
  running = true;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const file = path.join(BACKUP_DIR, `fdn-${parisToday()}.sqlite`);
    if (fs.existsSync(file)) return;
    // Écrit d'abord dans un fichier temporaire : une copie interrompue ne passe jamais pour valide
    const tmp = file + '.tmp';
    await db.backup(tmp);
    fs.renameSync(tmp, file);
    for (const old of listBackups().slice(0, -KEEP)) {
      fs.unlinkSync(path.join(BACKUP_DIR, old));
    }
    console.log(`Sauvegarde de la base : ${path.basename(file)}`);
  } catch (err) {
    console.error('Sauvegarde de la base impossible :', err);
  } finally {
    running = false;
  }
}

// Copie instantanée pour le téléchargement depuis l'admin (fichier temporaire, à supprimer après envoi)
async function snapshot() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const tmp = path.join(BACKUP_DIR, `telechargement-${Date.now()}.sqlite.tmp`);
  await db.backup(tmp);
  // Fichier destiné à sortir du serveur : sans empreinte de mot de passe ni session admin
  // (le compte admin est recréé depuis les variables Railway au démarrage en cas de restauration)
  const Database = require('better-sqlite3');
  const copy = new Database(tmp);
  try {
    copy.exec("UPDATE admins SET password_hash = ''; DELETE FROM admin_sessions;");
    copy.pragma('journal_mode = DELETE');
    copy.exec('VACUUM');   // efface aussi les anciennes valeurs des pages libérées
  } finally {
    copy.close();
  }
  return tmp;
}

// Au démarrage, puis toutes les heures : la copie du jour est faite dès que la date change
function scheduleBackups() {
  runDailyBackup();
  setInterval(runDailyBackup, 60 * 60 * 1000).unref();
}

module.exports = { scheduleBackups, runDailyBackup, snapshot, listBackups, BACKUP_DIR };
