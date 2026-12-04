// Worker Cloudflare : API de réservation de cours particuliers (remplace Supabase)
// Les pages (dossier public/) sont servies directement par Cloudflare ;
// ce Worker ne répond qu'aux adresses /api/*.

import {
  envoyer, mailEleveReservation, mailProfReservation, mailEleveAnnulation, mailProfAnnulation, mailProfDispos,
  mailEleveLien, mailEleveAnnulationParEleve, mailProfAnnulationParEleve, mailProfContact,
  mailEleveVerification, mailEleveReset, mailEleveDejaInscrit,
  sendMail, icsPieceJointe, evenementCours, icsCalendrier, mailEleveRappel, mailEleveRappel15, mailEleveAttenteInscrite, mailEleveCreneauLibre
} from './mail.js';

const TZ = 'Europe/Paris';
const SESSION_MS = 30 * 24 * 3600 * 1000;
const MODES = ['visio', 'presentiel', 'les_deux'];
const CATEGORIES = ['Scolaire', 'Sport', 'Autre'];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const LIEN_ELEVE_MS = 60 * 24 * 3600 * 1000;   // validité du lien personnel de l'élève
const DELAI_ANNULATION_H = 24;                  // l'élève peut annuler seul jusqu'à 24 h avant
const MAX_CONTACTS = 3;                         // messages au prof par réservation

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = m => new HttpError(400, m);

const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }
  });

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(envoyerRappels(env, ctx).catch(e => console.error('Rappels :', e && e.message)));
  },

  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      // Protection contre les requêtes venues d'un autre site
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const o = req.headers.get('origin');
        if (o && new URL(o).host !== url.host) throw new HttpError(403, 'Origine refusée');
      }
      return await route(req, env, url, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Erreur du serveur' }, 500);
    }
  }
};

async function body(req) {
  try {
    const b = await req.json();
    if (b && typeof b === 'object') return b;
  } catch { /* corps invalide */ }
  throw bad('Requête invalide');
}

const str = (v, min, max, label) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw bad(label + ' invalide');
  return s;
};
const optStr = (v, max, label) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length > max) throw bad(label + ' trop long');
  return s || null;
};

/* ---------------- Routes ---------------- */

async function route(req, env, url, ctx) {
  const m = req.method;
  const p = url.pathname.replace(/\/+$/, '');
  let r;

  // ----- Public (élèves) -----
  if (m === 'GET' && p === '/api/public') return publicData(env);
  if (m === 'GET' && p === '/api/pris') return creneauxPris(env, url);
  if (m === 'POST' && p === '/api/reserver') return reserver(env, ctx, url, await body(req));

  // ----- Tableau de bord élève (lien personnel reçu par e-mail) -----
  if (m === 'POST' && p === '/api/eleve/lien') return eleveDemandeLien(env, ctx, url, await body(req));
  if (m === 'GET' && p === '/api/eleve/reservations') return eleveReservations(req, env, url);
  if (m === 'POST' && p === '/api/eleve/annuler') return eleveAnnuler(req, env, ctx, url, await body(req));
  if (m === 'POST' && p === '/api/eleve/contacter') return eleveContacter(req, env, ctx, url, await body(req));
  if (m === 'POST' && p === '/api/eleve/inscription') return eleveInscription(env, ctx, url, await body(req));
  if (m === 'POST' && p === '/api/eleve/verifier') return eleveVerifier(env, url, await body(req));
  if (m === 'POST' && p === '/api/eleve/mdp-oublie') return eleveMdpOublie(env, ctx, url, await body(req));
  if (m === 'POST' && p === '/api/eleve/mdp-reset') return eleveMdpReset(env, url, await body(req));

  if (m === 'POST' && p === '/api/attente') return inscrireAttente(env, ctx, url, await body(req));
  if (m === 'GET' && p === '/api/eleve/ics') return eleveIcs(req, env, url);

  // ----- Comptes -----
  if (m === 'POST' && p === '/api/register') return register(req, env, url, await body(req));
  if (m === 'POST' && p === '/api/login') return login(req, env, url, await body(req));
  if (m === 'POST' && p === '/api/logout') return logout(req, env, url);

  // ----- Espace enseignant (connexion obligatoire) -----
  if (p.startsWith('/api/')) {
    const user = await currentUser(req, env);
    if (p === '/api/me' && m === 'GET') {
      if (!user) return json({ user: null });
      if (user.role === 'eleve') return json({ user, profil: null });
      const profil = await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(user.id).first();
      return json({ user, profil: profil || null });
    }
    if (!user) throw new HttpError(401, 'Connexion requise');
    if (user.role !== 'prof') throw new HttpError(403, 'Espace réservé aux enseignants');

    if (p === '/api/profil' && m === 'POST') return creerProfil(env, user, await body(req));
    if (p === '/api/profil' && m === 'PUT') return majProfil(env, user, await body(req));
    if (p === '/api/prof' && m === 'GET') return donneesProf(env, user);
    if (p === '/api/dispos' && m === 'POST') return ajouterDispo(env, ctx, url, user, await body(req));
    if (p === '/api/prof/matieres' && m === 'PUT') return enregistrerMatieres(env, user, await body(req));
    if (p === '/api/matieres' && m === 'POST') return ajouterMatiere(env, await body(req));
    if ((r = p.match(/^\/api\/dispos\/([\w-]+)$/)) && m === 'DELETE') {
      const del = await env.DB.prepare('DELETE FROM disponibilites WHERE id = ? AND prof_id = ?').bind(r[1], user.id).run();
      if (del.meta.changes) await notifierDispos(env, ctx, url, user);
      return json({ ok: true });
    }
    if ((r = p.match(/^\/api\/reservations\/([\w-]+)\/annuler$/)) && m === 'POST') return annuler(env, ctx, url, user, r[1]);
  }
  throw new HttpError(404, 'Introuvable');
}

/* ---------------- Public ---------------- */

