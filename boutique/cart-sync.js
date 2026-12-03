/* Synchronisation du panier avec le catalogue (pages boutique).
   Le panier est gardé dans le navigateur : à chaque visite, il est comparé aux produits
   réellement en vente. Un produit retiré de la vente, épuisé ou dont l'option choisie
   n'existe plus est retiré du panier ; un prix modifié par la boutique est mis à jour.
   Le client en est informé par un message, au lieu de le découvrir au moment du paiement. */
(function () {
  let cart;
  try { cart = JSON.parse(localStorage.getItem('cart') || '[]'); } catch { return; }
  if (!Array.isArray(cart) || !cart.length) return;

  fetch(`${window.API_URL}/api/products`)
    .then(r => (r.ok ? r.json() : Promise.reject()))
    .then(products => {
      const byId = new Map(products.map(p => [p.id, p]));
      const removed = [];
      let repriced = false;
      let relabeled = false;

      const synced = cart.filter(item => {
        const p = byId.get(item.id);
        if (!p) { removed.push(item.name); return false; }
        let price = p.price;
        const labels = {};
        for (const opt of p.options || []) {
          const value = item.options?.[opt.type];
          const choice = (opt.choices || []).find(c => String(c.value) === String(value));
          if (!choice) { removed.push(item.name); return false; }
          price += choice.priceDelta || 0;
          labels[opt.label] = choice.label;
        }
        if (JSON.stringify(labels) !== JSON.stringify(item.options_labels || {})) {
          item.options_labels = labels;   // affichage « Format : 30 € » dans le panier
          relabeled = true;
        }
        price = Math.round(price * 100) / 100;
        if (price !== item.price || p.name !== item.name) {
          item.price = price;
          item.name = p.name;
          repriced = true;
        }
        return true;
      });

      if (!removed.length && !repriced && !relabeled) return;
      localStorage.setItem('cart', JSON.stringify(synced));
      window.dispatchEvent(new CustomEvent('cart:updated'));
      if (!removed.length && !repriced) return;   // simples libellés : rien à signaler

      const parts = [];
      if (removed.length) {
        parts.push(`${removed.length > 1 ? 'Ces articles ne sont plus disponibles et ont été retirés' : 'Cet article n\'est plus disponible et a été retiré'} de votre panier : ${[...new Set(removed)].join(', ')}.`);
      }
      if (repriced) parts.push('Les prix de votre panier ont été mis à jour.');
      showNotice(parts.join(' '));
    })
    .catch(() => { /* catalogue injoignable : panier laissé tel quel, le serveur revérifie au paiement */ });

  function showNotice(text) {
    const el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:950;max-width:min(560px,calc(100vw - 32px));'
      + 'background:#fff8eb;border:1px solid #f3d9a4;color:#7a4f06;padding:14px 18px;font-size:14px;line-height:1.5;box-shadow:0 8px 30px rgba(0,0,0,.12)';
    el.textContent = text;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Fermer');
    close.style.cssText = 'background:none;border:none;font-size:20px;line-height:1;margin-left:12px;cursor:pointer;color:inherit;vertical-align:middle';
    close.onclick = () => el.remove();
    el.appendChild(close);
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 12000);
  }
})();
