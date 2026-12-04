/* Espace élève : connexion, tableau de bord, agenda */
const params = new URLSearchParams(location.search);
const T = params.get('t');
const PALETTE = ['#14213d', '#1b6ca8', '#1f7a4d', '#8a4fb0', '#c2571a', '#0f8b8d', '#a23b72'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MOISC = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const JCOURTS = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
const vues = ['Load', 'Auth', 'Reset', 'Prof', 'Dash'];
const montrer = v => vues.forEach(x => $('#v' + x).hidden = (x !== v));
const banner = (html, cls = 'err') => $('#banner').innerHTML = html ? '<div class="alert ' + cls + '">' + html + '</div>' : '';

let DATA = null, EV = [], vue = 'liste', cur = null, sel = null, mode = 'session';

/* ---------- Dates (toujours à l'heure de Paris) ---------- */
const fmtP = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
const DOWN = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function P(d) {
  const o = {}; fmtP.formatToParts(d).forEach(x => o[x.type] = x.value);
  return { y: +o.year, m: +o.month - 1, d: +o.day, h: +o.hour, mi: +o.minute, dow: DOWN[o.weekday] };
}
const key = (y, m, d) => y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
const utc = (y, m, d) => new Date(Date.UTC(y, m, d));
const mondayOf = c => { const off = (utc(c.y, c.m, c.d).getUTCDay() + 6) % 7; const x = utc(c.y, c.m, c.d - off); return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate() }; };
const addD = (c, n) => { const x = utc(c.y, c.m, c.d + n); return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate() }; };
const hh = (h, mi) => String(h).padStart(2, '0') + 'h' + String(mi).padStart(2, '0');
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const colorOf = nom => { let h = 0; for (const c of nom) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };

/* ---------- Données ---------- */
function preparer(list) {
  return list.map(r => {
    const start = new Date(r.debut), end = new Date(r.fin), p = P(start);
    return { ...r, start, end, p, k: key(p.y, p.m, p.d), color: colorOf(r.matiere), passe: end.getTime() <= Date.now(),
      dur: Math.round((end - start) / 60000), off: r.statut === 'annule' };
  }).sort((a, b) => a.start - b.start);
}

async function chargerDash() {
  const r = await api('GET', '/eleve/reservations' + (T ? '?t=' + encodeURIComponent(T) : ''));
  if (r.error) return r;
  DATA = r.data; EV = preparer(DATA.reservations);
  const t = P(new Date()); cur = { y: t.y, m: t.m, d: t.d }; sel = key(t.y, t.m, t.d);
  return r;
}

function quandRelatif(e) {
  const ms = e.start - Date.now();
  if (ms < 0) return 'en cours';
  const t = P(new Date()), j = Math.round((utc(e.p.y, e.p.m, e.p.d) - utc(t.y, t.m, t.d)) / 86400000);
  if (j === 0) return ms < 3600e3 ? 'dans ' + Math.max(1, Math.round(ms / 60000)) + ' min' : 'aujourd\'hui, dans ' + Math.round(ms / 3600e3) + ' h';
  if (j === 1) return 'demain';
  return 'dans ' + j + ' jours';
}

