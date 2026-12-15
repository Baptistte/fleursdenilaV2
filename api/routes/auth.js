const express = require('express');
const router = express.Router();
const db = require('../db/database');
const crypto = require('crypto');

const { hashPassword, verifyPassword, isLegacy } = require('../services/passwords');
const rateLimit = require('../middleware/rateLimit');

// Anti force brute : verrouillage progressif par IP et par couple IP + identifiant
// (5 échecs → blocage 1 min, doublé à chaque nouvel échec, plafonné à 30 min).
// Un attaquant ne peut donc pas bloquer le compte de Manon depuis sa propre connexion.
// Contre une attaque répartie sur de nombreuses IP, l'identifiant seul est aussi verrouillé,
// mais avec un seuil élevé (50 échecs) et un blocage court (5 min max).
// Un succès remet les compteurs de la connexion à zéro.
const failures = new Map();   // clé → { count, lockedUntil }
const MAX_FREE_ATTEMPTS = 5;
const MAX_LOCK_MS = 30 * 60 * 1000;
const USER_FREE_ATTEMPTS = 50;
const USER_MAX_LOCK_MS = 5 * 60 * 1000;

function lockRemaining(keys) {
  const now = Date.now();
  let wait = 0;
  for (const k of keys) {
    const f = failures.get(k);
    if (f && f.lockedUntil > now) wait = Math.max(wait, f.lockedUntil - now);
  }
  return wait;
}
function registerFailure(keys) {
  for (const k of keys) {
    const f = failures.get(k) || { count: 0, lockedUntil: 0 };
    f.count += 1;
    const userWide = k.startsWith('user:');
    const free = userWide ? USER_FREE_ATTEMPTS : MAX_FREE_ATTEMPTS;
    if (f.count >= free) {
      f.lockedUntil = Date.now() + Math.min(60 * 1000 * 2 ** (f.count - free), userWide ? USER_MAX_LOCK_MS : MAX_LOCK_MS);
    }
    failures.set(k, f);
  }
  if (failures.size > 5000) failures.delete(failures.keys().next().value);
}

// Sessions en base (empreinte du jeton seulement) : une reconnexion n'est plus exigée
// à chaque redémarrage du serveur. Durée : 12 h.
const SESSION_MS = 12 * 60 * 60 * 1000;
const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');

function createSession(adminId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO admin_sessions (token_hash, admin_id, expires_at) VALUES (?, ?, ?)')
    .run(hashToken(token), adminId, Date.now() + SESSION_MS);
  return token;
}
function isValidSession(token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
  const s = db.prepare('SELECT expires_at FROM admin_sessions WHERE token_hash = ?').get(hashToken(token));
  return Boolean(s && s.expires_at > Date.now());
}
function deleteSession(token) {
  db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(hashToken(String(token)));
}

// Nettoyage toutes les heures : verrous anciens et sessions expirées
setInterval(() => {
  const now = Date.now();
  for (const [k, f] of failures) {
    if (f.lockedUntil < now - MAX_LOCK_MS) failures.delete(k);
  }
  db.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').run(now);
}, 60 * 60 * 1000).unref();

// POST /api/auth/login
router.post('/login', rateLimit({ windowMs: 60 * 1000, max: 20, message: 'Trop de tentatives, réessayez dans une minute.' }), (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'Identifiants requis' });
  }
  if (username.length > 100 || password.length > 200) {
    return res.status(400).json({ error: 'Identifiants invalides' });
  }

  const user = username.trim().toLowerCase();
  const keys = [`ip:${req.ip}`, `ipuser:${req.ip}|${user}`, `user:${user}`];
  const wait = lockRemaining(keys);
  if (wait > 0) {
    res.set('Retry-After', String(Math.ceil(wait / 1000)));
    return res.status(429).json({ error: `Trop d'échecs. Réessayez dans ${Math.ceil(wait / 60000)} min.` });
  }

  // Identifiant insensible à la casse et aux espaces : un téléphone met souvent une majuscule en tête
  const admin = db.prepare('SELECT * FROM admins WHERE username = ? COLLATE NOCASE').get(username.trim());
  // Vérification faite même si le compte n'existe pas (temps de réponse comparable)
  const ok = admin
    ? verifyPassword(password, admin.password_hash)
    : (verifyPassword(password, 'scrypt$00$00'), false);
  if (!ok) {
    registerFailure(keys);
    return res.status(401).json({ error: 'Identifiants incorrects' });
  }

  keys.forEach(k => failures.delete(k));
  // Migration transparente d'un ancien hachage SHA-256 vers scrypt
  if (isLegacy(admin.password_hash)) {
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword(password), admin.id);
  }

  const token = createSession(admin.id);

  res.json({ ok: true, token });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  const token = extractToken(req);
  if (token) deleteSession(token);
  res.json({ ok: true });
});

function extractToken(req) {
  const auth = req.headers['authorization'];
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return null;
}

module.exports = router;
module.exports.isValidSession = isValidSession;
module.exports.createSession = createSession;
module.exports.extractToken = extractToken;
