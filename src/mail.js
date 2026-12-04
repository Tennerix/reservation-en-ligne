// Envoi des e-mails (SMTP Gmail avec un mot de passe d'application),
// de la même façon que BeachStats. Pour passer plus tard à Cloudflare Email
// Service avec ton propre nom de domaine, seule la fonction sendMail change.
import { WorkerMailer } from 'worker-mailer';

const TZ = 'Europe/Paris';
const fmtJour = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const fmtHeure = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const ORDRE_JOURS = [1, 2, 3, 4, 5, 6, 0];
const MODE_LABEL = { visio: 'Visio', presentiel: 'Présentiel', les_deux: 'Visio ou présentiel' };

const quand = iso => {
  const d = new Date(iso);
  return fmtJour.format(d) + ' à ' + fmtHeure.format(d).replace(':', 'h');
};
const fmtFin = new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const jusquau = ymd => ymd ? ", jusqu'au " + fmtFin.format(new Date(ymd + 'T00:00:00Z')) : '';
const hhmm = t => String(t).slice(0, 5).replace(':', 'h');
// Une valeur saisie par un élève ne doit jamais pouvoir ajouter de lignes à un e-mail
const une = s => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();

export async function sendMail(env, to, subject, text, replyTo, attachments) {
  if (env.MAIL_DEBUG === '1') {
    console.log('[MAIL_DEBUG]', to, '|', subject, '\n' + text);
    return;
  }
  if (!env.GMAIL_USER || !env.GMAIL_APP_PASSWORD) {
    console.error("Envoi d'e-mail impossible : GMAIL_USER ou GMAIL_APP_PASSWORD manquant.");
    return;
  }
  const mailer = await WorkerMailer.connect({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    credentials: {
      username: env.GMAIL_USER,
      password: env.GMAIL_APP_PASSWORD.replace(/\s+/g, '')
    },
    authType: 'plain'
  });
  try {
    await mailer.send({
      from: { name: 'Cours particuliers', email: env.GMAIL_USER },
      to: { email: to },
      subject,
      text,
      ...(replyTo ? { reply: { email: replyTo } } : {}),
      ...(attachments && attachments.length ? { attachments } : {})
    });
  } finally {
    await mailer.close();
  }
}

// Un échec d'e-mail ne doit jamais faire échouer la réservation
export function envoyer(ctx, env, to, subject, text, replyTo, attachments) {
  ctx.waitUntil(
    sendMail(env, to, subject, text, replyTo, attachments).catch(e => console.error("Échec de l'envoi d'un e-mail :", e && e.message))
  );
}

/* ---------- Agenda (.ics et lien Google Agenda) ---------- */