/* ---------- Tableau de bord ---------- */
function afficherDash() {
  montrer('Dash');
  const prenom = (DATA.nom || '').split(' ')[0];
  $('#hello').textContent = prenom ? 'Bonjour ' + prenom : 'Bonjour';
  const aVenir = EV.filter(e => !e.off && !e.passe);
  const suivis = EV.filter(e => !e.off && e.passe);
  const annules = EV.filter(e => e.off);
  $('#sub').textContent = DATA.email;
  const nx = aVenir[0];
  $('#next').innerHTML = nx
    ? '<div class="next"><div class="grow"><span class="in">' + esc(quandRelatif(nx)) + '</span><div class="when">' + esc(cap(fmtJour.format(nx.start))) + ' · ' + hh(nx.p.h, nx.p.mi) + '</div>' +
      '<div class="what">' + esc(nx.matiere) + ' avec ' + esc(nx.prof_nom) + ' · ' + MODE_LABEL[nx.mode] + '</div></div>' +
      '<button type="button" class="btn" data-ouvrir="' + nx.id + '">Détails</button></div>'
    : '<div class="next"><div class="grow"><div class="when">Aucun cours à venir</div><div class="what">Réserve un créneau quand tu veux.</div></div><a class="btn" href="index.html">Réserver</a></div>';
  const heures = suivis.reduce((a, e) => a + e.dur, 0) / 60;
  $('#stats').innerHTML =
    '<div class="stat gold"><b>' + aVenir.length + '</b><span>cours à venir</span></div>' +
    '<div class="stat ok"><b>' + suivis.length + '</b><span>cours suivis</span></div>' +
    '<div class="stat"><b>' + (Math.round(heures * 10) / 10).toString().replace('.', ',') + ' h</b><span>de cours au total</span></div>' +
    '<div class="stat"><b>' + annules.length + '</b><span>annulés</span></div>';
  rendre();
}

function rendre() {
  $$('#views button').forEach(b => b.classList.toggle('on', b.dataset.v === vue));
  $('#navRow').hidden = vue === 'liste';
  if (vue === 'liste') return rendreListe();
  if (vue === 'mois') return rendreMois();
  rendreSemaine();
}

function carteEv(e) {
  const statut = e.off ? '<span class="pill bad">Annulé</span>' : e.passe ? '<span class="pill">Terminé</span>' : '<span class="pill ok">Confirmé</span>';
  return '<div class="ev' + (e.off ? ' off' : '') + '" style="--c:' + e.color + '" data-ouvrir="' + e.id + '">' +
    '<div class="day"><b>' + e.p.d + '</b><span>' + MOISC[e.p.m] + '</span></div>' +
    '<div class="txt"><b>' + esc(e.matiere) + ' · ' + hh(e.p.h, e.p.mi) + '</b><div class="meta">' + esc(cap(fmtJour.format(e.start).split(' ')[0])) + ' · avec ' + esc(e.prof_nom) + ' · ' + MODE_LABEL[e.mode] + '</div></div>' +
    statut + '</div>';
}

function rendreListe() {
  $('#content').innerHTML = '';
  const av = EV.filter(e => !e.off && !e.passe), pa = EV.filter(e => e.off || e.passe).reverse();
  $('#content').innerHTML =
    '<div class="grp">À venir</div>' + (av.length ? av.map(carteEv).join('') : '<p class="vide">Rien de prévu pour l\'instant. <a href="index.html">Réserver un créneau</a></p>') +
    (pa.length ? '<div class="grp">Passés et annulés</div>' + pa.map(carteEv).join('') : '');
}

function chipsDuJour(k, max) {
  const l = EV.filter(e => e.k === k);
  return l.slice(0, max).map(e => '<span class="chip' + (e.off ? ' off' : '') + (e.passe ? ' past' : '') + '" style="--c:' + e.color + '" data-ouvrir="' + e.id + '">' + hh(e.p.h, e.p.mi) + ' ' + esc(e.matiere) + '</span>').join('') +
    (l.length > max ? '<div class="more">+' + (l.length - max) + '</div>' : '');
}

function rendreMois() {
  $('#navTitre').textContent = MOIS[cur.m] + ' ' + cur.y;
  const first = utc(cur.y, cur.m, 1), off = (first.getUTCDay() + 6) % 7, t = P(new Date());
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const x = utc(cur.y, cur.m, 1 - off + i), y = x.getUTCFullYear(), m = x.getUTCMonth(), d = x.getUTCDate(), k = key(y, m, d);
    cells += '<div class="cell' + (m !== cur.m ? ' out' : '') + (k === key(t.y, t.m, t.d) ? ' today' : '') + (k === sel ? ' sel' : '') + '" data-jour="' + k + '"><div class="n">' + d + '</div>' + chipsDuJour(k, 2) + '</div>';
  }
  const jour = EV.filter(e => e.k === sel);
  const [sy, sm, sd] = sel.split('-').map(Number);
  $('#content').innerHTML = '<div class="month"><div class="hd">' + JCOURTS.map(j => '<div>' + j + '</div>').join('') + '</div><div class="grid">' + cells + '</div></div>' +
    '<div class="dayList"><div class="grp">' + esc(cap(fmtJour.format(utc(sy, sm - 1, sd)))) + '</div>' + (jour.length ? jour.map(carteEv).join('') : '<p class="vide">Aucun cours ce jour-là.</p>') + '</div>';
}