async function publicData(env) {
  const [mat, pm, dispos] = await env.DB.batch([
    env.DB.prepare('SELECT id, nom, categorie FROM matieres ORDER BY nom'),
    env.DB.prepare(`SELECT pm.prof_id, pm.matiere_id, pm.tarif, p.nom, p.bio, p.duree_creneau
                    FROM prof_matieres pm JOIN profiles p ON p.id = pm.prof_id`),
    env.DB.prepare('SELECT id, prof_id, jour, debut, fin, mode, lieu, valide_du, valide_au FROM disponibilites WHERE valide_au IS NULL OR valide_au >= ?')
      .bind(parisParts(new Date()).date)
  ]);
  return json({
    matieres: mat.results,
    pm: pm.results.map(x => ({
      prof_id: x.prof_id, matiere_id: x.matiere_id, tarif: x.tarif,
      profiles: { nom: x.nom, bio: x.bio, duree_creneau: x.duree_creneau }
    })),
    dispos: dispos.results
  }, 200, { 'cache-control': 'public, max-age=20, stale-while-revalidate=60' });   // mêmes données pour tous les élèves
}

// Créneaux déjà pris, sans aucune info personnelle
async function creneauxPris(env, url) {
  const a = new Date(url.searchParams.get('from') || ''), b = new Date(url.searchParams.get('to') || '');
  if (isNaN(a) || isNaN(b) || b - a > 120 * 86400000 || b < a) throw bad('Période invalide');
  const { results } = await env.DB.prepare(
    "SELECT prof_id, debut, fin FROM reservations WHERE statut = 'confirme' AND debut < ?1 AND fin > ?2"
  ).bind(b.toISOString(), a.toISOString()).all();
  return json(results);
}

const parisFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit'
});
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function parisParts(d) {
  const o = {};
  for (const x of parisFmt.formatToParts(d)) o[x.type] = x.value;
  return { date: `${o.year}-${o.month}-${o.day}`, hm: `${o.hour}:${o.minute}`, dow: DOW[o.weekday] };
}

const MAX_SEMAINES = 8;

// Date/heure « murale » de Paris -> instant réel (gère l'heure d'été)
function parisToDate(y, m0, d, h, mi) {
  const off = ms => {
    const p = parisParts(new Date(ms));
    const [H, M] = p.hm.split(':').map(Number), [Y, Mo, D] = p.date.split('-').map(Number);
    return Math.round((Date.UTC(Y, Mo - 1, D, H, M) - ms) / 60000);
  };
  const guess = Date.UTC(y, m0, d, h, mi), o1 = off(guess);
  let t = guess - o1 * 60000;
  const o2 = off(t);
  if (o2 !== o1) t = guess - o2 * 60000;
  return new Date(t);
}

// Le créneau est-il proposé par l'enseignant (plage, format, période de validité) ? Renvoie la plage ou null
async function plageDuCreneau(env, profId, debut, fin, mode) {
  const a = parisParts(debut), z = parisParts(fin);
  if (a.date !== z.date) return null;
  const dispos = (await env.DB.prepare('SELECT debut, fin, mode, lieu, valide_du, valide_au FROM disponibilites WHERE prof_id = ? AND jour = ?')
    .bind(profId, a.dow).all()).results;
  return dispos.find(d =>
    d.debut <= a.hm && d.fin >= z.hm && (d.mode === mode || d.mode === 'les_deux')
    && (!d.valide_du || a.date >= d.valide_du) && (!d.valide_au || a.date <= d.valide_au)) || null;
}
const creneauPris = (env, profId, debut, fin) => env.DB.prepare(
  "SELECT 1 FROM reservations WHERE prof_id = ? AND statut = 'confirme' AND debut < ? AND fin > ?"
).bind(profId, fin.toISOString(), debut.toISOString()).first();

