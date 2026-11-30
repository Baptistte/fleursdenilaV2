/* Dossier des images envoyées depuis l'admin (photos produits).
   Ordre : UPLOADS_DIR si défini ; sinon un dossier « uploads » à côté de la base
   (DB_PATH, donc sur le volume persistant en production : /data/uploads) ;
   sinon api/uploads en développement local.
   Important : ne jamais les laisser dans le conteneur (/app/uploads), effacé à chaque déploiement. */
const path = require('path');

module.exports = process.env.UPLOADS_DIR
  || (process.env.DB_PATH ? path.join(path.dirname(process.env.DB_PATH), 'uploads') : path.join(__dirname, 'uploads'));