function rendreSemaine() {
  const lun = mondayOf(cur), jours = Array.from({ length: 7 }, (_, i) => addD(lun, i)), t = P(new Date()), kt = key(t.y, t.m, t.d);
  const dim = jours[6];
  $('#navTitre').textContent = lun.d + (lun.m === dim.m ? '' : ' ' + MOISC[lun.m]) + ' – ' + dim.d + ' ' + MOISC[dim.m] + ' ' + dim.y;
  const ks = jours.map(j => key(j.y, j.m, j.d)), evs = EV.filter(e => ks.includes(e.k));
  let h0 = 8, h1 = 20;
  evs.forEach(e => { h0 = Math.min(h0, e.p.h); h1 = Math.max(h1, Math.ceil((e.p.h * 60 + e.p.mi + e.dur) / 60)); });
  h1 = Math.min(h1, 24);
  const H = 48, hrs = Array.from({ length: h1 - h0 }, (_, i) => '<div>' + String(h0 + i).padStart(2, '0') + 'h</div>').join('');
  let html = '<div class="week"><div class="hd"></div>' + jours.map((j, i) => '<div class="hd' + (ks[i] === kt ? ' today' : '') + '">' + JCOURTS[i] + '<b>' + j.d + '</b></div>').join('') +
    '<div class="hrs">' + hrs + '</div>';
  ks.forEach(k => {
    const col = evs.filter(e => e.k === k).map(e => {
      const top = ((e.p.h * 60 + e.p.mi) - h0 * 60) / 60 * H, ht = Math.max(30, e.dur / 60 * H - 2);
      return '<div class="blk' + (e.off ? ' off' : '') + (e.passe ? ' past' : '') + '" style="--c:' + e.color + ';top:' + top + 'px;height:' + ht + 'px" data-ouvrir="' + e.id + '"><b>' + hh(e.p.h, e.p.mi) + '</b>' + esc(e.matiere) + '</div>';
    }).join('');
    const now = (k === kt && t.h >= h0 && t.h < h1) ? '<div class="now" style="top:' + (((t.h * 60 + t.mi) - h0 * 60) / 60 * H) + 'px"></div>' : '';
    html += '<div class="col' + (k === kt ? ' today' : '') + '" style="height:' + ((h1 - h0) * H) + 'px">' + col + now + '</div>';
  });
  $('#content').innerHTML = '<div class="weekWrap">' + html + '</div>' +
    (evs.length ? '' : '<p class="vide" style="margin-top:12px">Aucun cours cette semaine.</p>');
}

/* ---------- Navigation de l'agenda ---------- */
function bouger(n) {
  if (vue === 'mois') { const x = utc(cur.y, cur.m + n, 1); cur = { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: 1 }; }
  else cur = addD(cur, 7 * n);
  rendre();
}
$('#prev').onclick = () => bouger(-1);
$('#nextB').onclick = () => bouger(1);
$('#auj').onclick = () => { const t = P(new Date()); cur = { y: t.y, m: t.m, d: t.d }; sel = key(t.y, t.m, t.d); rendre(); };
$('#views').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { vue = b.dataset.v; rendre(); } });

