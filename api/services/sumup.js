/* Paiement en ligne SumUp (Hosted Checkout : page de paiement hébergée par SumUp).

   Authentification, au choix :
   - SUMUP_API_KEY (clé API « sk_… » créée dans me.sumup.com → Développeurs → Clés API) — recommandé
   - ou SUMUP_CLIENT_ID + SUMUP_CLIENT_SECRET (OAuth client credentials)
   SUMUP_MERCHANT_CODE est requis dans les deux cas. Sans identifiants : mode simulation.

   La sandbox et la production utilisent la même adresse d'API : c'est la clé (compte
   marchand de test ou réel) qui détermine si l'argent est réel. */
const db = require('../db/database');
const { sendOrderEmails } = require('./mailer');

const API = 'https://api.sumup.com';

function isConfigured() {
  return Boolean(process.env.SUMUP_MERCHANT_CODE
    && (process.env.SUMUP_API_KEY || (process.env.SUMUP_CLIENT_ID && process.env.SUMUP_CLIENT_SECRET)));
}

async function accessToken() {
  if (process.env.SUMUP_API_KEY) return process.env.SUMUP_API_KEY;
  const res = await fetch(`${API}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.SUMUP_CLIENT_ID,
      client_secret: process.env.SUMUP_CLIENT_SECRET
    })
  });
  if (!res.ok) throw new Error(`SumUp token error: ${await res.text()}`);
  return (await res.json()).access_token;
}

async function api(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Authorization': `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`SumUp ${method} ${path} → ${res.status}`);
    err.details = data;
    throw err;
  }
  return data;
}

// Crée la session de paiement hébergée. returnUrl : adresse que SumUp appelle à chaque
// changement de statut (notification serveur) ; redirectUrl : bouton « retour au site ».
function createCheckout({ reference, amount, description, redirectUrl, returnUrl }) {
  return api('POST', '/v0.1/checkouts', {
    checkout_reference: reference,
    amount,
    currency: 'EUR',
    merchant_code: process.env.SUMUP_MERCHANT_CODE,
    description: description.slice(0, 255),
    redirect_url: redirectUrl,
    return_url: returnUrl,
    hosted_checkout: { enabled: true }
  });
}

/* Source de vérité du paiement : le statut est toujours redemandé à SumUp (les notifications
   SumUp ne sont pas signées — on ne croit donc jamais ce qu'elles affirment). Si le paiement
   est confirmé et correspond à la commande (montant, marchand), la commande passe à « payée »,
   le stock est décrémenté et les emails partent. Idempotent. Renvoie le statut de la commande. */
async function syncOrderPayment(order) {
  if (!order || order.status !== 'pending' || !order.sumup_checkout_id || !isConfigured()) {
    return order?.status;
  }
  const checkout = await api('GET', `/v0.1/checkouts/${encodeURIComponent(order.sumup_checkout_id)}`);
  if (checkout.status !== 'PAID') return order.status;

  if (Math.abs(Number(checkout.amount) - order.total) > 0.005
      || checkout.currency !== 'EUR'
      || checkout.merchant_code !== process.env.SUMUP_MERCHANT_CODE) {
    console.error(`SumUp : paiement ${checkout.id} incohérent avec la commande #${order.id}`
      + ` (${checkout.amount} ${checkout.currency}, marchand ${checkout.merchant_code}) — non confirmée`);
    return order.status;
  }

  // Transaction : seule la première confirmation (webhook ou retour client) décrémente le stock
  const confirmed = db.transaction(() => {
    const r = db.prepare("UPDATE orders SET status = 'paid' WHERE id = ? AND status = 'pending'").run(order.id);
    if (!r.changes) return false;
    const updateStock = db.prepare('UPDATE products SET stock = MAX(0, stock - ?) WHERE id = ?');
    for (const item of JSON.parse(order.items)) updateStock.run(item.qty, item.id);
    return true;
  })();

  if (confirmed) {
    sendOrderEmails('order_paid', order.id, { notifyAdmin: true });
    console.log(`Commande #${order.id} confirmée (paiement SumUp ${checkout.id})`);
  }
  return 'paid';
}

module.exports = { isConfigured, createCheckout, syncOrderPayment };
