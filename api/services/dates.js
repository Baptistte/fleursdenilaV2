/* Dates « jour calendaire » à l'heure de Nîmes (Europe/Paris), au format YYYY-MM-DD. */

// Créneaux réservables jusqu'à ce nombre de jours à l'avance
const MAX_DAYS_AHEAD = 180;

function parisToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
}

function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Date réelle au format YYYY-MM-DD (refuse 2026-02-31, textes libres…)
function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Date proposable aux clients : valide, pas dans le passé, pas trop lointaine
function isBookableDate(s) {
  if (!isValidDate(s)) return false;
  const today = parisToday();
  return s >= today && s <= addDays(today, MAX_DAYS_AHEAD);
}

module.exports = { MAX_DAYS_AHEAD, parisToday, addDays, isValidDate, isBookableDate };