/* ---------- Détail, annulation, contact ---------- */
let courant = null;
function ouvrir(id) {
  const e = EV.find(x => x.id === id); if (!e) return; courant = e;
  $('#evTitre').textContent = e.matiere + ' avec ' + e.prof_nom;
  $('#evDet').innerHTML =
    '<div><span>Date</span><b>' + esc(cap(fmtJour.format(e.start))) + '</b></div>' +
    '<div><span>Heure</span><b>' + hh(e.p.h, e.p.mi) + ' – ' + (() => { const q = P(e.end); return hh(q.h, q.mi); })() + ' (' + e.dur + ' min)</b></div>' +
    '<div><span>Format</span><b>' + MODE_LABEL[e.mode] + '</b></div>' +
    '<div><span>Statut</span><b>' + (e.off ? 'Annulé' : e.passe ? 'Terminé' : 'Confirmé') + '</b></div>';
  const actif = !e.off && !e.passe;
  $('#evNote').textContent = actif && !e.peut_annuler ? 'Moins de ' + DATA.delai + ' h avant le cours : pour annuler, écris à ton enseignant.' : '';
  $('#evActs').innerHTML = '<button type="button" class="btn ghost" id="evFerme">Fermer</button>' +
    (actif ? '<a class="btn ghost" href="/api/eleve/ics?id=' + encodeURIComponent(e.id) + (T ? '&t=' + encodeURIComponent(T) : '') + '" download="cours.ics">Ajouter à mon agenda</a>' : '') +
    (actif ? '<button type="button" class="btn ghost" id="evContact">Contacter</button>' : '') +
    (actif && e.peut_annuler ? '<button type="button" class="btn danger" id="evAnnule">Annuler ce cours</button>' : '');
  $('#evFerme').onclick = () => $('#dlgEv').close();
  if ($('#evContact')) $('#evContact').onclick = () => { $('#dlgEv').close(); $('#msgSous').textContent = e.matiere + ' · ' + cap(fmtJour.format(e.start)) + ' à ' + hh(e.p.h, e.p.mi); $('#msgTxt').value = ''; $('#msgErr').innerHTML = ''; $('#dlgMsg').showModal(); };
  if ($('#evAnnule')) $('#evAnnule').onclick = async ev => {
    if (!confirm('Annuler ce cours ? Un e-mail de confirmation te sera envoyé.')) return;
    ev.target.disabled = true;
    const r = await api('POST', '/eleve/annuler', { t: T || undefined, id: e.id });
    $('#dlgEv').close();
    if (r.error) toast(r.error.message, 'err'); else toast('Cours annulé');
    await recharger();
  };
  $('#dlgEv').showModal();
}
document.addEventListener('click', e => {
  const o = e.target.closest('[data-ouvrir]'), j = e.target.closest('[data-jour]');
  if (o) { e.stopPropagation(); return ouvrir(o.dataset.ouvrir); }
  if (j) { sel = j.dataset.jour; rendre(); }
});
$('#msgNon').onclick = () => $('#dlgMsg').close();
$('#msgOk').onclick = async () => {
  const message = $('#msgTxt').value.trim();
  if (message.length < 3) { $('#msgErr').innerHTML = '<div class="alert err">Écris un message.</div>'; return; }
  $('#msgOk').disabled = true;
  const r = await api('POST', '/eleve/contacter', { t: T || undefined, id: courant.id, message });
  $('#msgOk').disabled = false;
  if (r.error) { $('#msgErr').innerHTML = '<div class="alert err">' + esc(r.error.message) + '</div>'; return; }
  $('#dlgMsg').close(); toast('Message envoyé à ' + courant.prof_nom); await recharger();
};
async function recharger() { const r = await chargerDash(); if (!r.error) afficherDash(); }

/* ---------- Connexion / inscription ---------- */
function barre(user) {
  const b = $('#userBar');
  if (user) { b.innerHTML = '<span>' + esc(user.nom || user.email) + '</span><button type="button" class="btn ghost petit" id="bOut" style="color:#fff;border-color:rgba(255,255,255,.35)">Déconnexion</button>';
    $('#bOut').onclick = async () => { await api('POST', '/logout', {}); location.href = 'compte.html'; }; }
  else if (T) b.innerHTML = '<a class="lien" href="compte.html">Créer un compte</a>';
  else b.innerHTML = '<a class="lien" href="index.html">Réserver un cours</a>';
}
const formAff = f => ['In', 'Up', 'Oubli'].forEach(x => { $('#f' + x).hidden = (x !== f); });
$('#tabIn').onclick = () => { $('#tabIn').classList.add('on'); $('#tabUp').classList.remove('on'); formAff('In'); };
$('#tabUp').onclick = () => { $('#tabUp').classList.add('on'); $('#tabIn').classList.remove('on'); formAff('Up'); };
$('#bOubli').onclick = () => { formAff('Oubli'); $('#oMail').value = $('#iMail').value; };
$('#bRetour').onclick = () => $('#tabIn').onclick();