const icsEsc = t => String(t ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsDate = iso => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const _enc = new TextEncoder();
// Les lignes d'un fichier .ics sont limitées à 75 octets : on les « plie » avec une espace
function plie(line) {
  if (_enc.encode(line).length <= 75) return line;
  const out = []; let cur = '', len = 0, max = 75;
  for (const ch of line) {
    const l = _enc.encode(ch).length;
    if (len + l > max) { out.push(cur); cur = ''; len = 0; max = 74; }
    cur += ch; len += l;
  }
  out.push(cur);
  return out.join('\r\n ');
}
// evs : [{ id, debut, fin, titre, description, lieu }]
export function icsCalendrier(evs) {
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Xirennet//Cours particuliers//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  const stamp = icsDate(new Date().toISOString());
  for (const e of evs) {
    L.push('BEGIN:VEVENT', 'UID:' + e.id + '@cours-particuliers', 'DTSTAMP:' + stamp,
      'DTSTART:' + icsDate(e.debut), 'DTEND:' + icsDate(e.fin), 'SUMMARY:' + icsEsc(e.titre));
    if (e.lieu) L.push('LOCATION:' + icsEsc(e.lieu));
    if (e.description) L.push('DESCRIPTION:' + icsEsc(e.description));
    L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEsc(e.titre), 'TRIGGER:-PT1H', 'END:VALARM', 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(plie).join('\r\n') + '\r\n';
}
export function icsPieceJointe(evs) {
  const bytes = _enc.encode(icsCalendrier(evs));
  let bin = ''; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return [{ filename: 'cours.ics', content: btoa(bin), mimeType: 'text/calendar; charset=utf-8; method=PUBLISH' }];
}
// Événement d'agenda correspondant à une réservation (r : champs de réservation + matiere, prof_nom, mode, lieu)
export function evenementCours(r) {
  return {
    id: r.id, debut: r.debut, fin: r.fin, titre: 'Cours de ' + r.matiere + ' avec ' + r.prof_nom,
    description: 'Format : ' + MODE_LABEL[r.mode] + (r.mode === 'visio' ? ' (ton enseignant t\'enverra le lien)' : ''),
    lieu: r.mode === 'presentiel' ? r.lieu : ''
  };
}
export function lienGoogleAgenda(e) {
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(e.titre) +
    '&dates=' + icsDate(e.debut) + '/' + icsDate(e.fin) + '&details=' + encodeURIComponent(e.description || '') +
    (e.lieu ? '&location=' + encodeURIComponent(e.lieu) : '');
}
const listeDates = dates => dates.map(d => '- ' + quand(d)).join('\n');

/* ---------- Réservation ---------- */

// r : { debut, dates?, matiere, mode, lieu, eleve_nom, eleve_email, eleve_tel, message, prof_nom, duree, lien_url, evenements? }
export function mailEleveReservation(r) {
  const multi = r.dates && r.dates.length > 1;
  const quandTxt = multi
    ? `Dates (${r.dates.length} cours de ${r.duree} min) :\n${listeDates(r.dates)}`
    : `Date : ${quand(r.debut)} (${r.duree} min)`;
  const g = !multi && r.evenements ? '\nOu directement dans Google Agenda :\n' + lienGoogleAgenda(r.evenements[0]) + '\n' : '';
  return {
    subject: multi ? `Réservations confirmées : ${r.dates.length} cours` : 'Réservation confirmée : ' + quand(r.debut),
    text:
`Bonjour ${une(r.eleve_nom)},

${multi ? 'Tes réservations sont confirmées.' : 'Ta réservation est confirmée.'}

Matière : ${r.matiere}
Enseignant : ${r.prof_nom}
${quandTxt}
Format : ${MODE_LABEL[r.mode]}${r.mode === 'presentiel' && r.lieu ? '\nLieu : ' + r.lieu : ''}

${r.prof_nom} te contactera à cette adresse${r.mode === 'visio' ? " pour t'envoyer le lien de la visio" : ''}.

Pour ajouter ${multi ? 'ces cours' : 'ce cours'} à ton agenda (Google Agenda, Outlook, Apple), ouvre le fichier cours.ics joint à ce message.${g}
Pour voir, annuler ou écrire à ${r.prof_nom} au sujet de tes cours, ton lien personnel :
${r.lien_url}
(Ne le transmets à personne : il donne accès à tes réservations.)

À bientôt !`
  };
}

export function mailProfReservation(r) {
  const multi = r.dates && r.dates.length > 1;
  return {
    subject: multi ? `Nouvelles réservations : ${r.dates.length} cours (${une(r.eleve_nom)})` : 'Nouvelle réservation : ' + quand(r.debut),
    text:
`Bonjour ${r.prof_nom},

Un élève vient de réserver ${multi ? 'une série de cours' : 'un cours'}.

${multi ? `Dates (${r.dates.length} cours de ${r.duree} min) :\n${listeDates(r.dates)}` : `Date : ${quand(r.debut)} (${r.duree} min)`}
Matière : ${r.matiere}
Format : ${MODE_LABEL[r.mode]}${r.mode === 'presentiel' && r.lieu ? '\nLieu : ' + r.lieu : ''}

Élève : ${une(r.eleve_nom)}
Email : ${une(r.eleve_email)}${r.eleve_tel ? '\nTéléphone : ' + une(r.eleve_tel) : ''}${r.message ? '\nMessage : ' + une(r.message) : ''}

Tu retrouves toutes tes réservations dans ton espace enseignant : ${r.site}/prof.html

(Tu reçois ce message car les notifications sont activées dans ton profil.)`
  };
}

/* ---------- Annulation ---------- */

export function mailEleveAnnulation(r) {
  return {
    subject: 'Cours annulé : ' + quand(r.debut),
    text:
`Bonjour ${une(r.eleve_nom)},

Ton cours de ${r.matiere} avec ${r.prof_nom} prévu le ${quand(r.debut)} a été annulé.

Tu peux réserver un autre créneau ici : ${r.site}/

Désolé pour la gêne.`
  };
}

export function mailProfAnnulation(r) {
  return {
    subject: 'Réservation annulée : ' + quand(r.debut),
    text:
`Bonjour ${r.prof_nom},

Tu as annulé la réservation suivante. Le créneau est de nouveau disponible.

Date : ${quand(r.debut)}
Matière : ${r.matiere}
Élève : ${une(r.eleve_nom)} (${une(r.eleve_email)}) ; il a reçu un e-mail d'annulation.

(Tu reçois ce message car les notifications sont activées dans ton profil.)`
  };
}

/* ---------- Disponibilités ---------- */

export function mailProfDispos(prof_nom, dispos, site) {
  const tri = [...dispos].sort((a, b) => ORDRE_JOURS.indexOf(a.jour) - ORDRE_JOURS.indexOf(b.jour) || a.debut.localeCompare(b.debut));
  const liste = tri.length
    ? tri.map(d => `- ${JOURS[d.jour]} de ${hhmm(d.debut)} à ${hhmm(d.fin)} (${MODE_LABEL[d.mode]}${d.lieu ? ', ' + d.lieu : ''}${jusquau(d.valide_au)})`).join('\n')
    : "Aucune plage pour l'instant.";
  return {
    subject: 'Tes disponibilités ont été mises à jour',
    text:
`Bonjour ${prof_nom},

Tes disponibilités viennent d'être modifiées. Voici ce que voient les élèves :

${liste}

Tu peux les modifier ici : ${site}/prof.html

(Tu reçois ce message car les notifications sont activées dans ton profil.)`
  };
}


/* ---------- Espace élève ---------- */

export function mailEleveLien(r) {
  return {
    subject: 'Ton lien pour gérer tes réservations',
    text:
`Bonjour,

Voici ton lien personnel pour voir tes cours, les annuler ou écrire à ton enseignant :
${r.lien_url}

Il reste valable 60 jours. Ne le transmets à personne.

Si tu n'as rien demandé, ignore simplement ce message.`
  };
}

export function mailEleveAnnulationParEleve(r) {
  return {
    subject: 'Annulation prise en compte : ' + quand(r.debut),
    text:
`Bonjour ${une(r.eleve_nom)},

Ton cours de ${r.matiere} avec ${r.prof_nom} prévu le ${quand(r.debut)} est bien annulé.

Tu peux réserver un autre créneau ici : ${r.site}/`
  };
}

export function mailProfAnnulationParEleve(r) {
  return {
    subject: 'Annulation par l\'élève : ' + quand(r.debut),
    text:
`Bonjour ${r.prof_nom},

${une(r.eleve_nom)} (${une(r.eleve_email)}) a annulé son cours.

Date : ${quand(r.debut)}
Matière : ${r.matiere}

Le créneau est de nouveau disponible.

(Tu reçois ce message car les notifications sont activées dans ton profil.)`
  };
}

export function mailProfContact(r) {
  return {
    subject: 'Message de ' + une(r.eleve_nom) + ' (cours du ' + quand(r.debut) + ')',
    text:
`Bonjour ${r.prof_nom},

${une(r.eleve_nom)} t'écrit au sujet de son cours de ${r.matiere} du ${quand(r.debut)} :

${String(r.message).replace(/\r/g, '').trim()}

Tu peux répondre directement à ce message (adresse de l'élève : ${une(r.eleve_email)}).`
  };
}

/* ---------- Compte élève ---------- */

export function mailEleveVerification(r) {
  return {
    subject: 'Confirme ton adresse e-mail',
    text:
`Bonjour ${une(r.nom)},

Pour activer ton compte élève, clique sur ce lien :
${r.lien}

Il est valable 48 heures. Si tu n'as pas créé de compte, ignore simplement ce message.`
  };
}

export function mailEleveReset(r) {
  return {
    subject: 'Choisis un nouveau mot de passe',
    text:
`Bonjour ${une(r.nom)},

Pour choisir un nouveau mot de passe, clique sur ce lien :
${r.lien}

Il est valable 1 heure. Si tu n'as rien demandé, ignore ce message : ton mot de passe actuel reste valable.`
  };
}

export function mailEleveDejaInscrit(r) {
  return {
    subject: 'Tu as déjà un compte',
    text:
`Bonjour,

Quelqu'un (probablement toi) vient de demander la création d'un compte avec cette adresse, mais elle en a déjà un.

Connecte-toi ici : ${r.site}/compte.html
Mot de passe oublié ? Utilise le lien « Mot de passe oublié » sur cette page.`
  };
}

/* ---------- Rappel et liste d'attente ---------- */

export function mailEleveRappel(r) {
  return {
    subject: 'Rappel : ton cours ' + quand(r.debut),
    text:
`Bonjour ${une(r.eleve_nom)},

Petit rappel : tu as cours bientôt.

Matière : ${r.matiere}
Enseignant : ${r.prof_nom}
Date : ${quand(r.debut)}
Format : ${MODE_LABEL[r.mode]}${r.mode === 'presentiel' && r.lieu ? '\nLieu : ' + r.lieu : ''}

Un empêchement ? Tu peux annuler (jusqu'à 24 h avant) ou écrire à ${r.prof_nom} ici :
${r.lien_url}

À tout à l'heure !`
  };
}

export function mailEleveRappel15(r) {
  return {
    subject: 'Ton cours commence dans 15 minutes',
    text:
`Bonjour ${une(r.eleve_nom)},

Ton cours de ${r.matiere} avec ${r.prof_nom} commence dans 15 minutes (${quand(r.debut)}).
Format : ${MODE_LABEL[r.mode]}${r.mode === 'presentiel' && r.lieu ? '\nLieu : ' + r.lieu : ''}

À tout de suite !`
  };
}

export function mailEleveAttenteInscrite(r) {
  return {
    subject: 'Liste d\'attente : ' + quand(r.debut),
    text:
`Bonjour ${une(r.nom)},

C'est noté : si le créneau de ${r.matiere} avec ${r.prof_nom} du ${quand(r.debut)} se libère, tu recevras un e-mail tout de suite.

Les places sont attribuées au premier qui réserve. Pas besoin de répondre à ce message.`
  };
}

export function mailEleveCreneauLibre(r) {
  return {
    subject: 'Un créneau s\'est libéré : ' + quand(r.debut),
    text:
`Bonjour ${une(r.nom)},

Bonne nouvelle : le créneau de ${r.matiere} avec ${r.prof_nom} du ${quand(r.debut)} vient de se libérer.

Il est attribué au premier qui réserve, donc ne tarde pas :
${r.site}/

(Tu reçois ce message car tu t'étais inscrit(e) sur la liste d'attente.)`
  };
}
