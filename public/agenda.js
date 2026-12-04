/* Agenda mois / semaine (espace enseignant). S'appuie sur common.js et compte.css */
const Agenda = (() => {
  const PALETTE = ['#14213d', '#1b6ca8', '#1f7a4d', '#8a4fb0', '#c2571a', '#0f8b8d', '#a23b72'];
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const MOISC = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  const JC = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
  const fmtP = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
  const P = d => { const o = {}; fmtP.formatToParts(d).forEach(x => o[x.type] = x.value); return { y: +o.year, m: +o.month - 1, d: +o.day, h: +o.hour, mi: +o.minute }; };
  const key = (y, m, d) => y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const utc = (y, m, d) => new Date(Date.UTC(y, m, d));
  const addD = (c, n) => { const x = utc(c.y, c.m, c.d + n); return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate() }; };
  const mondayOf = c => addD(c, -((utc(c.y, c.m, c.d).getUTCDay() + 6) % 7));
  const hh = (h, mi) => String(h).padStart(2, '0') + 'h' + String(mi).padStart(2, '0');
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const colorOf = nom => { let h = 0; for (const c of String(nom)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };

  let root, events = [], onOpen = () => {}, vue = 'mois', cur, sel;

  function prep(list) {
    return list.map(r => {
      const start = new Date(r.debut), end = new Date(r.fin), p = P(start);
      return { id: r.id, start, end, p, k: key(p.y, p.m, p.d), color: colorOf(r.matiere), titre: r.matiere, qui: r.eleve, mode: r.mode,
        dur: Math.round((end - start) / 60000), passe: end.getTime() <= Date.now() };
    }).sort((a, b) => a.start - b.start);
  }

  function carte(e) {
    return '<div class="ev" style="--c:' + e.color + '" data-ev="' + e.id + '"><div class="day"><b>' + e.p.d + '</b><span>' + MOISC[e.p.m] + '</span></div>' +
      '<div class="txt"><b>' + esc(e.titre) + ' · ' + hh(e.p.h, e.p.mi) + '</b><div class="meta">' + esc(e.qui) + ' · ' + MODE_LABEL[e.mode] + '</div></div></div>';
  }
  const chips = (k, max) => {
    const l = events.filter(e => e.k === k);
    return l.slice(0, max).map(e => '<span class="chip' + (e.passe ? ' past' : '') + '" style="--c:' + e.color + '" data-ev="' + e.id + '">' + hh(e.p.h, e.p.mi) + ' ' + esc(e.qui) + '</span>').join('') +
      (l.length > max ? '<div class="more">+' + (l.length - max) + '</div>' : '');
  };

  function mois() {
    $('.ag-titre', root).textContent = MOIS[cur.m] + ' ' + cur.y;
    const first = utc(cur.y, cur.m, 1), off = (first.getUTCDay() + 6) % 7, t = P(new Date()), kt = key(t.y, t.m, t.d);
    let cells = '';
    for (let i = 0; i < 42; i++) {
      const x = utc(cur.y, cur.m, 1 - off + i), k = key(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate());
      cells += '<div class="cell' + (x.getUTCMonth() !== cur.m ? ' out' : '') + (k === kt ? ' today' : '') + (k === sel ? ' sel' : '') + '" data-jour="' + k + '"><div class="n">' + x.getUTCDate() + '</div>' + chips(k, 2) + '</div>';
    }
    const [sy, sm, sd] = sel.split('-').map(Number), jour = events.filter(e => e.k === sel);
    $('.ag-corps', root).innerHTML = '<div class="month"><div class="hd">' + JC.map(j => '<div>' + j + '</div>').join('') + '</div><div class="grid">' + cells + '</div></div>' +
      '<div class="dayList"><div class="grp">' + esc(cap(fmtJour.format(utc(sy, sm - 1, sd)))) + '</div>' + (jour.length ? jour.map(carte).join('') : '<p class="vide">Aucun cours ce jour-là.</p>') + '</div>';
  }

  function semaine() {
    const lun = mondayOf(cur), jours = Array.from({ length: 7 }, (_, i) => addD(lun, i)), dim = jours[6], t = P(new Date()), kt = key(t.y, t.m, t.d);
    $('.ag-titre', root).textContent = lun.d + (lun.m === dim.m ? '' : ' ' + MOISC[lun.m]) + ' – ' + dim.d + ' ' + MOISC[dim.m] + ' ' + dim.y;
    const ks = jours.map(j => key(j.y, j.m, j.d)), evs = events.filter(e => ks.includes(e.k));
    let h0 = 8, h1 = 20;
    evs.forEach(e => { h0 = Math.min(h0, e.p.h); h1 = Math.max(h1, Math.ceil((e.p.h * 60 + e.p.mi + e.dur) / 60)); });
    h1 = Math.min(h1, 24);
    const H = 48, hrs = Array.from({ length: h1 - h0 }, (_, i) => '<div>' + String(h0 + i).padStart(2, '0') + 'h</div>').join('');
    let html = '<div class="week"><div class="hd"></div>' + jours.map((j, i) => '<div class="hd' + (ks[i] === kt ? ' today' : '') + '">' + JC[i] + '<b>' + j.d + '</b></div>').join('') + '<div class="hrs">' + hrs + '</div>';
    ks.forEach(k => {
      const col = evs.filter(e => e.k === k).map(e => {
        const top = ((e.p.h * 60 + e.p.mi) - h0 * 60) / 60 * H, ht = Math.max(30, e.dur / 60 * H - 2);
        return '<div class="blk' + (e.passe ? ' past' : '') + '" style="--c:' + e.color + ';top:' + top + 'px;height:' + ht + 'px" data-ev="' + e.id + '"><b>' + hh(e.p.h, e.p.mi) + '</b>' + esc(e.qui) + '</div>';
      }).join('');
      const now = (k === kt && t.h >= h0 && t.h < h1) ? '<div class="now" style="top:' + (((t.h * 60 + t.mi) - h0 * 60) / 60 * H) + 'px"></div>' : '';
      html += '<div class="col' + (k === kt ? ' today' : '') + '" style="height:' + ((h1 - h0) * H) + 'px">' + col + now + '</div>';
    });
    $('.ag-corps', root).innerHTML = '<div class="weekWrap">' + html + '</div>' + (evs.length ? '' : '<p class="vide" style="margin-top:12px">Aucun cours cette semaine.</p>');
  }

  function rendre() {
    $$('.views button', root).forEach(b => b.classList.toggle('on', b.dataset.v === vue));
    vue === 'mois' ? mois() : semaine();
  }
  function bouger(n) {
    if (vue === 'mois') { const x = utc(cur.y, cur.m + n, 1); cur = { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: 1 }; } else cur = addD(cur, 7 * n);
    rendre();
  }

  return {
    // el : conteneur ; ouvrir(id) : appelé au clic sur un cours
    monter(el, ouvrir) {
      root = el; onOpen = ouvrir;
      const t = P(new Date()); cur = { y: t.y, m: t.m, d: t.d }; sel = key(t.y, t.m, t.d);
      root.innerHTML = '<div class="bar"><div class="views"><button type="button" data-v="mois" class="on">Mois</button><button type="button" data-v="semaine">Semaine</button></div>' +
        '<button type="button" class="btn ghost petit ag-auj">Aujourd\'hui</button></div>' +
        '<div class="bar"><div class="nav"><button type="button" class="ag-prev" aria-label="Précédent">‹</button><h2 class="ag-titre"></h2><button type="button" class="ag-next" aria-label="Suivant">›</button></div></div>' +
        '<div class="ag-corps"></div>';
      $('.ag-prev', root).onclick = () => bouger(-1);
      $('.ag-next', root).onclick = () => bouger(1);
      $('.ag-auj', root).onclick = () => { const n = P(new Date()); cur = { y: n.y, m: n.m, d: n.d }; sel = key(n.y, n.m, n.d); rendre(); };
      root.addEventListener('click', e => {
        const o = e.target.closest('[data-ev]'), j = e.target.closest('[data-jour]'), v = e.target.closest('.views button');
        if (v) { vue = v.dataset.v; return rendre(); }
        if (o) { e.stopPropagation(); return onOpen(o.dataset.ev); }
        if (j) { sel = j.dataset.jour; rendre(); }
      });
    },
    // list : [{ id, debut, fin, matiere, eleve, mode }]
    donnees(list) { events = prep(list); if (root) rendre(); }
  };
})();