const fmtDateFr = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// Tout est revérifié côté serveur. Une réservation peut couvrir plusieurs semaines (même jour, même heure) :
// elle est alors acceptée en entier ou refusée en entier.
async function reserver(env, ctx, url, b) {
  const mode = b.mode;
  if (mode !== 'visio' && mode !== 'presentiel') throw bad('Mode invalide');
  const nom = typeof b.nom === 'string' ? b.nom.trim() : '';
  const email = typeof b.email === 'string' ? b.email.trim() : '';
  if (nom.length < 2 || nom.length > 80 || !EMAIL_RE.test(email) || email.length > 120) throw bad('Nom ou email invalide');
  const tel = optStr(b.tel, 30, 'Téléphone');
  const message = optStr(b.message, 500, 'Message');
  const semaines = b.semaines === undefined || b.semaines === null ? 1 : Number(b.semaines);
  if (!Number.isInteger(semaines) || semaines < 1 || semaines > MAX_SEMAINES) throw bad('Nombre de semaines invalide');

  const debut0 = new Date(b.debut);
  const matiere = Number(b.matiere);
  if (isNaN(debut0) || !Number.isInteger(matiere) || typeof b.prof !== 'string') throw bad('Requête invalide');

  // Anti-abus : l'adresse saisie reçoit un e-mail, on limite donc les réservations par adresse (une série = une réservation)
  const recent = await env.DB.prepare(
    'SELECT COUNT(DISTINCT COALESCE(serie_id, id)) AS n FROM reservations WHERE lower(eleve_email) = lower(?) AND created_at > datetime(\'now\', \'-1 day\')'
  ).bind(email).first();
  if (recent && recent.n >= 5) throw new HttpError(429, 'Trop de réservations avec cette adresse aujourd\'hui. Réessaie demain.');

  const prof = await env.DB.prepare(
    'SELECT p.nom, p.duree_creneau, p.notif_email, u.email AS prof_email FROM profiles p JOIN users u ON u.id = p.id WHERE p.id = ?'
  ).bind(b.prof).first();
  if (!prof) throw bad('Enseignant introuvable');
  const okMat = await env.DB.prepare('SELECT 1 FROM prof_matieres WHERE prof_id = ? AND matiere_id = ?').bind(b.prof, matiere).first();
  if (!okMat) throw bad('Matière non proposée par cet enseignant');

  // Une occurrence par semaine, à la même heure de Paris
  const a0 = parisParts(debut0);
  const [h0, mi0] = a0.hm.split(':').map(Number);
  const occ = [];
  for (let i = 0; i < semaines; i++) {
    const [y, m, d] = addJours(a0.date, 7 * i).split('-').map(Number);
    const debut = i === 0 ? debut0 : parisToDate(y, m - 1, d, h0, mi0);
    occ.push({ debut, fin: new Date(debut.getTime() + prof.duree_creneau * 60000) });
  }

  const now = Date.now(), refus = [];
  let lieu = null;
  for (const o of occ) {
    const quandTxt = fmtDateFr.format(o.debut);
    if (o.debut.getTime() < now + 2 * 3600e3 || o.debut.getTime() > now + 90 * 86400e3) { refus.push({ txt: quandTxt, type: 'delai' }); continue; }
    const plage = await plageDuCreneau(env, b.prof, o.debut, o.fin, mode);
    if (!plage) { refus.push({ txt: quandTxt, type: 'plage' }); continue; }
    if (o === occ[0]) lieu = plage.lieu;
    if (await creneauPris(env, b.prof, o.debut, o.fin)) refus.push({ txt: quandTxt, type: 'pris' });
  }
  if (refus.length) {
    if (semaines === 1) {
      if (refus[0].type === 'delai') throw bad("Ce créneau n'est plus disponible");
      if (refus[0].type === 'plage') throw bad("Ce créneau n'est pas proposé");
      throw new HttpError(409, "Ce créneau vient d'être pris");
    }
    const liste = refus.slice(0, 3).map(r => r.txt).join(', ') + (refus.length > 3 ? '…' : '');
    throw new HttpError(409, `Cette série n'est plus disponible (${liste}). Choisis moins de semaines ou un autre créneau.`);
  }

  // Insertion atomique de chaque cours : refusée si le créneau chevauche une réservation confirmée
  const serie = semaines > 1 ? crypto.randomUUID() : null;
  const ids = occ.map(() => crypto.randomUUID());
  const res = await env.DB.batch(occ.map((o, i) => env.DB.prepare(`
    INSERT INTO reservations (id, prof_id, matiere_id, debut, fin, mode, eleve_nom, eleve_email, eleve_tel, message, serie_id)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11
    WHERE NOT EXISTS (
      SELECT 1 FROM reservations
      WHERE prof_id = ?2 AND statut = 'confirme' AND debut < ?5 AND fin > ?4
    )`).bind(ids[i], b.prof, matiere, o.debut.toISOString(), o.fin.toISOString(), mode, nom, email, tel, message, serie)));
  if (res.some(r => !r.meta.changes)) {
    // Course entre deux élèves : on annule ce qui vient d'être inséré
    await env.DB.prepare(`DELETE FROM reservations WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).run();
    throw new HttpError(409, semaines === 1 ? "Ce créneau vient d'être pris" : "Un des créneaux vient d'être pris. Réessaie.");
  }

  // E-mails (en arrière-plan, sans retarder ni faire échouer la réservation)
  const nomMatiere = (await env.DB.prepare('SELECT nom FROM matieres WHERE id = ?').bind(matiere).first())?.nom || '';
  const dates = occ.map(o => o.debut.toISOString());
  const info = {
    debut: dates[0], dates, matiere: nomMatiere, mode, lieu, duree: prof.duree_creneau,
    eleve_nom: nom, eleve_email: email, eleve_tel: tel, message, prof_nom: prof.nom, site: url.origin
  };
  info.evenements = occ.map((o, i) => evenementCours({ id: ids[i], debut: o.debut.toISOString(), fin: o.fin.toISOString(), matiere: nomMatiere, prof_nom: prof.nom, mode, lieu }));
  info.lien_url = url.origin + '/compte.html?t=' + await creerLienEleve(env, email);
  const mEleve = mailEleveReservation(info);
  envoyer(ctx, env, email, mEleve.subject, mEleve.text, undefined, icsPieceJointe(info.evenements));
  if (prof.notif_email) {
    const mProf = mailProfReservation(info);
    envoyer(ctx, env, prof.prof_email, mProf.subject, mProf.text);
  }
  return json({ id: ids[0], ids, n: ids.length });
}

/* ---------------- Liste d'attente ---------------- */

const MAX_ATTENTES = 5;   // inscriptions actives par adresse e-mail

async function inscrireAttente(env, ctx, url, b) {
  const nom = str(b.nom, 2, 80, 'Nom');
  const email = typeof b.email === 'string' ? b.email.trim() : '';
  if (!EMAIL_RE.test(email) || email.length > 120) throw bad('Adresse e-mail invalide');
  const debut = new Date(b.debut), matiere = Number(b.matiere), mode = b.mode;
  if (isNaN(debut) || !Number.isInteger(matiere) || typeof b.prof !== 'string' || (mode !== 'visio' && mode !== 'presentiel')) throw bad('Requête invalide');
  if (debut.getTime() < Date.now() + 3 * 3600e3 || debut.getTime() > Date.now() + 90 * 86400e3) throw bad("Ce créneau n'est plus disponible");

  const prof = await env.DB.prepare('SELECT nom, duree_creneau FROM profiles WHERE id = ?').bind(b.prof).first();
  if (!prof) throw bad('Enseignant introuvable');
  const mat = await env.DB.prepare('SELECT m.nom FROM prof_matieres pm JOIN matieres m ON m.id = pm.matiere_id WHERE pm.prof_id = ? AND pm.matiere_id = ?').bind(b.prof, matiere).first();
  if (!mat) throw bad('Matière non proposée par cet enseignant');
  const fin = new Date(debut.getTime() + prof.duree_creneau * 60000);
  if (!(await plageDuCreneau(env, b.prof, debut, fin, mode))) throw bad("Ce créneau n'est pas proposé");
  if (!(await creneauPris(env, b.prof, debut, fin))) throw bad('Ce créneau est libre : tu peux le réserver directement.');

  const dejaLa = await env.DB.prepare('SELECT 1 FROM attentes WHERE prof_id = ? AND debut = ? AND lower(email) = lower(?)').bind(b.prof, debut.toISOString(), email).first();
  if (!dejaLa) {
    const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM attentes WHERE lower(email) = lower(?) AND debut > ?').bind(email, new Date().toISOString()).first())?.n || 0;
    if (n >= MAX_ATTENTES) throw new HttpError(429, `Tu es déjà sur ${MAX_ATTENTES} listes d'attente. Attends qu'un créneau se libère.`);
    await env.DB.prepare('INSERT INTO attentes (id, prof_id, matiere_id, debut, fin, mode, nom, email, cree_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), b.prof, matiere, debut.toISOString(), fin.toISOString(), mode, nom, email, Date.now()).run();
    const m = mailEleveAttenteInscrite({ nom, debut: debut.toISOString(), matiere: mat.nom, prof_nom: prof.nom });
    envoyer(ctx, env, email, m.subject, m.text);
  }
  return json({ ok: true });
}

// Appelée après une annulation : prévient les personnes en attente si le créneau est bien libre
async function notifierAttentes(env, ctx, site, profId, debutIso, finIso) {
  if (!(await creneauPris(env, profId, new Date(debutIso), new Date(finIso)))) {
    const rows = (await env.DB.prepare(
      `SELECT a.id, a.debut, a.fin, a.nom, a.email, m.nom AS matiere, p.nom AS prof_nom
       FROM attentes a JOIN matieres m ON m.id = a.matiere_id JOIN profiles p ON p.id = a.prof_id
       WHERE a.prof_id = ? AND a.debut < ? AND a.fin > ? AND a.debut > ? ORDER BY a.cree_at LIMIT 20`
    ).bind(profId, finIso, debutIso, new Date().toISOString()).all()).results;
    for (const r of rows) {
      if (await creneauPris(env, profId, new Date(r.debut), new Date(r.fin))) continue;   // toujours occupé par un autre cours
      await env.DB.prepare('DELETE FROM attentes WHERE id = ?').bind(r.id).run();
      const m = mailEleveCreneauLibre({ ...r, site });
      envoyer(ctx, env, r.email, m.subject, m.text);
    }
  }
}

/* ---------------- Rappels (tâche planifiée) ---------------- */

// Lancée toutes les 5 minutes : prévient les élèves dont le cours a lieu dans les 24 prochaines heures.
// Pas de rappel pour un cours réservé moins de 24 h à l'avance (la confirmation vient d'être envoyée).
async function envoyerRappels(env, ctx) {
  const site = env.SITE_URL || '';
  const now = new Date(), lim = new Date(now.getTime() + 24 * 3600e3);
  const rows = (await env.DB.prepare(
    `SELECT r.id, r.prof_id, r.debut, r.fin, r.mode, r.eleve_nom, r.eleve_email, m.nom AS matiere, p.nom AS prof_nom
     FROM reservations r JOIN matieres m ON m.id = r.matiere_id JOIN profiles p ON p.id = r.prof_id
     WHERE r.statut = 'confirme' AND r.rappel_envoye = 0 AND r.debut > ?1 AND r.debut <= ?2
       AND datetime(r.created_at) <= datetime(r.debut, '-1 day')
     ORDER BY r.debut LIMIT 100`
  ).bind(now.toISOString(), lim.toISOString()).all()).results;
  let n = 0;
  for (const r of rows) {
    // Marqué avant l'envoi : jamais deux rappels, même si deux exécutions se chevauchent
    const upd = await env.DB.prepare('UPDATE reservations SET rappel_envoye = 1 WHERE id = ? AND rappel_envoye = 0').bind(r.id).run();
    if (!upd.meta.changes) continue;
    const lieu = r.mode === 'presentiel' ? (await plageDuCreneau(env, r.prof_id, new Date(r.debut), new Date(r.fin), 'presentiel'))?.lieu : '';
    const m = mailEleveRappel({ ...r, lieu, lien_url: site + '/compte.html?t=' + await creerLienEleve(env, r.eleve_email) });
    try { await sendMail(env, r.eleve_email, m.subject, m.text); n++; } catch (e) { console.error('Rappel non envoyé :', e && e.message); }
  }
  // Rappel 15 minutes avant le cours (la tâche tourne toutes les 5 minutes)
  const lim15 = new Date(now.getTime() + 15 * 60e3);
  const rows15 = (await env.DB.prepare(
    `SELECT r.id, r.prof_id, r.debut, r.fin, r.mode, r.eleve_nom, r.eleve_email, m.nom AS matiere, p.nom AS prof_nom
     FROM reservations r JOIN matieres m ON m.id = r.matiere_id JOIN profiles p ON p.id = r.prof_id
     WHERE r.statut = 'confirme' AND r.rappel15_envoye = 0 AND r.debut > ?1 AND r.debut <= ?2
       AND datetime(r.created_at) <= datetime(r.debut, '-30 minutes')
     ORDER BY r.debut LIMIT 50`
  ).bind(now.toISOString(), lim15.toISOString()).all()).results;
  for (const r of rows15) {
    const upd = await env.DB.prepare('UPDATE reservations SET rappel15_envoye = 1 WHERE id = ? AND rappel15_envoye = 0').bind(r.id).run();
    if (!upd.meta.changes) continue;
    const lieu = r.mode === 'presentiel' ? (await plageDuCreneau(env, r.prof_id, new Date(r.debut), new Date(r.fin), 'presentiel'))?.lieu : '';
    const m = mailEleveRappel15({ ...r, lieu });
    try { await sendMail(env, r.eleve_email, m.subject, m.text); n++; } catch (e) { console.error('Rappel 15 min non envoyé :', e && e.message); }
  }
  await envoyerRecapDispos(env, now);
  // Ménage : listes d'attente passées, anciens liens (une fois par heure suffit)
  if (now.getUTCMinutes() >= 5) return n;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM attentes WHERE debut < ?').bind(now.toISOString()),
    env.DB.prepare('DELETE FROM eleve_liens WHERE expire_at < ?').bind(Date.now()),
    env.DB.prepare('DELETE FROM tokens_compte WHERE expire_at < ?').bind(Date.now())
  ]);
  return n;
}

/* ---------------- Tableau de bord élève ---------------- */

// Lien personnel : un jeton aléatoire envoyé par e-mail (seul son hachage est gardé en base)
async function creerLienEleve(env, email) {
  const buf = crypto.getRandomValues(new Uint8Array(24));
  const token = toHex(buf);
  await env.DB.prepare('INSERT INTO eleve_liens (token_hash, email, expire_at) VALUES (?, lower(?), ?)')
    .bind(await sha256Hex(token), email, Date.now() + LIEN_ELEVE_MS).run();
  return token;
}

async function emailDuLien(env, t) {
  if (typeof t !== 'string' || !/^[0-9a-f]{48}$/.test(t)) throw new HttpError(401, 'Lien invalide ou expiré');
  const r = await env.DB.prepare('SELECT email FROM eleve_liens WHERE token_hash = ? AND expire_at > ?')
    .bind(await sha256Hex(t), Date.now()).first();
  if (!r) throw new HttpError(401, 'Lien invalide ou expiré');
  return r.email;
}

// L'élève est identifié soit par son lien personnel (?t=), soit par sa session (compte élève)
async function emailEleve(req, env, t) {
  if (t) return emailDuLien(env, t);
  const user = await currentUser(req, env);
  if (!user || user.role !== 'eleve') throw new HttpError(401, 'Connexion requise');
  return user.email.toLowerCase();
}

async function creerTokenCompte(env, userId, usage, dureeMs) {
  const token = toHex(crypto.getRandomValues(new Uint8Array(24)));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM tokens_compte WHERE expire_at < ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO tokens_compte (token_hash, user_id, usage, expire_at, cree_at) VALUES (?, ?, ?, ?, ?)')
      .bind(await sha256Hex(token), userId, usage, Date.now() + dureeMs, Date.now())
  ]);
  return token;
}
async function lireTokenCompte(env, token, usage) {
  if (typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) throw new HttpError(400, 'Lien invalide ou expiré');
  const r = await env.DB.prepare('SELECT user_id FROM tokens_compte WHERE token_hash = ? AND usage = ? AND expire_at > ?')
    .bind(await sha256Hex(token), usage, Date.now()).first();
  if (!r) throw new HttpError(400, 'Lien invalide ou expiré. Recommence la demande.');
  return r;
}
const tropDeDemandes = async (env, userId) =>
  ((await env.DB.prepare('SELECT COUNT(*) AS n FROM tokens_compte WHERE user_id = ? AND cree_at > ?')
    .bind(userId, Date.now() - 3600e3).first())?.n || 0) >= 3;   // 3 demandes par heure

// Inscription : le compte reste inactif tant que l'adresse n'est pas confirmée par e-mail
async function eleveInscription(env, ctx, url, b) {
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const nom = str(b.nom, 2, 80, 'Nom');
  const pass = typeof b.password === 'string' ? b.password : '';
  if (!EMAIL_RE.test(email) || email.length > 120) throw bad('Adresse e-mail invalide.');
  if (pass.length < 8 || pass.length > 200) throw bad('Le mot de passe doit faire 8 caractères minimum.');
  const u = await env.DB.prepare('SELECT id, role, verifie FROM users WHERE email = ?').bind(email).first();
  if (!u) {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO users (id, email, pass, role, nom, verifie) VALUES (?, ?, ?, 'eleve', ?, 0)")
      .bind(id, email, await hashPass(pass), nom).run();
    const token = await creerTokenCompte(env, id, 'verif', 48 * 3600e3);
    const m = mailEleveVerification({ nom, lien: url.origin + '/compte.html?verif=' + token });
    envoyer(ctx, env, email, m.subject, m.text);
  } else if (u.role === 'eleve' && !u.verifie) {
    // Compte jamais confirmé : on repart des nouvelles informations (évite qu'un tiers « réserve » ton adresse)
    if (!(await tropDeDemandes(env, u.id))) {
      await env.DB.prepare('UPDATE users SET pass = ?, nom = ? WHERE id = ?').bind(await hashPass(pass), nom, u.id).run();
      const token = await creerTokenCompte(env, u.id, 'verif', 48 * 3600e3);
      const m = mailEleveVerification({ nom, lien: url.origin + '/compte.html?verif=' + token });
      envoyer(ctx, env, email, m.subject, m.text);
    }
  } else {
    const m = mailEleveDejaInscrit({ site: url.origin });
    envoyer(ctx, env, email, m.subject, m.text);
  }
  return json({ ok: true });   // même réponse dans tous les cas
}

async function eleveVerifier(env, url, b) {
  const t = await lireTokenCompte(env, b.token, 'verif');
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET verifie = 1 WHERE id = ?').bind(t.user_id),
    env.DB.prepare("DELETE FROM tokens_compte WHERE user_id = ? AND usage = 'verif'").bind(t.user_id)
  ]);
  const u = await env.DB.prepare('SELECT id, email, nom, role FROM users WHERE id = ?').bind(t.user_id).first();
  return json({ user: u }, 200, { 'set-cookie': await newSession(env, url, u.id) });
}

async function eleveMdpOublie(env, ctx, url, b) {
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email) || email.length > 120) throw bad('Adresse e-mail invalide.');
  const u = await env.DB.prepare("SELECT id, nom FROM users WHERE email = ? AND role = 'eleve'").bind(email).first();
  if (u && !(await tropDeDemandes(env, u.id))) {
    const token = await creerTokenCompte(env, u.id, 'reset', 3600e3);
    const m = mailEleveReset({ nom: u.nom, lien: url.origin + '/compte.html?reset=' + token });
    envoyer(ctx, env, email, m.subject, m.text);
  }
  return json({ ok: true });
}

async function eleveMdpReset(env, url, b) {
  const t = await lireTokenCompte(env, b.token, 'reset');
  const pass = typeof b.password === 'string' ? b.password : '';
  if (pass.length < 8 || pass.length > 200) throw bad('Le mot de passe doit faire 8 caractères minimum.');
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass = ?, verifie = 1 WHERE id = ?').bind(await hashPass(pass), t.user_id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(t.user_id),
    env.DB.prepare('DELETE FROM tokens_compte WHERE user_id = ?').bind(t.user_id)
  ]);
  const u = await env.DB.prepare('SELECT id, email, nom, role FROM users WHERE id = ?').bind(t.user_id).first();
  await env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(u.email).run();
  return json({ user: u }, 200, { 'set-cookie': await newSession(env, url, u.id) });
}

// Réponse identique que l'adresse existe ou non, pour ne rien révéler
async function eleveDemandeLien(env, ctx, url, b) {
  const email = typeof b.email === 'string' ? b.email.trim() : '';
  if (!EMAIL_RE.test(email) || email.length > 120) throw bad('Adresse e-mail invalide');
  const a = await env.DB.prepare('SELECT COUNT(*) AS n FROM reservations WHERE lower(eleve_email) = lower(?)').bind(email).first();
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM eleve_liens WHERE email = lower(?) AND expire_at > ?')
    .bind(email, Date.now() + LIEN_ELEVE_MS - 3600e3).first();   // liens créés depuis moins d'une heure
  if (a && a.n > 0 && recent && recent.n < 3) {
    const mail = mailEleveLien({ lien_url: url.origin + '/mes-reservations.html?t=' + await creerLienEleve(env, email) });
    envoyer(ctx, env, email, mail.subject, mail.text);
  }
  return json({ ok: true });
}

async function eleveReservations(req, env, url) {
  const email = await emailEleve(req, env, url.searchParams.get('t'));
  const nomEleve = (await env.DB.prepare('SELECT nom FROM users WHERE email = ? AND role = \'eleve\'').bind(email).first())?.nom
    || (await env.DB.prepare('SELECT eleve_nom FROM reservations WHERE lower(eleve_email) = ? ORDER BY created_at DESC').bind(email).first())?.eleve_nom || null;
  const rows = (await env.DB.prepare(
    `SELECT r.id, r.debut, r.fin, r.mode, r.statut, r.eleve_nom, r.contacts, m.nom AS matiere, p.nom AS prof_nom
     FROM reservations r JOIN matieres m ON m.id = r.matiere_id JOIN profiles p ON p.id = r.prof_id
     WHERE lower(r.eleve_email) = ? ORDER BY r.debut DESC LIMIT 300`
  ).bind(email).all()).results;
  const lim = Date.now() + DELAI_ANNULATION_H * 3600e3;
  return json({
    email, nom: nomEleve, delai: DELAI_ANNULATION_H, max_contacts: MAX_CONTACTS,
    reservations: rows.map(r => ({ ...r, peut_annuler: r.statut === 'confirme' && new Date(r.debut).getTime() >= lim,
      a_venir: new Date(r.fin).getTime() > Date.now() }))
  });
}

async function reservationEleve(env, email, id) {
  if (typeof id !== 'string') throw bad('Requête invalide');
  const r = await env.DB.prepare(
    `SELECT r.id, r.prof_id, r.debut, r.fin, r.mode, r.statut, r.contacts, r.eleve_nom, r.eleve_email,
            m.nom AS matiere, p.nom AS prof_nom, p.notif_email, u.email AS prof_email
     FROM reservations r JOIN matieres m ON m.id = r.matiere_id JOIN profiles p ON p.id = r.prof_id JOIN users u ON u.id = r.prof_id
     WHERE r.id = ? AND lower(r.eleve_email) = ?`
  ).bind(id, email).first();
  if (!r) throw new HttpError(404, 'Réservation introuvable');
  return r;
}

async function eleveIcs(req, env, url) {
  const email = await emailEleve(req, env, url.searchParams.get('t'));
  const r = await reservationEleve(env, email, url.searchParams.get('id'));
  const lieu = r.mode === 'presentiel' ? (await plageDuCreneau(env, r.prof_id, new Date(r.debut), new Date(r.fin), 'presentiel'))?.lieu : '';
  const ics = icsCalendrier([evenementCours({ ...r, lieu })]);
  return new Response(ics, { headers: {
    'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="cours.ics"', 'cache-control': 'no-store'
  } });
}

async function eleveAnnuler(req, env, ctx, url, b) {
  const email = await emailEleve(req, env, b.t);
  const r = await reservationEleve(env, email, b.id);
  if (r.statut !== 'confirme') return json({ ok: true });
  if (new Date(r.debut).getTime() < Date.now() + DELAI_ANNULATION_H * 3600e3)
    throw bad(`Il reste moins de ${DELAI_ANNULATION_H} h avant ce cours : écris directement à ${r.prof_nom} avec le bouton « Contacter ».`);
  const upd = await env.DB.prepare("UPDATE reservations SET statut = 'annule' WHERE id = ? AND statut = 'confirme'").bind(r.id).run();
  if (!upd.meta.changes) return json({ ok: true });
  ctx.waitUntil(notifierAttentes(env, ctx, url.origin, r.prof_id, r.debut, r.fin).catch(e => console.error('Liste d\'attente :', e && e.message)));
  const info = { ...r, site: url.origin };
  const mEleve = mailEleveAnnulationParEleve(info);
  envoyer(ctx, env, r.eleve_email, mEleve.subject, mEleve.text);
  if (r.notif_email) {
    const mProf = mailProfAnnulationParEleve(info);
    envoyer(ctx, env, r.prof_email, mProf.subject, mProf.text);
  }
  return json({ ok: true });
}

async function eleveContacter(req, env, ctx, url, b) {
  const email = await emailEleve(req, env, b.t);
  const message = str(b.message, 3, 1000, 'Message');
  const r = await reservationEleve(env, email, b.id);
  if (r.statut !== 'confirme') throw bad('Cette réservation est déjà annulée.');
  if (r.contacts >= MAX_CONTACTS) throw new HttpError(429, 'Tu as déjà envoyé plusieurs messages pour ce cours. Attends la réponse de ' + r.prof_nom + '.');
  await env.DB.prepare('UPDATE reservations SET contacts = contacts + 1 WHERE id = ?').bind(r.id).run();
  const mail = mailProfContact({ ...r, message, site: url.origin });
  envoyer(ctx, env, r.prof_email, mail.subject, mail.text, r.eleve_email);
  return json({ ok: true });
}

/* ---------------- Comptes ---------------- */

const enc = new TextEncoder();
const toB64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toHex = buf => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');

async function pbkdf2(pass, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
}
async function hashPass(pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return toB64(salt) + '$' + toB64(await pbkdf2(pass, salt));
}
async function checkPass(pass, stored) {
  const [s, h] = stored.split('$');
  const got = new Uint8Array(await pbkdf2(pass, fromB64(s)));
  const want = fromB64(h);
  let diff = got.length ^ want.length;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ (want[i] || 0);
  return diff === 0;
}
const sha256Hex = async s => toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

function cookie(url, value, maxAge) {
  return `sid=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}` + (url.protocol === 'https:' ? '; Secure' : '');
}

async function newSession(env, url, userId) {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256Hex(token), userId, Date.now() + SESSION_MS)
  ]);
  return cookie(url, token, SESSION_MS / 1000);
}

async function currentUser(req, env) {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)sid=([a-f0-9]{64})/);
  if (!m) return null;
  return await env.DB.prepare(
    `SELECT u.id, u.email, u.role, u.nom FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`
  ).bind(await sha256Hex(m[1]), Date.now()).first();
}

async function register(req, env, url, b) {
  const email = (typeof b.email === 'string' ? b.email.trim().toLowerCase() : '');
  const pass = typeof b.password === 'string' ? b.password : '';
  if (!EMAIL_RE.test(email) || email.length > 120) throw bad('Adresse email invalide.');
  if (pass.length < 8 || pass.length > 200) throw bad('Le mot de passe doit faire 8 caractères minimum.');
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare('INSERT INTO users (id, email, pass) VALUES (?, ?, ?)').bind(id, email, await hashPass(pass)).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message || e))) throw new HttpError(409, 'Un compte existe déjà avec cet email.');
    throw e;
  }
  return json({ user: { id, email } }, 200, { 'set-cookie': await newSession(env, url, id) });
}

async function login(req, env, url, b) {
  const email = (typeof b.email === 'string' ? b.email.trim().toLowerCase() : '');
  const pass = typeof b.password === 'string' ? b.password : '';
  const now = Date.now();
  const att = await env.DB.prepare('SELECT n, first_at FROM login_attempts WHERE email = ?').bind(email).first();
  if (att && now - att.first_at < 15 * 60000 && att.n >= 8) throw new HttpError(429, 'Trop d\'essais. Réessaie dans quelques minutes.');

  const u = await env.DB.prepare('SELECT id, email, pass, role, nom, verifie FROM users WHERE email = ?').bind(email).first();
  // Même durée de calcul que l'email existe ou non
  const ok = u ? await checkPass(pass, u.pass) : (await pbkdf2(pass, new Uint8Array(16)), false);
  if (!ok) {
    await env.DB.prepare(`INSERT INTO login_attempts (email, n, first_at) VALUES (?1, 1, ?2)
      ON CONFLICT(email) DO UPDATE SET
        n = CASE WHEN ?2 - first_at >= 900000 THEN 1 ELSE n + 1 END,
        first_at = CASE WHEN ?2 - first_at >= 900000 THEN ?2 ELSE first_at END`).bind(email, now).run();
    throw new HttpError(401, 'Email ou mot de passe incorrect.');
  }
  if (!u.verifie) throw new HttpError(403, 'Confirme d\'abord ton adresse avec le lien reçu par e-mail.');
  await env.DB.prepare('DELETE FROM login_attempts WHERE email = ?').bind(email).run();
  return json({ user: { id: u.id, email: u.email, role: u.role, nom: u.nom } }, 200, { 'set-cookie': await newSession(env, url, u.id) });
}

async function logout(req, env, url) {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)sid=([a-f0-9]{64})/);
  if (m) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(m[1])).run();
  return json({ ok: true }, 200, { 'set-cookie': cookie(url, '', 0) });
}

/* ---------------- Espace enseignant ---------------- */

async function creerProfil(env, user, b) {
  const nom = str(b.nom, 2, 80, 'Nom');
  try {
    await env.DB.prepare('INSERT INTO profiles (id, nom) VALUES (?, ?)').bind(user.id, nom).run();
  } catch (e) {
    if (/UNIQUE|PRIMARY/i.test(String(e.message || e))) throw new HttpError(409, 'Profil déjà créé');
    throw e;
  }
  return json({ ok: true });
}

async function majProfil(env, user, b) {
  const nom = str(b.nom, 2, 80, 'Nom');
  const bio = optStr(b.bio, 500, 'Présentation');
  const duree = Number(b.duree_creneau);
  if (!Number.isInteger(duree) || duree < 15 || duree > 240) throw bad('La durée doit être entre 15 et 240 minutes.');
  const notif = b.notif_email ? 1 : 0;
  await env.DB.prepare('UPDATE profiles SET nom = ?, bio = ?, duree_creneau = ?, notif_email = ? WHERE id = ?').bind(nom, bio, duree, notif, user.id).run();
  const profil = await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(user.id).first();
  return json({ profil });
}

async function donneesProf(env, user) {
  const [mat, pm, dispos, res] = await env.DB.batch([
    env.DB.prepare('SELECT id, nom, categorie FROM matieres ORDER BY nom'),
    env.DB.prepare('SELECT prof_id, matiere_id, tarif FROM prof_matieres WHERE prof_id = ?').bind(user.id),
    env.DB.prepare('SELECT * FROM disponibilites WHERE prof_id = ? ORDER BY debut').bind(user.id),
    env.DB.prepare(`SELECT r.*, m.nom AS matiere_nom FROM reservations r JOIN matieres m ON m.id = r.matiere_id
                    WHERE r.prof_id = ? AND r.statut = 'confirme' AND r.fin >= ? ORDER BY r.debut`)
      .bind(user.id, new Date().toISOString())
  ]);
  return json({
    matieres: mat.results, pm: pm.results, dispos: dispos.results,
    res: res.results.map(r => ({ ...r, matieres: { nom: r.matiere_nom } }))
  });
}

async function ajouterDispo(env, ctx, url, user, b) {
  const jour = Number(b.jour);
  if (!Number.isInteger(jour) || jour < 0 || jour > 6) throw bad('Jour invalide');
  if (!HM_RE.test(b.debut) || !HM_RE.test(b.fin) || b.fin <= b.debut) throw bad("L'heure de fin doit être après l'heure de début.");
  if (!MODES.includes(b.mode)) throw bad('Format invalide');
  const lieu = optStr(b.lieu, 120, 'Lieu');
  const { du, au } = periodeValidite(b.duree, b.jusqua, b.debut_validite);
  // Chevauchement : même jour, mêmes heures ET périodes de validité qui se recoupent
  const chev = await env.DB.prepare(
    `SELECT 1 FROM disponibilites WHERE prof_id = ?1 AND jour = ?2 AND debut < ?4 AND fin > ?3
       AND COALESCE(valide_du, '0000-01-01') <= ?6 AND COALESCE(valide_au, '9999-12-31') >= ?5`
  ).bind(user.id, jour, b.debut, b.fin, du || '0000-01-01', au || '9999-12-31').first();
  if (chev) throw bad('Cette plage chevauche une plage existante le même jour et la même période.');
  await env.DB.prepare('INSERT INTO disponibilites (id, prof_id, jour, debut, fin, mode, lieu, valide_du, valide_au) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), user.id, jour, b.debut, b.fin, b.mode, lieu, du, au).run();
  await notifierDispos(env, ctx, url, user);
  return json({ ok: true });
}

// Remplace la liste des matières de l'enseignant par celle reçue
async function enregistrerMatieres(env, user, b) {
  if (!Array.isArray(b.items) || b.items.length > 100) throw bad('Requête invalide');
  const stmts = [env.DB.prepare('DELETE FROM prof_matieres WHERE prof_id = ?').bind(user.id)];
  for (const it of b.items) {
    const id = Number(it.matiere_id);
    const tarif = it.tarif === null || it.tarif === '' || it.tarif === undefined ? null : Number(it.tarif);
    if (!Number.isInteger(id) || (tarif !== null && !(tarif >= 0 && tarif <= 1000))) throw bad('Matière ou tarif invalide');
    stmts.push(env.DB.prepare('INSERT OR REPLACE INTO prof_matieres (prof_id, matiere_id, tarif) VALUES (?, ?, ?)').bind(user.id, id, tarif));
  }
  try {
    await env.DB.batch(stmts);
  } catch (e) {
    if (/FOREIGN/i.test(String(e.message || e))) throw bad('Matière inconnue');
    throw e;
  }
  return json({ ok: true });
}

async function ajouterMatiere(env, b) {
  const nom = str(b.nom, 2, 40, 'Nom');
  if (!CATEGORIES.includes(b.categorie)) throw bad('Catégorie invalide');
  try {
    await env.DB.prepare('INSERT INTO matieres (nom, categorie) VALUES (?, ?)').bind(nom, b.categorie).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message || e))) throw new HttpError(409, 'Cette matière existe déjà dans la liste.');
    throw e;
  }
  return json({ ok: true });
}

/* ---------------- E-mails de l'enseignant ---------------- */

// Les modifications de disponibilités ne partent plus une par une : on note l'heure de la dernière
// modification, et la tâche planifiée envoie un seul récapitulatif quand l'enseignant a fini (10 min sans changement).
async function notifierDispos(env, ctx, url, user) {
  await env.DB.prepare('UPDATE profiles SET dispos_modif = ? WHERE id = ? AND notif_email = 1')
    .bind(new Date().toISOString(), user.id).run();
}

async function envoyerRecapDispos(env, now) {
  const site = env.SITE_URL || '';
  const seuil = new Date(now.getTime() - 10 * 60e3).toISOString();
  const rows = (await env.DB.prepare(
    `SELECT p.id, p.nom, u.email FROM profiles p JOIN users u ON u.id = p.id
     WHERE p.dispos_modif IS NOT NULL AND p.dispos_modif <= ? LIMIT 20`).bind(seuil).all()).results;
  for (const p of rows) {
    const upd = await env.DB.prepare('UPDATE profiles SET dispos_modif = NULL WHERE id = ? AND dispos_modif <= ?').bind(p.id, seuil).run();
    if (!upd.meta.changes) continue;
    const { results } = await env.DB.prepare('SELECT jour, debut, fin, mode, lieu, valide_au FROM disponibilites WHERE prof_id = ? AND (valide_au IS NULL OR valide_au >= ?)')
      .bind(p.id, parisParts(now).date).all();
    const m = mailProfDispos(p.nom, results, site);
    try { await sendMail(env, p.email, m.subject, m.text); } catch (e) { console.error('Récap dispos non envoyé :', e && e.message); }
  }
}

// Annulation par l'enseignant : l'élève est toujours prévenu ; l'enseignant reçoit une copie s'il l'a activé
async function annuler(env, ctx, url, user, id) {
  const r = await env.DB.prepare(
    `SELECT r.debut, r.fin, r.mode, r.eleve_nom, r.eleve_email, m.nom AS matiere, p.nom AS prof_nom, p.notif_email
     FROM reservations r JOIN matieres m ON m.id = r.matiere_id JOIN profiles p ON p.id = r.prof_id
     WHERE r.id = ? AND r.prof_id = ? AND r.statut = 'confirme'`
  ).bind(id, user.id).first();
  if (!r) return json({ ok: true });
  const upd = await env.DB.prepare("UPDATE reservations SET statut = 'annule' WHERE id = ? AND prof_id = ? AND statut = 'confirme'")
    .bind(id, user.id).run();
  if (!upd.meta.changes) return json({ ok: true });
  ctx.waitUntil(notifierAttentes(env, ctx, url.origin, user.id, r.debut, r.fin).catch(e => console.error('Liste d\'attente :', e && e.message)));
  const info = { ...r, site: url.origin };
  const mEleve = mailEleveAnnulation(info);
  envoyer(ctx, env, r.eleve_email, mEleve.subject, mEleve.text);
  if (r.notif_email) {
    const mProf = mailProfAnnulation(info);
    envoyer(ctx, env, user.email, mProf.subject, mProf.text);
  }
  return json({ ok: true });
}

/* ---------------- Période de validité d'une plage ---------------- */

const addJours = (ymd, n) => {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Renvoie { du, au } (dates de Paris, AAAA-MM-JJ ; null = sans limite)
function periodeValidite(duree, jusqua, depuis) {
  const t = parisParts(new Date());          // aujourd'hui à Paris
  const [y, m] = t.date.split('-').map(Number);
  switch (duree) {
    case undefined:
    case null:
    case 'illimite': return { du: null, au: null };
    case 'semaine':  return { du: t.date, au: addJours(t.date, (7 - t.dow) % 7) };   // jusqu'à dimanche
    case 'semaine_pro': {   // lundi → dimanche de la semaine prochaine
      const lundi = addJours(t.date, ((8 - t.dow) % 7) || 7);
      return { du: lundi, au: addJours(lundi, 6) };
    }
    case 'mois':     return { du: t.date, au: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
    case 'annee':    return { du: t.date, au: y + '-12-31' };
    case 'date': {
      if (typeof jusqua !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(jusqua) || isNaN(new Date(jusqua + 'T00:00:00Z')))
        throw bad('Choisis une date de fin valide.');
      if (jusqua < t.date) throw bad('La date de fin est déjà passée.');
      if (jusqua > addJours(t.date, 800)) throw bad('La date de fin est trop lointaine.');
      return { du: t.date, au: jusqua };
    }
    case 'periode': {
      const ok = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v + 'T00:00:00Z'));
      if (!ok(depuis) || !ok(jusqua)) throw bad('Choisis une date de début et une date de fin valides.');
      if (jusqua < depuis) throw bad('La date de fin doit être après la date de début.');
      if (jusqua < t.date) throw bad('La date de fin est déjà passée.');
      if (jusqua > addJours(t.date, 800) || depuis > addJours(t.date, 800)) throw bad('Les dates sont trop lointaines.');
      return { du: depuis < t.date ? t.date : depuis, au: jusqua };
    }
    default: throw bad('Durée invalide');
  }
}
