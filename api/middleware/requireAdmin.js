const { tokens, extractToken } = require('../routes/auth');

module.exports = function requireAdmin(req, res, next) {
  // Jeton Bearer délivré à la connexion (seul mode d'authentification)
  const token = extractToken(req);
  if (token) {
    const entry = tokens.get(token);
    if (entry && entry.expiresAt > Date.now()) return next();
  }
  res.status(401).json({ error: 'Non autorisé' });
};
