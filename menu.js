/* Menu mobile (plein écran), commun à toutes les pages.
   Une seule source de vérité pour l'état du menu : ouverture (bouton menu), fermeture
   (croix, lien du menu, touche Échap). Aucune page ne doit gérer le menu de son côté. */
(function () {
  function init() {
    // Une seule source de vérité pour l'état du menu : ouverture (bouton menu), fermeture
    // (croix, lien du menu, touche Échap). Les pages n'ont plus leur propre gestion.
    const mobileMenuBtn = document.getElementById('mobile-menu-btn');
    const closeMenuBtn = document.getElementById('close-menu-btn');
    const mobileMenu = document.getElementById('mobile-menu');
    const mobileLinks = document.querySelectorAll('.mobile-nav-link');
    let menuOpen = false;
    let hideTimer = null;

    function setMenu(open) {
        if (!mobileMenu) return;
        menuOpen = open;
        clearTimeout(hideTimer);
        mobileMenuBtn?.setAttribute('aria-expanded', String(open));
        if (open) {
            mobileMenu.classList.remove('hidden');
            // Petit délai pour permettre la transition CSS
            setTimeout(() => {
                mobileMenu.classList.add('opacity-100');
                mobileMenu.classList.remove('opacity-0');
            }, 10);
            document.body.style.overflow = 'hidden';
            closeMenuBtn?.focus({ preventScroll: true });
        } else {
            mobileMenu.classList.remove('opacity-100');
            mobileMenu.classList.add('opacity-0');
            hideTimer = setTimeout(() => mobileMenu.classList.add('hidden'), 400);
            document.body.style.overflow = '';
        }
    }

    mobileMenuBtn?.addEventListener('click', () => setMenu(!menuOpen));
    closeMenuBtn?.addEventListener('click', () => setMenu(false));
    mobileLinks.forEach(link => link.addEventListener('click', () => setMenu(false)));
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && menuOpen) setMenu(false); });

  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
