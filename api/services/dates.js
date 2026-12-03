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

// Décalage de l'heure de Paris (minutes) à un instant donné : +60 en hiver, +120 en été
function parisOffsetMinutes(date) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', timeZoneName: 'longOffset' })
    .formatToParts(date).find(p => p.type === 'timeZoneName')?.value || '';
  const m = name.match(/([+-])(\d{2}):(\d{2})/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

// Minuit (heure de Paris) d'un jour, exprimé dans le format UTC des colonnes created_at
function parisDayStartUTC(ymd) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCMinutes(d.getUTCMinutes() - parisOffsetMinutes(new Date(`${ymd}T12:00:00Z`)));
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

module.exports = { MAX_DAYS_AHEAD, parisToday, addDays, isValidDate, isBookableDate, parisDayStartUTC };