$('#fIn').addEventListener('submit', async e => {
  e.preventDefault(); $('#iErr').innerHTML = ''; $('#bIn').disabled = true;
  const r = await api('POST', '/login', { email: $('#iMail').value.trim(), password: $('#iPass').value });
  $('#bIn').disabled = false;
  if (r.error) { $('#iErr').innerHTML = '<div class="alert err">' + esc(r.error.message) + '</div>'; return; }
  demarrer();
});
$('#fUp').addEventListener('submit', async e => {
  e.preventDefault(); $('#uErr').innerHTML = ''; $('#bUp').disabled = true;
  const email = $('#uMail').value.trim();
  const r = await api('POST', '/eleve/inscription', { nom: $('#uNom').value.trim(), email, password: $('#uPass').value });
  $('#bUp').disabled = false;
  if (r.error) { $('#uErr').innerHTML = '<div class="alert err">' + esc(r.error.message) + '</div>'; return; }
  $('#fUp').innerHTML = '<div class="alert ok"><b>Presque fini !</b><br>Un e-mail vient d\'être envoyé à ' + esc(email) + '. Clique sur le lien qu\'il contient pour activer ton compte (pense aux spams).</div>';
});
$('#fOubli').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await api('POST', '/eleve/mdp-oublie', { email: $('#oMail').value.trim() });
  $('#oMsg').innerHTML = r.error ? '<div class="alert err">' + esc(r.error.message) + '</div>'
    : '<div class="alert ok">Si un compte existe avec cette adresse, un e-mail vient de partir.</div>';
});
$('#fLien').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await api('POST', '/eleve/lien', { email: $('#lMail').value.trim() });
  $('#lMsg').innerHTML = r.error ? '<div class="alert err">' + esc(r.error.message) + '</div>'
    : '<div class="alert ok">Si cette adresse a déjà réservé un cours, un e-mail avec ton lien vient de partir (pense aux spams).</div>';
});
$('#fReset').addEventListener('submit', async e => {
  e.preventDefault(); $('#rErr').innerHTML = '';
  const r = await api('POST', '/eleve/mdp-reset', { token: params.get('reset'), password: $('#rPass').value });
  if (r.error) { $('#rErr').innerHTML = '<div class="alert err">' + esc(r.error.message) + '</div>'; return; }
  history.replaceState(null, '', 'compte.html'); demarrer();
});

/* ---------- Démarrage ---------- */
async function demarrer() {
  banner('');
  montrer('Load');
  if (params.get('verif')) {
    const r = await api('POST', '/eleve/verifier', { token: params.get('verif') });
    history.replaceState(null, '', 'compte.html'); params.delete('verif');
    if (r.error) { banner(esc(r.error.message)); montrer('Auth'); barre(null); return; }
    banner('Adresse confirmée, ton compte est actif.', 'ok');
  } else if (params.get('reset')) { montrer('Reset'); barre(null); return; }

  if (T) {
    barre(null);
    const r = await chargerDash();
    if (r.error) { banner(esc(r.error.message) + ' Demande un nouveau lien ci-dessous.'); montrer('Auth'); return; }
    afficherDash(); return;
  }
  // Cas courant (élève connecté) : un seul appel. On ne demande /me qu'en cas de refus.
  const r0 = await chargerDash();
  if (!r0.error) {
    const nom = DATA.nom || null;
    barre({ nom: nom, email: DATA.email }); afficherDash(); return;
  }
  const me = await api('GET', '/me');
  const u = me.data && me.data.user;
  if (u && u.role === 'eleve') { barre(u); banner(esc(r0.error.message)); montrer('Auth'); return; }
  if (u) { barre(u); montrer('Prof'); return; }
  barre(null); montrer('Auth');
}
demarrer();
