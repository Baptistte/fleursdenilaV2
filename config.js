/* URL de l'API Fleurs de Nila — choisie selon le site qui charge la page.
   - En local (Live Server, start.sh…)          : API sur localhost:3000
   - Site de test (Netlify)                       : API de développement
   - Site de production (fleursdenila.fr, LWS)    : API de production
   Tant que dev et prod ne sont pas séparés sur Railway, les deux pointent vers la même API. */
(function () {
  const API = {
    local: 'http://localhost:3000',
    dev: 'https://fleursdenilav2-development-341e7368.up.railway.app',
    prod: 'https://fleursdenilav2-production.up.railway.app',
  };
  const host = location.hostname;
  window.API_URL = ['localhost', '127.0.0.1'].includes(host) ? API.local
    : /(^|\.)fleursdenila\.fr$/.test(host) ? API.prod
    : API.dev;
})();
