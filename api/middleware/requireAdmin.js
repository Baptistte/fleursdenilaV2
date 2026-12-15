const { isValidSession, extractToken } = require('../routes/auth');

module.exports = function requireAdmin(req, res, next) {
  // Jeton Bearer délivré à la connexion (seul mode d'authentification), vérifié en base
  if (isValidSession(extractToken(req))) return next();
  res.status(401).json({ error: 'Non autorisé' });
};
