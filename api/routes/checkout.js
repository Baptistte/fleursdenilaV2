const express = require('express');
const router = express.Router();
const db = require('../db/database');
const { quoteDelivery, thresholdForZone } = require('../deliveryZones');
const { getThresholds } = require('../services/deliveryConfig');
const { sendOrderEmails } = require('../services/mailer');
const sumup = require('../services/sumup');
const crypto = require('crypto');
const { isBookableDate } = require('../services/dates');

// Mode simulation (commande validée sans paiement) : jamais en production, sauf
// autorisation explicite ALLOW_PAYMENT_SIMULATION=1 (démonstration).
const simulationAllowed = () => process.env.NODE_ENV !== 'production' || process.env.ALLOW_PAYMENT_SIMULATION === '1';

router.post('/', async (req, res) => {
  if (!sumup.isConfigured() && !simulationAllowed()) {
    return res.status(503).json({ error: 'Le paiement en ligne est momentanément indisponible. Contactez-nous au 04 34 39 04 29.' });
  }
  const { customer_name, customer_email, customer_phone, customer_note, cart, slot_id, slot_token, delivery_type, delivery_address } = req.body;
  // Commentaire libre du client au fleuriste, distinct du message par article joint au bouquet
  const note = typeof customer_note === 'string' ? customer_note.trim().slice(0, 500) : '';
  // Demande de facture : case cochée + coordonnées de facturation facultatives
  const invoiceRequested = req.body.invoice_requested ? 1 : 0;
  const invoiceInfo = invoiceRequested && typeof req.body.invoice_info === 'string'
    ? req.body.invoice_info.trim().slice(0, 500) : '';

  if (typeof customer_name !== 'string' || !customer_name.trim() || typeof customer_phone !== 'string'
      || !Array.isArray(cart) || !cart.length || !slot_id || !['delivery', 'pickup'].includes(delivery_type)) {
    return res.status(400).json({ error: 'Données manquantes' });
  }
  // Acceptation des CGV obligatoire (case à cocher bloquante côté front, revérifiée ici)
  if (req.body.cgv_accepted !== true) {
    return res.status(400).json({ error: 'Vous devez accepter les conditions générales de vente pour commander.' });
  }
  if (customer_name.length > 100 || customer_phone.length > 30 || (customer_email && String(customer_email).length > 200) || cart.length > 50) {
    return res.status(400).json({ error: 'Données trop longues.' });
  }
  if (!/^(\+33\s?|0)[1-9]([\s.\-]?\d{2}){4}$/.test(customer_phone)) {
    return res.status(400).json({ error: 'Numéro de téléphone invalide.' });
  }
  // Destinataire (livraison seulement) : vide quand l'acheteur se fait livrer lui-même.
  // Son téléphone est demandé, son nom est facultatif.
  const recipientName = delivery_type === 'delivery' && typeof req.body.recipient_name === 'string'
    ? req.body.recipient_name.trim().slice(0, 100) : '';
  const recipientPhone = delivery_type === 'delivery' && typeof req.body.recipient_phone === 'string'
    ? req.body.recipient_phone.trim() : '';
  if (recipientPhone && (recipientPhone.length > 30 || !/^(\+33\s?|0)[1-9]([\s.\-]?\d{2}){4}$/.test(recipientPhone))) {
    return res.status(400).json({ error: 'Numéro de téléphone du destinataire invalide.' });
  }
  if (customer_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer_email)) {
    return res.status(400).json({ error: 'Adresse email invalide.' });
  }

  // Créneaux à capacité : la réservation temporaire (10 min) du client doit être encore valide.
  // Le hold garantit la place ; il est consommé à la création de la commande
  // (la commande paid/pending occupe alors la place à sa place).
  const slot = db.prepare('SELECT * FROM slots WHERE id = ?').get(slot_id);
  if (!slot) {
    return res.status(409).json({ error: 'Créneau introuvable. Veuillez en choisir un autre.', code: 'slot' });
  }
  // Créneau dans le passé, trop lointain ou sur un jour fermé : refusé
  if (!isBookableDate(slot.date) || db.prepare('SELECT 1 FROM blocked_dates WHERE date = ?').get(slot.date)) {
    return res.status(409).json({ error: 'Ce créneau n\'est plus disponible. Veuillez en choisir un autre.', code: 'slot' });
  }
  const nowIso = new Date().toISOString();
  const hold = slot_token
    ? db.prepare('SELECT * FROM slot_holds WHERE slot_id = ? AND token = ?').get(slot_id, slot_token)
    : null;
  // Client revenu de la page SumUp pour réessayer : sa réservation a été consommée par sa
  // première tentative (commande « en attente » qui occupe la place). Cette tentative est
  // reprise : elle sera annulée au profit de la nouvelle, sans repasser par le choix du créneau.
  const retry = req.body.retry_order;
  const retryOrder = retry && Number.isInteger(retry.id) && typeof retry.token === 'string'
    ? db.prepare(`SELECT * FROM orders WHERE id = ? AND status = 'pending' AND slot_id = ?
        AND created_at > datetime('now', '-30 minutes')`).get(retry.id, slot.id)
    : null;
  const retryValid = Boolean(retryOrder?.access_token && retryOrder.access_token.length === retry.token.length
    && crypto.timingSafeEqual(Buffer.from(retryOrder.access_token), Buffer.from(retry.token)));

  if ((!hold || hold.expires_at <= nowIso) && !retryValid) {
    return res.status(409).json({ error: 'Votre réservation de créneau a expiré. Veuillez en choisir un autre.', code: 'slot' });
  }
  // La tentative précédente libère sa place au moment où la nouvelle commande est créée
  const releaseRetry = () => {
    if (!retryValid) return;
    db.prepare("UPDATE orders SET status = 'cancelled', cancel_reason = 'retry' WHERE id = ? AND status = 'pending'").run(retryOrder.id);
  };

  // ── Re-tarification autoritaire côté serveur ─────────────────────────
  // Les prix envoyés par le navigateur sont IGNORÉS : chaque article est
  // re-tarifé depuis la table products (prix de base + suppléments d'options),
  // et le stock est vérifié. Le panier stocké en commande reflète ces prix.
  const qtyByProduct = new Map();   // contrôle du stock, toutes lignes confondues
  const pricedCart = [];

  for (const item of cart) {
    const qty = parseInt(item.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      return res.status(400).json({ error: 'Quantité invalide.' });
    }

    const product = db.prepare(`SELECT p.*, c.active AS category_active FROM products p
      LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?`).get(item.id);
    if (!product || !product.active || product.category_active === 0) {
      return res.status(409).json({ error: `« ${item.name || 'Un article'} » n'est plus disponible. Retirez-le de votre panier.` });
    }

    let options = [];
    try { options = JSON.parse(product.options); } catch { options = []; }

    // Toutes les options du produit doivent être choisies, et chaque choix doit exister
    let unitPrice = product.price;
    const chosen = item.options && typeof item.options === 'object' ? item.options : {};
    const options_ = {};       // seules les options du produit sont conservées (rien d'autre venant du navigateur)
    const optionLabels = {};   // libellés lisibles (« Format : 30 € ») pour les emails, factures, tournée
    for (const opt of options) {
      const value = chosen[opt.type];
      const choice = value != null ? (opt.choices || []).find(c => String(c.value) === String(value)) : null;
      if (!choice) {
        return res.status(400).json({ error: `Option manquante ou invalide pour « ${product.name} » (${opt.label}).` });
      }
      unitPrice += choice.priceDelta || 0;
      options_[opt.type] = choice.value;
      optionLabels[opt.label] = choice.label;
    }
    unitPrice = Math.round(unitPrice * 100) / 100;

    qtyByProduct.set(product.id, (qtyByProduct.get(product.id) || 0) + qty);
    if (qtyByProduct.get(product.id) > product.stock) {
      return res.status(409).json({
        error: product.stock > 0
          ? `Stock insuffisant pour « ${product.name} » : ${product.stock} disponible${product.stock > 1 ? 's' : ''}.`
          : `« ${product.name} » est épuisé.`
      });
    }

    pricedCart.push({
      id: product.id,
      name: product.name,
      price: unitPrice,
      qty,
      options: options_,
      options_labels: optionLabels,
      message: typeof item.message === 'string' ? item.message.slice(0, 500) : '',
      // Taux de TVA figé au moment de la vente (ne doit jamais changer
      // rétroactivement sur une facture déjà émise si le taux produit change).
      vat_rate: product.vat_rate
    });
  }

  const subtotal = pricedCart.reduce((sum, item) => sum + item.price * item.qty, 0);

  // Tarif de livraison : la zone (Écusson / Nîmes hors Écusson / hors Nîmes) est déduite
  // de l'adresse côté serveur — jamais du client. Livraison offerte au-delà du seuil de la zone.
  let deliveryCost = 0;
  let deliveryAddress = delivery_address || null;
  if (delivery_type === 'delivery') {
    const quote = await quoteDelivery(delivery_address);
    if (!quote.ok) return res.status(quote.status).json({ error: quote.error });
    const threshold = thresholdForZone(quote.zone, getThresholds());
    deliveryCost = subtotal >= threshold ? 0 : quote.fee;
    // La zone retenue est conservée avec l'adresse (visible dans la tournée)
    // (champs recopiés un à un : rien d'autre venant du navigateur n'est conservé)
    deliveryAddress = {
      street: String(delivery_address.street || '').trim().slice(0, 150),
      extra: delivery_address.extra ? String(delivery_address.extra).trim().slice(0, 150) : null,
      zip: String(delivery_address.zip || '').trim(),
      city: String(delivery_address.city || '').trim().slice(0, 80),
      zone: quote.zone,
      zoneLabel: quote.label,
    };
  }
  const total = Math.round((subtotal + deliveryCost) * 100) / 100;

  const checkoutRef = `FDN-${Date.now()}`;
  // Jeton secret transmis au seul client : il protège la consultation du statut de la commande
  const accessToken = crypto.randomBytes(16).toString('hex');

  // ── Mode simulation (SumUp non configuré) ──────────────────────────────
  if (!sumup.isConfigured()) {
    const createOrder = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO orders
          (sumup_checkout_id, customer_name, customer_email, customer_phone,
           customer_address, slot_id, items, total, delivery_type, status, customer_note,
           invoice_requested, invoice_info, cgv_accepted_at, access_token, recipient_name, recipient_phone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        checkoutRef,
        customer_name,
        customer_email || '',
        customer_phone,
        deliveryAddress ? JSON.stringify(deliveryAddress) : null,
        slot_id,
        JSON.stringify(pricedCart),
        total,
        delivery_type,
        note,
        invoiceRequested,
        invoiceInfo,
        nowIso,
        accessToken,
        recipientName,
        recipientPhone
      );
      // La commande occupe la place : le hold est consommé. Décrément des stocks (pas de webhook en simulation)
      db.prepare('DELETE FROM slot_holds WHERE token = ?').run(slot_token);
      releaseRetry();
      const updateStock = db.prepare('UPDATE products SET stock = MAX(0, stock - ?) WHERE id = ?');
      for (const item of pricedCart) updateStock.run(item.qty, item.id);
      return result.lastInsertRowid;
    });
    const orderId = createOrder();
    sendOrderEmails('order_paid', orderId, { notifyAdmin: true });
    return res.json({
      simulation: true,
      orderId,
      orderToken: accessToken
    });
  }

  // ── Mode production (SumUp configuré) ────────────────────────────────
  try {
    // Adresse publique de l'API (Railway : https via le proxy, cf. trust proxy)
    const apiBase = process.env.API_PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    let checkout;
    try {
      checkout = await sumup.createCheckout({
        reference: checkoutRef,
        amount: total,
        description: `Commande Fleurs de Nila : ${pricedCart.map(i => i.name).join(', ')}`,
        redirectUrl: `${process.env.FRONTEND_URL || 'https://www.fleursdenila.fr'}/boutique/confirmation.html`,
        returnUrl: `${apiBase}/api/webhook/sumup`
      });
    } catch (err) {
      console.error('SumUp checkout error:', err.message, err.details || '');
      return res.status(502).json({ error: 'Erreur lors de la création du paiement SumUp.' });
    }
    if (!checkout.hosted_checkout_url) {
      console.error('SumUp : pas de hosted_checkout_url dans la réponse', checkout.id);
      return res.status(502).json({ error: 'Erreur lors de la création du paiement SumUp.' });
    }

    const inserted = db.prepare(`
      INSERT INTO orders
        (sumup_checkout_id, customer_name, customer_email, customer_phone,
         customer_address, slot_id, items, total, delivery_type, status, customer_note,
         invoice_requested, invoice_info, cgv_accepted_at, access_token, recipient_name, recipient_phone)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)
    `).run(
      checkout.id,
      customer_name,
      customer_email || '',
      customer_phone,
      deliveryAddress ? JSON.stringify(deliveryAddress) : null,
      slot_id,
      JSON.stringify(pricedCart),
      total,
      delivery_type,
      note,
      invoiceRequested,
      invoiceInfo,
      nowIso,
      accessToken,
      recipientName,
      recipientPhone
    );

    // La commande pending occupe la place pendant 30 min (cf. slotAvailability) : hold consommé
    db.prepare('DELETE FROM slot_holds WHERE token = ?').run(slot_token);
    if (retryValid) {
      releaseRetry();
      sumup.deactivateCheckout(retryOrder.sumup_checkout_id);   // l'ancienne page de paiement n'est plus utilisable
    }

    // orderId : numéro de commande, mémorisé par le front pour la page de confirmation
    // (le retour SumUp ne le transmet pas)
    res.json({ checkoutUrl: checkout.hosted_checkout_url, orderId: Number(inserted.lastInsertRowid), orderToken: accessToken });

  } catch (err) {
    console.error('Checkout error:', err);
    res.status(500).json({ error: 'Erreur serveur lors de la création du paiement.' });
  }
});

// Statut d'une commande pour la page de confirmation, au retour du paiement. Si elle est
// encore « en attente », le statut est revérifié auprès de SumUp (au cas où la notification
// serveur ne serait pas encore arrivée). Ne renvoie que le statut, aucune donnée client.
// Requiert ?t=<jeton de la commande> (renvoyé au client à la création de la commande).
router.get('/status/:id', async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(parseInt(req.params.id));
  // Le jeton secret de la commande est exigé : les numéros se suivent, ils ne prouvent rien
  const token = String(req.query.t || '');
  const valid = order?.access_token && token.length === order.access_token.length
    && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(order.access_token));
  if (!valid) return res.status(404).json({ error: 'Commande introuvable' });
  try {
    res.json({ status: await sumup.syncOrderPayment(order) });
  } catch (err) {
    console.error('Statut SumUp indisponible :', err.message);
    res.json({ status: order.status });
  }
});

module.exports = router;
