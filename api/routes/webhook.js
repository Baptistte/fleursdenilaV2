const express = require('express');
const router = express.Router();
const db = require('../db/database');
const { syncOrderPayment } = require('../services/sumup');

/* Notification SumUp (adresse transmise en return_url à la création du paiement) :
   { "event_type": "CHECKOUT_STATUS_CHANGED", "id": "<checkout id>" }
   Ces notifications ne sont pas signées : leur contenu n'est jamais cru. Elles servent
   seulement de signal pour redemander le statut réel du paiement à l'API SumUp
   (cf. syncOrderPayment). Une fausse notification ne peut donc rien valider.
   SumUp attend une réponse 2xx ; sinon il réessaie (1 min, 5 min, 20 min, 2 h). */
router.post('/sumup', express.json({ limit: '10kb' }), async (req, res) => {
  const { event_type: type, id } = req.body || {};
  // Événements inconnus ignorés silencieusement (recommandation SumUp)
  if (type !== 'CHECKOUT_STATUS_CHANGED' || typeof id !== 'string' || id.length > 100) {
    return res.status(204).end();
  }

  const order = db.prepare('SELECT * FROM orders WHERE sumup_checkout_id = ?').get(id);
  if (!order) {
    console.warn('Webhook SumUp : commande introuvable pour checkout', id);
    return res.status(204).end();
  }

  try {
    await syncOrderPayment(order);
    res.status(204).end();
  } catch (err) {
    // Erreur côté API SumUp : 500 pour que SumUp renvoie la notification plus tard
    console.error('Webhook SumUp : vérification impossible', err.message, err.details || '');
    res.status(500).end();
  }
});

module.exports = router;
