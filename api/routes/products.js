const express = require('express');
const router = express.Router();
const db = require('../db/database');

// Produit en vente : actif, en stock, et dans une catégorie active (ou sans catégorie)
const SELLABLE = `SELECT p.* FROM products p LEFT JOIN categories c ON c.id = p.category_id
  WHERE p.active = 1 AND p.stock > 0 AND (p.category_id IS NULL OR c.active = 1)`;

// GET /api/products — liste des produits actifs avec stock > 0
router.get('/', (req, res) => {
  const products = db.prepare(`
    SELECT p.* FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.active = 1 AND p.stock > 0 AND (p.category_id IS NULL OR c.active = 1) ORDER BY p.id ASC
  `).all();
  products.forEach(p => {
    p.images = JSON.parse(p.images);
    p.options = JSON.parse(p.options);
  });
  res.json(products);
});

// GET /api/products/featured — les produits mis en avant sur la page d'accueil
router.get('/featured', (req, res) => {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'home_products'").get();
  let ids = [];
  try { ids = JSON.parse(row?.value || '[]'); } catch { ids = []; }
  if (!ids.length) return res.json([]);

  // Récupère les produits sélectionnés, actifs, en conservant l'ordre choisi
  const products = ids
    .map(id => db.prepare(SELLABLE + ' AND p.id = ?').get(id))
    .filter(Boolean);
  products.forEach(p => {
    p.images = JSON.parse(p.images);
    p.options = JSON.parse(p.options);
  });
  res.json(products);
});

// GET /api/products/:id — détail d'un produit
router.get('/:id', (req, res) => {
  // Produit retiré de la vente ou épuisé : introuvable côté boutique (l'admin a sa propre route)
  const product = db.prepare(SELLABLE + ' AND p.id = ?').get(req.params.id);
  if (!product) return res.status(404).json({ error: 'Produit introuvable' });
  product.images = JSON.parse(product.images);
  product.options = JSON.parse(product.options);
  res.json(product);
});

module.exports = router;
