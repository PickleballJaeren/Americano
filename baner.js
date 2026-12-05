// ════════════════════════════════════════════════════════
// baner.js — visning av baner og poengregistrering
// ════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════
// INNHOLDSFORTEGNELSE
// ────────────────────────────────────────────────────────
//  1. Initialisering og cache          (~linje  17)
//  2. Runde-UI og baneoversikt         (~linje  27)
//  3. Banekort-rendering               (~linje 107)
//  4. Poengregistrering (Americano)    (~linje 349)
//  5. Best av 3 — modal og logikk     (~linje 578)
//  6. Poeng-picker (delt)              (~linje 967)
//  7. Bane-navigasjon og poeng-nav    (~linje 1080)
//  8. Rediger banefordeling (admin)   (~linje 1149)
// ════════════════════════════════════════════════════════

import {
  db, SAM, STARTRATING, PARTER_6_DOBBEL, PARTER_6_SINGEL,
  collection, doc, addDoc, getDoc, updateDoc,
  query, where, getDocs, writeBatch, serverTimestamp, runTransaction,
} from './firebase.js';
import { app, erMix, erKval } from './state.js';
import { getParter, erSingelBane, hentParter } from './rotasjon.js';
import { UBEGRENSET_RUNDER } from './konstanter.js';
import { visMelding, visFBFeil, escHtml } from './ui.js';
import { getAlleOktKamper } from './lyttere.js';

/**
 * Alle kamper i aktiv økt — fra den levende kamp-lytteren (mix/kval) når den
 * har ferske data, ellers én getDocs. Sparer en full lesing av øktens kamper.
 */
async function _hentAlleOktKamper() {
  const fraLytter = getAlleOktKamper();
  if (fraLytter) return fraLytter;
  const snap = await getDocs(
    query(collection(db, SAM.KAMPER), where('treningId', '==', app.treningId))
  );
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

const erMixEllerKval = () => erMix() || erKval();

// ── Avhengigheter injisert fra app.js via banerInit() ────────────────────────
let _naviger            = () => {};
let _oppdaterAvbrytKnapp = () => {};
let _getAktivKlubbId    = () => null;
let _startKampLytter    = () => {};

export function banerInit(deps) {
  _naviger             = deps.naviger;
  _oppdaterAvbrytKnapp = deps.oppdaterAvbrytKnapp;
  _getAktivKlubbId     = deps.getAktivKlubbId ?? (() => null);
  _startKampLytter     = deps.startKampLytter  ?? (() => {});
}

// kampStatusCache — bruk alltid getKampStatusCache()/setKampStatusCache()
let kampStatusCache = {};
export function setKampStatusCache(v) { kampStatusCache = v; }
export function getKampStatusCache()  { return kampStatusCache; }

// ════════════════════════════════════════════════════════
// HJELPEFUNKSJON — brukes av visBaner, navigerBane og oppdaterPoengNav
// ════════════════════════════════════════════════════════

/**
 * Returnerer true når alle baner i gjeldende runde har registrerte poeng.
 * Håndterer alle banetyper: Mix (K1 per bane), singel, 6-spiller dobbel og standard 4/5-spiller.
 */
export function erAlleBanerFerdig() {
  const baner = app.baneOversikt ?? [];
  if (baner.length === 0) return false;
  return baner.every(bane => {
    const n = bane?.spillere?.length ?? 0;
    if (n < 2) return false;
    if (erMixEllerKval()) return kampStatusCache[`bane${bane.baneNr}_1`]?.ferdig === true;
    if (erSingelBane(bane)) {
      const k = kampStatusCache[`bane${bane.baneNr}_1`];
      return k?.ferdig === true || k?.avbrutt === true;
    }
    const parter = hentParter(bane, false, app.er6SpillerFormat);
    return parter.every(par => {
      const k = kampStatusCache[`bane${bane.baneNr}_${par.nr}`];
      // Kamper avsluttet av admin via «Avslutt runde nå» regnes som ferdige
      if (k?.avbrutt === true) return true;
      return app.scoringsFormat === 'best_of_3' ? k?.bekreftet === true : k?.ferdig === true;
    });
  });
}

export function oppdaterRundeUI() {
  // UBEGRENSET_RUNDER er intern «ingen fast grense»-verdi — skal ikke vises til bruker
  const visMaks = app.maksRunder < UBEGRENSET_RUNDER;
  const rundeLabel = erMixEllerKval() ? 'Kamp' : 'Runde';

  const rundeHdr = document.getElementById('runde-hdr');
  const maksHdr  = document.getElementById('maks-runder-hdr');
  if (rundeHdr) rundeHdr.textContent = app.runde;
  if (maksHdr)  maksHdr.textContent  = visMaks ? app.maksRunder : '';

  // Mix: annen sub-header i bane-headeren
  const banerSub = document.getElementById('baner-hdr-sub');
  if (banerSub) banerSub.textContent = erMixEllerKval() ? 'Mix & Match' : 'Baneoversikt';

  // Mix-merke — kun synlig i Mix & Match-modus
  const mixMerkeEl = document.getElementById('mix-modus-merke');
  if (mixMerkeEl) mixMerkeEl.style.display = erMixEllerKval() ? 'inline-flex' : 'none';

  // «Uten rating»-merke — konkurranse-økt der rating er slått av ved start
  const utenRating = !erMixEllerKval() && app.ratingAktiv === false;
  ['uten-rating-merke', 'tilskuer-uten-rating-merke'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = utenRating ? 'inline-flex' : 'none';
  });

  // Header-tittel og indikator-tekst
  const appName = document.querySelector('#skjerm-baner .app-name');
  if (appName) {
    appName.innerHTML = visMaks
      ? `${rundeLabel} <span id="runde-hdr">${app.runde}</span>/<span id="maks-runder-hdr">${app.maksRunder}</span>`
      : `${rundeLabel} <span id="runde-hdr">${app.runde}</span>`;
  }

  const indEl = document.getElementById('runde-indikator-tekst');
  if (indEl) {
    indEl.textContent = erMixEllerKval()
      ? `Kamp ${app.runde} — trykk på en bane for å registrere poeng 🎲`
      : `Runde ${app.runde} pågår — trykk på en bane for å registrere poeng`;
  }

  // Sett tekst på neste-kamp/neste-runde-knappen
  const nesteKnapp = document.getElementById('neste-runde-knapp');
  if (nesteKnapp) nesteKnapp.textContent = erMixEllerKval() ? 'NESTE KAMP →' : 'NESTE RUNDE →';

  // Fremgangsprikker — vis kun når maks er kjent
  const wrap = document.getElementById('fremgang-beholder');
  if (wrap) {
    let h = '';
    if (visMaks) {
      for (let i = 1; i <= app.maksRunder; i++) {
        const kl = i < app.runde ? 'ferdig' : i === app.runde ? 'aktiv' : '';
        h += `<div class="fremgang-prikk ${kl}"></div>`;
      }
      h += `<span class="fremgang-tekst">${rundeLabel} ${app.runde} av ${app.maksRunder}</span>`;
    } else {
      h += `<div class="fremgang-prikk aktiv"></div>`;
      h += `<span class="fremgang-tekst">${rundeLabel} ${app.runde}</span>`;
    }
    wrap.innerHTML = h;
  }
}
// ════════════════════════════════════════════════════════
// BANEOVERSIKT
// ════════════════════════════════════════════════════════

let _visBanerTimer = null;
export function visBanerDebounced() {
  clearTimeout(_visBanerTimer);
  _visBanerTimer = setTimeout(visBaner, 50);
}

export function oppdaterKampStatus(kamper) {
  kampStatusCache = {};
  (kamper ?? []).forEach(k => {
    if (k?.baneNr && k?.kampNr != null) {
      kampStatusCache[`${k.baneNr}_${k.kampNr}`] = k;
    }
  });
  const baneLaster = document.getElementById('bane-laster');
  if (baneLaster) baneLaster.style.display = 'none';
  visBanerDebounced();
}

export function visBaner() {
  // Ingen aktiv økt — vis tom tilstand og skjul alt
  if (!app.treningId) {
    const rh = document.getElementById('runde-hdr');
    const mh = document.getElementById('maks-runder-hdr');
    if (rh) rh.textContent = '—';
    if (mh) mh.textContent = '—';
    document.getElementById('runde-indikator-tekst').textContent = 'Ingen aktiv økt';
    document.getElementById('fremgang-beholder').innerHTML    = '';
    document.getElementById('venteliste-visning').innerHTML   = '';
    document.getElementById('bane-liste').innerHTML =
      '<div style="padding:30px 0;text-align:center;color:var(--muted2);font-size:17px">' +
      'Ingen økt pågår. Gå til <strong style="color:var(--white)">Hjem</strong>-fanen for å starte ny økt.</div>';
    document.getElementById('neste-runde-knapp').disabled = true;
    return;
  }

  // Filtrer bort spillere som allerede er plassert på en bane (f.eks. som
  // hviler på en 5-spillerbane via mixEkstraBane). Uten dette vises de
  // dobbelt — én gang i ventelisten og én gang som hviler på banekortet.
  const baneSpillerIds = new Set(
    (app.baneOversikt ?? []).flatMap(b => (b.spillere ?? []).map(s => s.id))
  );
  const vl     = (app.venteliste ?? []).filter(s => !baneSpillerIds.has(s.id));
  const vlWrap = document.getElementById('venteliste-visning');
  if (vl.length > 0) {
    vlWrap.innerHTML = `<div class="venteliste-boks">
      <div class="venteliste-tittel">Venteliste (${vl.length})</div>
      ${vl.map((s,i) => `<div class="vl-rad">
        <div class="vl-pos">#${i+1}</div>
        <div style="flex:1">${s.navn ?? 'Ukjent'}</div>
        <div style="font-family:'DM Mono',monospace;font-size:14px;color:var(--muted2)">⭐ ${s.rating ?? STARTRATING}</div>
      </div>`).join('')}
    </div>`;
  } else {
    vlWrap.innerHTML = '';
  }

  document.getElementById('bane-liste').innerHTML = (app.baneOversikt ?? []).map(bane => {
    const antallSpillere = bane?.spillere?.length ?? 0;
    const erSingel = erSingelBane(bane);
    if (antallSpillere < 2) return '';

    // ── Mix & Match ──────────────────────────────────────────────────────────
    if (erMixEllerKval()) {
      const k        = kampStatusCache[`bane${bane.baneNr}_1`];
      const ferdig   = k?.ferdig === true;
      const baneMaksPoeng = bane.maksPoeng ?? app.poengPerKamp ?? 15;
      const spillTilMerke = `<span style="font-size:12px;background:rgba(37,99,235,.12);color:var(--accent2);border-radius:4px;padding:2px 7px;font-weight:700">Til ${baneMaksPoeng}</span>`;

      // ── Mix singel-bane (6-spiller-format): 1 vs 1 ──
      if (erSingel) {
        const s = bane.spillere;
        const n1 = k ? (k.lag1_s1_navn ?? s[0]?.navn ?? '?') : (s[0]?.navn ?? '?');
        const n2 = k ? (k.lag2_s1_navn ?? s[1]?.navn ?? '?') : (s[1]?.navn ?? '?');
        const singelMerke = `<span style="font-size:12px;background:rgba(234,179,8,.15);color:var(--yellow);border-radius:4px;padding:2px 7px;font-weight:700;letter-spacing:.5px">🏃 SINGEL</span>`;
        return `<div class="kort" onclick="apnePoenginput(${bane.baneNr})" style="cursor:pointer">
          <div class="kort-hode">
            <div style="display:flex;align-items:baseline;gap:10px">
              <div class="bane-nummer-stor" style="color:var(--yellow)">${bane.baneNr}</div>
              <div>
                <div style="font-size:13px;text-transform:uppercase;letter-spacing:1.5px;color:var(--muted2);display:flex;align-items:center;gap:6px">Singel ${singelMerke} ${spillTilMerke}</div>
                <div style="font-size:15px;color:${ferdig ? 'var(--green2)' : 'var(--muted2)'};font-weight:600">${ferdig ? '✓ Ferdig' : 'Mangler poeng'}</div>
              </div>
            </div>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
          </div>
          <div class="kort-innhold">
            <div class="kamp-rad">
              <div style="flex:1">
                <div class="kamp-lag" style="color:var(--white)">${escHtml(n1)}</div>
                <div class="kamp-mot">mot</div>
                <div class="kamp-lag" style="color:var(--white)">${escHtml(n2)}</div>
              </div>
              <div class="kamp-poeng-merke ${ferdig ? 'poeng-ferdig' : 'poeng-mangler'}">
                ${ferdig ? `${k.lag1Poeng}–${k.lag2Poeng}` : '—'}
              </div>
            </div>
          </div>
        </div>`;
      }

      // ── Mix dobbel-bane: 2 vs 2 (evt. 5 spillere der én hviler) ──
      const s = bane.spillere;
      const lag1 = k
        ? `${k.lag1_s1_navn ?? '?'} + ${k.lag1_s2_navn ?? '?'}`
        : `${s[0]?.navn ?? '?'} + ${s[1]?.navn ?? '?'}`;
      const lag2 = k
        ? `${k.lag2_s1_navn ?? '?'} + ${k.lag2_s2_navn ?? '?'}`
        : `${s[2]?.navn ?? '?'} + ${s[3]?.navn ?? '?'}`;
      // 5. spiller hviler denne kampen
      const hvilerNavn = k?.hviler_navn ?? (s.length === 5 ? s[4]?.navn : null);
      const hvilerHTML = hvilerNavn
        ? `<div style="font-size:13px;color:var(--orange);margin-top:6px;padding:4px 0">💤 ${escHtml(hvilerNavn)} hviler denne runden</div>`
        : '';
      // Mix: alltid bruk app.poengPerKamp — aldri arv fra bane.maksPoeng satt i konkurranse
      const mixMaks = app.poengPerKamp ?? 15;
      const mixSpillTilMerke = `<span style="font-size:12px;background:rgba(37,99,235,.12);color:var(--accent2);border-radius:4px;padding:2px 7px;font-weight:700">Til ${mixMaks}</span>`;
      return `<div class="kort" onclick="apnePoenginput(${bane.baneNr})" style="cursor:pointer">
        <div class="kort-hode">
          <div style="display:flex;align-items:baseline;gap:10px">
            <div class="bane-nummer-stor" style="color:var(--green2)">${bane.baneNr}</div>
            <div>
              <div style="font-size:13px;text-transform:uppercase;letter-spacing:1.5px;color:var(--muted2)">Bane ${mixSpillTilMerke}</div>
              <div style="font-size:15px;color:${ferdig ? 'var(--green2)' : 'var(--muted2)'};font-weight:600">${ferdig ? '✓ Ferdig' : 'Mangler poeng'}</div>
            </div>
          </div>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
        </div>
        <div class="kort-innhold">
          <div class="kamp-rad">
            <div style="flex:1">
              <div class="kamp-lag">${lag1}</div>
              <div class="kamp-mot">mot</div>
              <div class="kamp-lag">${lag2}</div>
            </div>
            <div class="kamp-poeng-merke ${ferdig ? 'poeng-ferdig' : 'poeng-mangler'}">
              ${ferdig ? `${k.lag1Poeng}–${k.lag2Poeng}` : '—'}
            </div>
          </div>
          ${hvilerHTML}
        </div>
      </div>`;
    }

    // ── Singel-bane i konkurranse-modus (6-spiller-format) ──
    if (erSingel) {
      const k      = kampStatusCache[`bane${bane.baneNr}_1`];
      const ferdig = k?.ferdig === true;
      const avbruttSingel = k?.avbrutt === true;
      const s      = bane.spillere;
      const rad = `<div class="kamp-rad">
        <div class="kamp-nummer">K1</div>
        <div style="flex:1">
          <div class="kamp-lag" style="color:var(--white)">${s[0]?.navn ?? '?'}</div>
          <div class="kamp-mot">mot</div>
          <div class="kamp-lag" style="color:var(--white)">${s[1]?.navn ?? '?'}</div>
        </div>
        <div class="kamp-poeng-merke ${ferdig && (app.scoringsFormat !== 'best_of_3' || k?.bekreftet) ? 'poeng-ferdig' : (k?.games?.length ? 'poeng-pagar' : 'poeng-mangler')}" style="display:flex;flex-direction:column;align-items:center;gap:4px">
          ${app.scoringsFormat === 'best_of_3'
            ? (k?.bekreftet ? `${k.lag1Poeng}–${k.lag2Poeng} 🏆` : k?.games?.length ? `<span style="font-size:11px;color:var(--yellow)">${k.lag1Poeng}–${k.lag2Poeng} games</span>` : '—')
            : ferdig ? `${k.lag1Poeng}–${k.lag2Poeng}` : '—'}
        </div>
      </div>`;
      const baneMaksPoeng = bane.maksPoeng ?? app.poengPerKamp ?? 15;
      const spillTilMerke = `<span style="font-size:12px;background:rgba(37,99,235,.12);color:var(--accent2);border-radius:4px;padding:2px 7px;font-weight:700;letter-spacing:.3px">Til ${baneMaksPoeng}</span>`;
      const singelMerke = `<span style="font-size:12px;background:rgba(234,179,8,.15);color:var(--yellow);border-radius:4px;padding:2px 7px;font-weight:700;letter-spacing:.5px">🏃 SINGEL</span>`;
      return `<div class="kort" onclick="apnePoenginput(${bane.baneNr})" style="cursor:pointer">
        <div class="kort-hode">
          <div style="display:flex;align-items:baseline;gap:10px">
            <div class="bane-nummer-stor" style="color:var(--yellow)">${bane.baneNr}</div>
            <div>
              <div style="font-size:13px;text-transform:uppercase;letter-spacing:1.5px;color:var(--muted2);display:flex;align-items:center;gap:6px">Singel ${singelMerke} ${spillTilMerke}</div>
              <div style="font-size:15px;color:${avbruttSingel?'var(--orange)':ferdig?'var(--green2)':'var(--muted2)'};font-weight:600">${avbruttSingel?'⏱ Avsluttet av admin':ferdig?'✓ Ferdig':'Mangler poeng'}</div>
            </div>
          </div>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
        </div>
        <div class="kort-innhold">${rad}</div>
      </div>`;
    }

    // ── Dobbel-bane (normal eller 6-spiller-format) ──
    if (antallSpillere < 4) return '';
    const parter = hentParter(bane, false, app.er6SpillerFormat);
    const rader = parter.map(par => {
      const k      = kampStatusCache[`bane${bane.baneNr}_${par.nr}`];
      const ferdig = k?.ferdig === true;
      const s      = bane.spillere;
      const hvilerNavn = par.hviler != null ? (s[par.hviler]?.navn ?? null) : null;
      // Best av 3: bygg game-oversikt for banekortet
      const erB3 = app.scoringsFormat === 'best_of_3';
      const b3Games = erB3 ? (k?.games ?? []) : [];
      const b3Bekreftet = erB3 && k?.bekreftet === true;
      // Kamp avsluttet av admin via «Avslutt runde nå» (telt med stilling, eller droppet)
      const kampAvbrutt = k?.avbrutt === true;
      const b3Stilling = erB3 ? (() => {
        let l1 = 0, l2 = 0;
        b3Games.filter(Boolean).forEach(g => { if (g.l1 > g.l2) l1++; else if (g.l2 > g.l1) l2++; });
        return { lag1: l1, lag2: l2, ferdig: l1 === 2 || l2 === 2 };
      })() : null;

      // Poengmerke — standard Americano eller best-av-3
      const poengMerkeHTML = erB3
        ? (() => {
            const stilKlasse = b3Bekreftet ? 'poeng-ferdig' : b3Games.length ? 'poeng-pagar' : 'poeng-mangler';
            const stillingTekst = b3Stilling ? `${b3Stilling.lag1}–${b3Stilling.lag2}` : '0–0';
            const gameListe = b3Games.filter(Boolean).map((g, i) =>
              `<span style="font-size:10px;color:var(--muted2);white-space:nowrap">G${i+1}: ${g.l1}-${g.l2}</span>`
            ).join('<span style="color:var(--border2);margin:0 2px">·</span>');
            if (kampAvbrutt) {
              return `<div class="${ferdig ? 'poeng-ferdig' : 'poeng-mangler'}" style="display:flex;flex-direction:column;align-items:center;gap:2px;min-width:54px;padding:4px 6px;border-radius:8px;font-size:15px;font-weight:700">
                ${ferdig ? `${k.lag1Poeng}–${k.lag2Poeng}` : '—'}
                <span style="font-size:10px;color:var(--orange);white-space:nowrap">⏱ ${ferdig ? 'avbrutt' : 'droppet'}</span>
              </div>`;
            }
            const lagreKnapp = !b3Bekreftet && b3Stilling?.ferdig
              ? `<button class="knapp knapp-gronn" style="font-size:10px;padding:2px 7px;font-family:'Bebas Neue',cursive;margin-top:2px" onclick="event.stopPropagation();_apneBestAv3FraKort(${bane.baneNr},${par.nr})">LAGRE</button>`
              : '';
            return `<div class="${stilKlasse}" style="display:flex;flex-direction:column;align-items:center;gap:2px;min-width:54px;padding:4px 6px;border-radius:8px;font-size:15px;font-weight:700">
              ${b3Bekreftet ? `${stillingTekst} 🏆` : b3Games.length ? stillingTekst : '—'}
              ${gameListe ? `<div style="display:flex;flex-direction:column;align-items:center;gap:1px">${gameListe}</div>` : ''}
              ${lagreKnapp}
            </div>`;
          })()
        : kampAvbrutt
          ? `<div class="kamp-poeng-merke ${ferdig ? 'poeng-ferdig' : 'poeng-mangler'}" style="display:flex;flex-direction:column;align-items:center">${ferdig ? `${k.lag1Poeng}–${k.lag2Poeng}` : '—'}<span style="font-size:10px;color:var(--orange);white-space:nowrap">⏱ ${ferdig ? 'avbrutt' : 'droppet'}</span></div>`
          : `<div class="kamp-poeng-merke ${ferdig ? 'poeng-ferdig' : 'poeng-mangler'}">${ferdig ? `${k.lag1Poeng}–${k.lag2Poeng}` : '—'}</div>`;

      // Highlight laget som leder i best-av-3
      const lag1Farge = erB3 && b3Stilling
        ? b3Stilling.lag1 > b3Stilling.lag2
          ? 'var(--green2)'
          : b3Stilling.lag2 > b3Stilling.lag1
            ? 'var(--muted)'
            : 'var(--white)'
        : 'var(--white)';
      const lag2Farge = erB3 && b3Stilling
        ? b3Stilling.lag2 > b3Stilling.lag1
          ? 'var(--green2)'
          : b3Stilling.lag1 > b3Stilling.lag2
            ? 'var(--muted)'
            : 'var(--white)'
        : 'var(--white)';

      return `<div class="kamp-rad" style="cursor:pointer;align-items:flex-start" onclick="apneEnkeltKamp(${bane.baneNr}, ${par.nr})">
        <div class="kamp-nummer" style="padding-top:2px">K${par.nr}</div>
        <div style="flex:1">
          <div class="kamp-lag" style="color:${lag1Farge};font-weight:${erB3 && b3Stilling?.lag1 > b3Stilling?.lag2 ? '700' : '400'}">${s[par.lag1[0]]?.navn ?? '?'} + ${s[par.lag1[1]]?.navn ?? '?'}</div>
          <div class="kamp-mot">mot</div>
          <div class="kamp-lag" style="color:${lag2Farge};font-weight:${erB3 && b3Stilling?.lag2 > b3Stilling?.lag1 ? '700' : '400'}">${s[par.lag2[0]]?.navn ?? '?'} + ${s[par.lag2[1]]?.navn ?? '?'}</div>
          ${hvilerNavn ? `<div style="font-size:13px;color:var(--orange);margin-top:4px">💤 ${hvilerNavn} hviler</div>` : ''}
        </div>
        ${poengMerkeHTML}
      </div>`;
    }).join('');
    const alleFerdig = parter.every(par => {
      const kp = kampStatusCache[`bane${bane.baneNr}_${par.nr}`];
      return kp?.ferdig === true || kp?.avbrutt === true;
    });
    const harAvbrutt = parter.some(par => kampStatusCache[`bane${bane.baneNr}_${par.nr}`]?.avbrutt === true);
    const bane5merke = antallSpillere === 5
      ? `<span style="font-size:12px;background:rgba(234,88,12,.15);color:var(--orange);border-radius:4px;padding:2px 7px;font-weight:700;letter-spacing:.5px">5 SPL</span>`
      : '';
    const dobbelMerke = app.er6SpillerFormat
      ? `<span style="font-size:12px;background:rgba(37,99,235,.15);color:var(--accent2);border-radius:4px;padding:2px 7px;font-weight:700;letter-spacing:.5px">🎾 DOBBEL</span>`
      : '';
    const baneMaksPoeng = bane.maksPoeng ?? (app.poengPerKamp ?? 17);
    const spillTilMerke = app.scoringsFormat === 'best_of_3'
      ? `<span style="font-size:12px;background:rgba(37,99,235,.12);color:var(--accent2);border-radius:4px;padding:2px 7px;font-weight:700;letter-spacing:.3px">Best av 3</span>`
      : `<span style="font-size:12px;background:rgba(37,99,235,.12);color:var(--accent2);border-radius:4px;padding:2px 7px;font-weight:700;letter-spacing:.3px">Til ${baneMaksPoeng}</span>`;
    return `<div class="kort">
      <div class="kort-hode">
        <div style="display:flex;align-items:baseline;gap:10px">
          <div class="bane-nummer-stor">${bane.baneNr}</div>
          <div>
            <div style="font-size:13px;text-transform:uppercase;letter-spacing:1.5px;color:var(--muted2);display:flex;align-items:center;gap:6px">Bane ${bane5merke} ${dobbelMerke} ${spillTilMerke}</div>
            <div style="font-size:15px;color:${alleFerdig&&harAvbrutt?'var(--orange)':alleFerdig?'var(--green2)':'var(--muted2)'};font-weight:600">${alleFerdig&&harAvbrutt?'⏱ Avsluttet av admin':alleFerdig?'✓ Ferdig':'Mangler poeng'}</div>
          </div>
        </div>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
      </div>
      <div class="kort-innhold">${rader}</div>
    </div>`;
  }).join('');

  const alleBanerFerdig = erAlleBanerFerdig();
  document.getElementById('neste-runde-knapp').disabled = !alleBanerFerdig;
  _oppdaterAvbrytKnapp();

  // Vis redigeringsknappen (allerede i HTML, bare skjult som standard)
  // oppdaterMixRedigerKnapp() koordinerer hvilken rediger-knapp som vises
  oppdaterMixRedigerKnapp();

  // Oppdater tilskuerskjermen med nytt bane-innhold
  if (typeof window.oppdaterTilskuerInnhold === 'function') {
    window.oppdaterTilskuerInnhold();
  }
}

// ════════════════════════════════════════════════════════
// POENGREGISTRERING + VALIDERING
// ════════════════════════════════════════════════════════
/**
 * Merker poengskjermen med runden og økten den ble åpnet for. poeng.js
 * sjekker dette før autolagring, slik at poeng tastet inn etter at admin
 * har gått videre til neste runde ikke havner på samme bane/kamp i den
 * NYE runden.
 */
function _merkPoengSkjermRunde() {
  const el = document.getElementById('poeng-kamper');
  if (!el) return;
  el.dataset.runde     = String(app.runde);
  el.dataset.treningid = app.treningId ?? '';
}

export function apnePoenginput(baneNr) {
  const bane = (app.baneOversikt ?? []).find(b => b.baneNr === baneNr);
  const erSingelBanePi = erSingelBane(bane);
  if (!bane || !bane.spillere || (!erSingelBanePi && bane.spillere.length < 4)) {
    visMelding('Banedataen er ikke tilgjengelig.', 'feil');
    return;
  }
  app.aktivBane = baneNr;

  if (app.scoringsFormat === 'best_of_3' && !erMixEllerKval()) {
    _apneBestAv3Modal(bane, null);
    return;
  }

  document.getElementById('poeng-bane-nummer').textContent = baneNr;
  document.getElementById('poeng-bane-stor').textContent   = baneNr;
  const maksPoeng = erMixEllerKval()
    ? (app.poengPerKamp ?? 15)
    : (bane.maksPoeng ?? (app.poengPerKamp ?? 17));
  document.getElementById('maks-hint').textContent = maksPoeng;
  document.getElementById('valider-feil').style.display    = 'none';
  const doneBtn = document.getElementById('done-knapp');
  if (doneBtn) doneBtn.style.display = 'none';

  const parter = hentParter(bane, erMixEllerKval(), app.er6SpillerFormat);

  const eksisterende = {};
  parter.forEach(par => {
    const k = kampStatusCache[`bane${baneNr}_${par.nr}`];
    if (k?.ferdig) eksisterende[par.nr] = { l1: k.lag1Poeng, l2: k.lag2Poeng };
  });

  // Mix: hent spillernavn fra kampdata (K1) i stedet for bane.spillere
  const mixKamp = erMixEllerKval() ? (kampStatusCache[`bane${baneNr}_1`] ?? null) : null;

  _merkPoengSkjermRunde();
  document.getElementById('poeng-kamper').innerHTML = parter.map((par, i) => {
    const e   = eksisterende[par.nr];
    const s   = bane.spillere;

    // ── Singel-kamp: 1 vs 1 ──
    if (erSingelBanePi) {
      const l1n = s[0]?.navn ?? '?';
      const l2n = s[1]?.navn ?? '?';
      const statusHTML = e != null
        ? `<div class="kamp-status lagret" id="kamp-status-${i}">✓ Lagret</div>`
        : `<div class="kamp-status" id="kamp-status-${i}"></div>`;
      return `<div class="kamp-kort" id="kk-${i}" data-maks="${bane.maksPoeng ?? app.poengPerKamp ?? 15}">
        <div class="kamp-hode">
          🏃 Singel <span class="kamp-merke" style="background:rgba(234,179,8,.15);color:var(--yellow)">1 vs 1</span>
          ${statusHTML}
        </div>
        <div style="text-align:center;font-size:14px;color:var(--yellow);padding:6px 0 2px;font-weight:600">Singel — spill til ${bane.maksPoeng ?? app.poengPerKamp ?? 15} poeng</div>
        <div class="lag-rad">
          <div class="lag-boks">
            <div class="lag-navn" style="color:var(--white);font-weight:600">${escHtml(l1n)}</div>
            <input type="hidden" id="s${i}_l1" value="${e != null ? e.l1 : ''}"/>
            <div class="poeng-velger-boks" id="pvb_${i}_l1" onclick="_apnePicker(${i},'l1')">${e != null ? e.l1 : '–'}</div>
            <div class="poeng-picker" id="pp_${i}_l1" style="display:none"></div>
          </div>
          <div class="vs-deler">–</div>
          <div class="lag-boks">
            <div class="lag-navn" style="color:var(--white);font-weight:600">${escHtml(l2n)}</div>
            <input type="hidden" id="s${i}_l2" value="${e != null ? e.l2 : ''}"/>
            <div class="poeng-velger-boks" id="pvb_${i}_l2" onclick="_apnePicker(${i},'l2')">${e != null ? e.l2 : '–'}</div>
            <div class="poeng-picker" id="pp_${i}_l2" style="display:none"></div>
          </div>
        </div>
      </div>`;
    }

    // ── Dobbel-kamp: 2 vs 2 ──
    // Mix: hent lagnavnene fra Firestore-kampdata (riktig rekkefølge)
    const l1n = mixKamp
      ? `${mixKamp.lag1_s1_navn ?? '?'} + ${mixKamp.lag1_s2_navn ?? '?'}`
      : `${s[par.lag1[0]]?.navn ?? '?'} + ${s[par.lag1[1]]?.navn ?? '?'}`;
    const l2n = mixKamp
      ? `${mixKamp.lag2_s1_navn ?? '?'} + ${mixKamp.lag2_s2_navn ?? '?'}`
      : `${s[par.lag2[0]]?.navn ?? '?'} + ${s[par.lag2[1]]?.navn ?? '?'}`;
    const hvilerHTML = par.hviler != null && s[par.hviler]
      ? `<div style="text-align:center;font-size:14px;color:var(--orange);padding:6px 0 2px">💤 ${escHtml(s[par.hviler].navn)} hviler — får snittpoeng</div>`
      : '';
    const statusHTML = e != null
      ? `<div class="kamp-status lagret" id="kamp-status-${i}">✓ Lagret</div>`
      : `<div class="kamp-status" id="kamp-status-${i}"></div>`;
    return `<div class="kamp-kort" id="kk-${i}" data-maks="${bane.maksPoeng ?? app.poengPerKamp ?? 15}">
      <div class="kamp-hode">
        Kamp ${par.nr} <span class="kamp-merke">Americano</span>
        ${statusHTML}
      </div>
      ${hvilerHTML}
      <div class="lag-rad">
        <div class="lag-boks">
          <div class="lag-navn">${escHtml(l1n)}</div>
          <input type="hidden" id="s${i}_l1" value="${e != null ? e.l1 : ''}"/>
          <div class="poeng-velger-boks" id="pvb_${i}_l1" onclick="_apnePicker(${i},'l1')">${e != null ? e.l1 : '–'}</div>
          <div class="poeng-picker" id="pp_${i}_l1" style="display:none"></div>
        </div>
        <div class="vs-deler">–</div>
        <div class="lag-boks">
          <div class="lag-navn">${escHtml(l2n)}</div>
          <input type="hidden" id="s${i}_l2" value="${e != null ? e.l2 : ''}"/>
          <div class="poeng-velger-boks" id="pvb_${i}_l2" onclick="_apnePicker(${i},'l2')">${e != null ? e.l2 : '–'}</div>
          <div class="poeng-picker" id="pp_${i}_l2" style="display:none"></div>
        </div>
      </div>
    </div>`;
  }).join('');
  _naviger('poeng');
  oppdaterPoengNav();

  setTimeout(() => {
    for (let i = 0; i < parter.length; i++) {
      const el = document.getElementById(`pvb_${i}_l1`);
      if (el && document.getElementById(`s${i}_l1`)?.value === '') { _apnePicker(i, 'l1'); break; }
    }
  }, 180);
}
window.apnePoenginput = apnePoenginput;
/**
 * Åpner poengregistrering for én spesifikk kamp på en bane.
 * kampNr er 1-basert (K1, K2, K3) og tilsvarer par.nr i Firestore.
 */
export function apneEnkeltKamp(baneNr, kampNr) {
  const bane = (app.baneOversikt ?? []).find(b => b.baneNr === baneNr);
  if (!bane || !bane.spillere) { visMelding('Banedataen er ikke tilgjengelig.', 'feil'); return; }

  app.aktivBane = baneNr;

  // Best av 3 — åpne dedikert modal med riktig par
  if (app.scoringsFormat === 'best_of_3' && !erMixEllerKval()) {
    const parter = getParter(bane.spillere.length);
    const par    = parter.find(p => p.nr === kampNr);
    if (par) { _apneBestAv3Modal(bane, par); return; }
  }
  document.getElementById('poeng-bane-nummer').textContent = baneNr;
  document.getElementById('poeng-bane-stor').textContent   = baneNr;
  const maksPoeng = erMixEllerKval()
    ? (app.poengPerKamp ?? 15)
    : (bane.maksPoeng ?? (app.poengPerKamp ?? 17));
  document.getElementById('maks-hint').textContent = maksPoeng;
  document.getElementById('valider-feil').style.display = 'none';
  const doneBtn = document.getElementById('done-knapp');
  if (doneBtn) doneBtn.style.display = 'none';

  const alleParter = hentParter(bane, erMixEllerKval(), app.er6SpillerFormat);

  // Finn riktig par basert på kampNr
  const par = alleParter.find(p => p.nr === kampNr);
  if (!par) { visMelding('Fant ikke kampen.', 'feil'); return; }

  // i=0 alltid siden vi viser kun én kamp — men kampNr bevares for Firestore-lagring
  const i = 0;
  const k = kampStatusCache[`bane${baneNr}_${par.nr}`];
  const e = k?.ferdig ? { l1: k.lag1Poeng, l2: k.lag2Poeng } : null;
  const s = bane.spillere;

  const statusHTML = e != null
    ? `<div class="kamp-status lagret" id="kamp-status-${i}">✓ Lagret</div>`
    : `<div class="kamp-status" id="kamp-status-${i}"></div>`;

  let kortHTML;
  if (erSingelBane(bane)) {
    kortHTML = `<div class="kamp-kort" id="kk-${i}" data-maks="${maksPoeng}" data-kampnr="${par.nr}">
      <div class="kamp-hode">🏃 Singel <span class="kamp-merke" style="background:rgba(234,179,8,.15);color:var(--yellow)">1 vs 1</span>${statusHTML}</div>
      <div style="text-align:center;font-size:14px;color:var(--yellow);padding:6px 0 2px;font-weight:600">Singel — spill til ${maksPoeng} poeng</div>
      <div class="lag-rad">
        <div class="lag-boks">
          <div class="lag-navn" style="color:var(--white);font-weight:600">${escHtml(s[0]?.navn ?? '?')}</div>
          <input type="hidden" id="s${i}_l1" value="${e != null ? e.l1 : ''}"/>
          <div class="poeng-velger-boks" id="pvb_${i}_l1" onclick="_apnePicker(${i},'l1')">${e != null ? e.l1 : '–'}</div>
          <div class="poeng-picker" id="pp_${i}_l1" style="display:none"></div>
        </div>
        <div class="vs-deler">–</div>
        <div class="lag-boks">
          <div class="lag-navn" style="color:var(--white);font-weight:600">${escHtml(s[1]?.navn ?? '?')}</div>
          <input type="hidden" id="s${i}_l2" value="${e != null ? e.l2 : ''}"/>
          <div class="poeng-velger-boks" id="pvb_${i}_l2" onclick="_apnePicker(${i},'l2')">${e != null ? e.l2 : '–'}</div>
          <div class="poeng-picker" id="pp_${i}_l2" style="display:none"></div>
        </div>
      </div>
    </div>`;
  } else {
    const l1n = `${s[par.lag1[0]]?.navn ?? '?'} + ${s[par.lag1[1]]?.navn ?? '?'}`;
    const l2n = `${s[par.lag2[0]]?.navn ?? '?'} + ${s[par.lag2[1]]?.navn ?? '?'}`;
    const hvilerHTML = par.hviler != null && s[par.hviler]
      ? `<div style="text-align:center;font-size:14px;color:var(--orange);padding:6px 0 2px">💤 ${escHtml(s[par.hviler].navn)} hviler — får snittpoeng</div>`
      : '';
    kortHTML = `<div class="kamp-kort" id="kk-${i}" data-maks="${maksPoeng}" data-kampnr="${par.nr}">
      <div class="kamp-hode">Kamp ${par.nr} <span class="kamp-merke">Americano</span>${statusHTML}</div>
      ${hvilerHTML}
      <div class="lag-rad">
        <div class="lag-boks">
          <div class="lag-navn">${escHtml(l1n)}</div>
          <input type="hidden" id="s${i}_l1" value="${e != null ? e.l1 : ''}"/>
          <div class="poeng-velger-boks" id="pvb_${i}_l1" onclick="_apnePicker(${i},'l1')">${e != null ? e.l1 : '–'}</div>
          <div class="poeng-picker" id="pp_${i}_l1" style="display:none"></div>
        </div>
        <div class="vs-deler">–</div>
        <div class="lag-boks">
          <div class="lag-navn">${escHtml(l2n)}</div>
          <input type="hidden" id="s${i}_l2" value="${e != null ? e.l2 : ''}"/>
          <div class="poeng-velger-boks" id="pvb_${i}_l2" onclick="_apnePicker(${i},'l2')">${e != null ? e.l2 : '–'}</div>
          <div class="poeng-picker" id="pp_${i}_l2" style="display:none"></div>
        </div>
      </div>
    </div>`;
  }

  _merkPoengSkjermRunde();
  document.getElementById('poeng-kamper').innerHTML = kortHTML;
  _naviger('poeng');
  oppdaterPoengNav();

  setTimeout(() => {
    const el = document.getElementById(`pvb_${i}_l1`);
    if (el && document.getElementById(`s${i}_l1`)?.value === '') _apnePicker(i, 'l1');
  }, 180);
}
window.apneEnkeltKamp = apneEnkeltKamp;


// ════════════════════════════════════════════════════════
// BEST AV 3 — modal for baner i konkurransemodus
// ════════════════════════════════════════════════════════

// Intern tilstand for pågående best-av-3-registrering
let _b3Bane      = null;   // bane-objekt
let _b3Par       = null;   // par-objekt (hvem spiller mot hvem)
let _b3Games     = [];     // [{l1, l2}, ...] — registrerte games
let _b3AktivGame = 0;      // 0-basert indeks
let _b3Bekreftet = false;
let _b3Runde     = null;   // runden modalen ble åpnet i — hindrer lagring inn i ny runde
let _b3Avbrutt   = false;  // kampen er avsluttet av admin («Avslutt runde nå») — låst
// Kjede av pågående autolagringer — LAGRE venter på denne, slik at en
// autolagring (ferdig:false) aldri kan lande etter den endelige lagringen.
let _b3Autolagring = Promise.resolve();  // true etter at sluttresultat er bekreftet — blokkerer redigering

function _apneBestAv3Modal(bane, parOverstyr) {
  const parter = getParter(bane.spillere.length);
  // Finn første uferdige par, eller bruk parOverstyr
  const par = parOverstyr ?? parter.find(p => {
    const k = kampStatusCache[`bane${bane.baneNr}_${p.nr}`];
    return !k?.ferdig;
  }) ?? parter[0];

  _b3Bane      = bane;
  _b3Par       = par;
  _b3Games     = [null, null, null];
  _b3AktivGame = 0;

  const s   = bane.spillere;
  const l1n = `${s[par.lag1[0]]?.navn ?? '?'} + ${s[par.lag1[1]]?.navn ?? '?'}`;
  const l2n = `${s[par.lag2[0]]?.navn ?? '?'} + ${s[par.lag2[1]]?.navn ?? '?'}`;

  // Last inn tidligere lagrede games fra cache
  const cached = kampStatusCache[`bane${bane.baneNr}_${par.nr}`];
  if (cached?.games?.length) {
    const innlastede = cached.games.filter(Boolean);
    for (let i = 0; i < innlastede.length; i++) _b3Games[i] = innlastede[i];
    // Sett aktivt game til neste uferdige (etter siste lagrede)
    const stilling = _b3Stilling();
    _b3AktivGame = stilling.ferdig ? innlastede.length - 1 : innlastede.length;
    _b3AktivGame = Math.min(_b3AktivGame, 2);
  }
  // Blokkert hvis allerede bekreftet, eller avsluttet av admin via «Avslutt runde nå»
  _b3Avbrutt   = cached?.avbrutt === true;
  _b3Bekreftet = cached?.bekreftet === true || _b3Avbrutt;
  _b3Runde     = app.runde;

  _hentEllerLagB3Modal(l1n, l2n);
  _b3OppdaterUI();
  document.getElementById('modal-b3-konkurranse').style.display = 'flex';
}
window._apneBestAv3Modal = _apneBestAv3Modal;

function _hentEllerLagB3Modal(l1n, l2n) {
  if (document.getElementById('modal-b3-konkurranse')) {
    document.getElementById('b3-lag1-navn').textContent = l1n;
    document.getElementById('b3-lag2-navn').textContent = l2n;
    document.getElementById('b3-feil').textContent = '';
    return;
  }

  const modal = document.createElement('div');
  modal.id = 'modal-b3-konkurranse';
  modal.className = 'modal-bakgrunn';
  modal.style.cssText = 'display:none';
  modal.innerHTML = `
    <div class="modal" style="border-radius:22px 22px 0 0">
      <div class="modal-tittel">Best av 3</div>
      <div id="b3-game-indikatorer" style="display:flex;justify-content:center;gap:10px;margin-bottom:8px"></div>
      <div id="b3-game-stilling" style="font-family:'Bebas Neue',cursive;font-size:22px;color:var(--white);text-align:center;letter-spacing:2px;margin-bottom:10px"></div>
      <div style="display:grid;grid-template-columns:1fr auto 1fr;gap:12px;align-items:start;margin-bottom:12px">
        <div>
          <div id="b3-lag1-navn" style="font-size:14px;color:var(--muted2);margin-bottom:8px;text-align:center;font-weight:500">${l1n}</div>
          <div class="poeng-velger-boks" id="b3-pvb-l1" onclick="b3ApnePicker('l1')">—</div>
          <div class="poeng-picker" id="b3-pp-l1" style="display:none"></div>
        </div>
        <div class="vs-deler" style="font-size:24px;padding-top:36px">—</div>
        <div>
          <div id="b3-lag2-navn" style="font-size:14px;color:var(--muted2);margin-bottom:8px;text-align:center;font-weight:500">${l2n}</div>
          <div class="poeng-velger-boks" id="b3-pvb-l2" onclick="b3ApnePicker('l2')">—</div>
          <div class="poeng-picker" id="b3-pp-l2" style="display:none"></div>
        </div>
      </div>
      <div id="b3-feil" style="color:var(--red2);font-size:14px;min-height:18px;margin-bottom:10px;text-align:center"></div>
      <div class="modal-knapper">
        <button class="knapp knapp-omriss" style="flex:1" onclick="b3LukkModal()">Avbryt</button>
        <button class="knapp knapp-gronn" id="b3-lagre-knapp" style="flex:2;font-family:'Bebas Neue',cursive;font-size:22px;letter-spacing:1px;opacity:0.4" disabled onclick="b3LagreKamp()">LAGRE</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
}

window.b3LukkModal = function() {
  const modal = document.getElementById('modal-b3-konkurranse');
  if (modal) modal.style.display = 'none';
  _b3LukkAllePickere();
};

/** Setter aktivt game til et tidligere registrert game for redigering. */
window.b3RedigerGame = function(gameIdx) {
  if (_b3Bekreftet) return;
  _b3AktivGame = gameIdx;
  _b3Games[gameIdx] = null; // nullstill slik at bruker registrerer på nytt
  _b3OppdaterUI();
  setTimeout(() => window.b3ApnePicker('l1'), 60);
};

window.b3ApnePicker = function(felt) {
  const annet = felt === 'l1' ? 'l2' : 'l1';
  document.getElementById(`b3-pp-${annet}`)?.style && (document.getElementById(`b3-pp-${annet}`).style.display = 'none');
  document.getElementById(`b3-pvb-${annet}`)?.classList.remove('aktiv');

  const picker = document.getElementById(`b3-pp-${felt}`);
  const boks   = document.getElementById(`b3-pvb-${felt}`);
  if (!picker || !boks) return;

  const erApen = picker.style.display !== 'none';
  if (erApen) { picker.style.display = 'none'; boks.classList.remove('aktiv'); return; }

  // Bygg tallgrid 0–11
  picker.innerHTML = '';
  const game = _b3Games[_b3AktivGame] ?? {};
  const gjeldende = felt === 'l1' ? game.l1 : game.l2;
  for (let n = 0; n <= 15; n++) {
    const el = document.createElement('div');
    el.className = 'poeng-picker-tall' + (n === gjeldende ? ' valgt' : '');
    el.textContent = n;
    el.onclick = (e) => { e.stopPropagation(); b3VelgPoeng(felt, n); };
    picker.appendChild(el);
  }
  picker.style.display = 'grid';
  boks.classList.add('aktiv');
};

window.b3VelgPoeng = function(felt, verdi) {
  if (_b3Bekreftet) return; // sluttresultat er bekreftet — ingen redigering
  if (!_b3Games[_b3AktivGame]) _b3Games[_b3AktivGame] = { l1: null, l2: null };
  _b3Games[_b3AktivGame][felt === 'l1' ? 'l1' : 'l2'] = verdi;

  const boks   = document.getElementById(`b3-pvb-${felt}`);
  const picker = document.getElementById(`b3-pp-${felt}`);
  if (boks)   boks.textContent = String(verdi);
  if (picker) picker.style.display = 'none';
  boks?.classList.remove('aktiv');

  const game = _b3Games[_b3AktivGame];
  if (game.l1 != null && game.l2 != null) {
    // Valider: pickleball best-av-3-regler
    // - Normal seier: vinner har 11, taper maks 9
    // - Deuce-seier: vinn med nøyaktig 2 (12-10, 13-11, 14-12, 15-13)
    // - Tak: 15-14
    const høy  = Math.max(game.l1, game.l2);
    const lav  = Math.min(game.l1, game.l2);
    const diff = høy - lav;
    const gyldig = (høy === 11 && lav <= 9) ||
                   (høy >= 12 && diff === 2) ||
                   (høy === 15 && diff === 1);
    if (!gyldig) {
      const feilTekst = høy < 11
        ? 'Vinneren må ha minst 11 poeng.'
        : høy > 15
          ? 'Maksimalt 15 poeng per game.'
          : lav === 10 && høy === 11
            ? 'Ved 10-10 (deuce) må man vinne med 2 — tidligst 12-10.'
            : `Ugyldig — gyldige resultater: 11-0 til 11-9, 12-10, 13-11, 14-12, 15-13, 15-14.`;
      document.getElementById('b3-feil').textContent = feilTekst;
      _b3Games[_b3AktivGame] = null;
      ['l1','l2'].forEach(f => {
        const b = document.getElementById(`b3-pvb-${f}`);
        if (b) b.textContent = '—';
      });
      setTimeout(() => window.b3ApnePicker('l1'), 60);
      return;
    }
    document.getElementById('b3-feil').textContent = '';

    // Kort haptisk bekreftelse
    navigator.vibrate?.(30);

    // Autolagre dette gamet til Firestore
    const gameIdx = _b3AktivGame;
    const ctx = {
      baneNr: _b3Bane?.baneNr,
      par:    _b3Par,
      runde:  _b3Runde,
      games:  _b3Games.map(g => g ? { ...g } : null),
    };
    const gameKopi = { ...game };
    const lagring = _b3Autolagring
      .catch(() => {})
      .then(() => _b3AutolagreGame(gameIdx, gameKopi, ctx));
    _b3Autolagring = lagring;
    lagring.then(() => {
      // Modalen kan ha blitt lukket/åpnet for en annen kamp mens vi lagret
      if (_b3Bane?.baneNr !== ctx.baneNr || _b3Par?.nr !== ctx.par?.nr) return;
      const stilling = _b3Stilling();
      if (stilling.ferdig) {
        // Alle games ferdige — oppdater UI og vent på manuell LAGRE
        _b3OppdaterUI();
      } else {
        // Gå tilbake til baneoversikten — neste game registreres ved neste klikk
        window.b3LukkModal();
        visMelding(`✓ Game ${gameIdx + 1} lagret`);
      }
    }).catch(e => {
      console.error('[b3 autolagring]', e);
      visMelding('Autolagring feilet: ' + (e?.message ?? e), 'feil');
    });
  } else {
    // Åpne det andre feltet automatisk
    setTimeout(() => window.b3ApnePicker(felt === 'l1' ? 'l2' : 'l1'), 60);
  }
  _b3OppdaterUI();
};

async function _b3AutolagreGame(gameIdx, game, ctx) {
  // ctx = øyeblikksbilde av bane/kamp/games da gamet ble registrert. Lagringen kan
  // starte litt senere (den venter på forrige autolagring), og da kan modalen
  // allerede være åpnet for en annen kamp — derfor brukes ikke globalene her.
  if (!db || !app.treningId || !ctx?.baneNr || !ctx?.par) return;
  const baneNr = ctx.baneNr;
  const par    = ctx.par;

  // Runden er avsluttet mens modalen var åpen — ikke skriv inn i den nye runden
  if (ctx.runde != null && ctx.runde !== app.runde) {
    throw new Error('Runden er allerede avsluttet — gamet ble ikke lagret.');
  }
  // Admin har avsluttet kampen via «Avslutt runde nå» — ikke overskriv resultatet
  if (kampStatusCache[`bane${baneNr}_${par.nr}`]?.avbrutt === true) {
    throw new Error('Kampen er avsluttet av admin — gamet ble ikke lagret.');
  }

  // Hent eller finn kamp-ID
  const kampId = await _hentKampDokIdB3(`bane${baneNr}`, par.nr);
  if (!kampId) { visMelding('Fant ikke kamp-dokument.', 'feil'); return; }

  // Bygg oppdatert games-array (kun de som er spilt)
  const gamesSpilt = ctx.games.filter(Boolean);
  const stilling   = { lag1: 0, lag2: 0 };
  gamesSpilt.forEach(g => { if (g.l1 > g.l2) stilling.lag1++; else if (g.l2 > g.l1) stilling.lag2++; });

  // Oppdater Firestore — ferdig=false inntil bekreftet
  const batch = writeBatch(db);
  batch.update(doc(db, SAM.KAMPER, kampId), {
    games:      gamesSpilt,
    lag1Poeng:  stilling.lag1,
    lag2Poeng:  stilling.lag2,
    ferdig:     false,  // settes til true kun ved manuell LAGRE
    bekreftet:  false,
  });
  await batch.commit();

  // Oppdater cache
  kampStatusCache[`bane${baneNr}_${par.nr}`] = {
    ...(kampStatusCache[`bane${baneNr}_${par.nr}`] ?? {}),
    id: kampId,
    games: gamesSpilt,
    lag1Poeng: stilling.lag1,
    lag2Poeng: stilling.lag2,
    ferdig:    false,
    bekreftet: false,
    baneNr:    `bane${baneNr}`,
    kampNr:    par.nr,
  };

  // Oppdater baneoversikten i bakgrunnen
  visBaner();
}

function _b3LukkAllePickere() {
  ['l1','l2'].forEach(felt => {
    const p = document.getElementById(`b3-pp-${felt}`);
    const b = document.getElementById(`b3-pvb-${felt}`);
    if (p) p.style.display = 'none';
    if (b) b.classList.remove('aktiv');
  });
}

function _b3Stilling() {
  let lag1 = 0, lag2 = 0;
  _b3Games.filter(Boolean).forEach(g => {
    if (g.l1 > g.l2) lag1++;
    else if (g.l2 > g.l1) lag2++;
  });
  return { lag1, lag2, ferdig: lag1 === 2 || lag2 === 2 };
}

function _b3OppdaterUI() {
  const stilling = _b3Stilling();
  const fullteGames = _b3Games.filter(Boolean);

  // Indikatorer — klikk på ferdig game for å redigere (kun hvis ikke bekreftet)
  const indEl = document.getElementById('b3-game-indikatorer');
  if (indEl) {
    indEl.innerHTML = [0,1,2].map(i => {
      const g = _b3Games[i];
      let stil = 'width:22px;height:22px;border-radius:50%;border:2px solid var(--border2);display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;transition:background .2s';
      let tekst = i + 1;
      let onclick = '';
      if (g) {
        const farge = g.l1 > g.l2 ? 'var(--green)' : 'var(--red2)';
        stil += `;background:${farge};border-color:${farge};color:#fff`;
        tekst = `${g.l1}-${g.l2}`;
        stil += ';font-size:9px;width:36px;border-radius:10px';
        if (!_b3Bekreftet) {
          onclick = `onclick="b3RedigerGame(${i})"`;
          stil += ';cursor:pointer';
        }
      } else if (i === _b3AktivGame) {
        stil += ';border-color:var(--accent);background:rgba(37,99,235,.2);color:var(--accent)';
      }
      return `<span style="${stil}" ${onclick}>${tekst}</span>`;
    }).join('');
  }

  // Stilling
  const stEl = document.getElementById('b3-game-stilling');
  if (stEl) stEl.textContent = fullteGames.length ? `${stilling.lag1} – ${stilling.lag2}` : '';

  // Boks-tekst for aktivt game
  const game = _b3Games[_b3AktivGame] ?? {};
  const b1 = document.getElementById('b3-pvb-l1');
  const b2 = document.getElementById('b3-pvb-l2');
  if (b1) b1.textContent = game.l1 != null ? String(game.l1) : '—';
  if (b2) b2.textContent = game.l2 != null ? String(game.l2) : '—';

  // Lagre-knapp
  const lagreKnapp = document.getElementById('b3-lagre-knapp');
  if (lagreKnapp) {
    if (_b3Bekreftet) {
      lagreKnapp.disabled = true;
      lagreKnapp.style.opacity = '0.4';
      lagreKnapp.textContent = _b3Avbrutt ? '⏱ AVSLUTTET AV ADMIN' : '✓ BEKREFTET';
    } else {
      lagreKnapp.disabled = !stilling.ferdig;
      lagreKnapp.style.opacity = stilling.ferdig ? '1' : '0.4';
      lagreKnapp.textContent = 'LAGRE';
    }
  }
}

window.b3LagreKamp = async function() {
  if (_b3Bekreftet) return;
  const stilling = _b3Stilling();
  if (!stilling.ferdig) return;

  if (_b3Runde != null && _b3Runde !== app.runde) {
    visMelding('Runden er allerede avsluttet — kampen ble ikke lagret.', 'advarsel');
    window.b3LukkModal();
    return;
  }
  // Admin har avsluttet kampen via «Avslutt runde nå» mens modalen var åpen
  if (kampStatusCache[`bane${_b3Bane?.baneNr}_${_b3Par?.nr}`]?.avbrutt === true) {
    visMelding('Kampen er avsluttet av admin — resultatet ble ikke endret.', 'advarsel');
    window.b3LukkModal();
    return;
  }

  const bane      = _b3Bane;
  const par       = _b3Par;
  const games     = _b3Games.filter(Boolean);
  const lag1Poeng = stilling.lag1;
  const lag2Poeng = stilling.lag2;

  const lagreKnapp = document.getElementById('b3-lagre-knapp');
  if (lagreKnapp) { lagreKnapp.disabled = true; lagreKnapp.textContent = 'Lagrer…'; }

  try {
    // Vent til alle autolagringer av enkelt-games er ferdige FØR den endelige
    // lagringen — ellers kan en sen autolagring skrive ferdig:false/bekreftet:false
    // over resultatet, slik at kampen ikke teller og NESTE RUNDE blokkeres.
    await _b3Autolagring.catch(() => {});

    const kampId = await _hentKampDokIdB3(`bane${bane.baneNr}`, par.nr);
    if (!kampId) { visMelding('Fant ikke kamp-dokument.', 'feil'); return; }

    // Bekreft sluttresultat — ferdig=true låser kampen og utløser rating-beregning
    const batch = writeBatch(db);
    batch.update(doc(db, SAM.KAMPER, kampId), {
      lag1Poeng, lag2Poeng, ferdig: true, bekreftet: true, games,
    });
    await batch.commit();

    // Oppdater cache og sett bekreftet-flagg
    _b3Bekreftet = true;
    kampStatusCache[`bane${bane.baneNr}_${par.nr}`] = {
      ...(kampStatusCache[`bane${bane.baneNr}_${par.nr}`] ?? {}),
      id: kampId, ferdig: true, bekreftet: true, lag1Poeng, lag2Poeng, games,
      baneNr: `bane${bane.baneNr}`, kampNr: par.nr,
    };

    visMelding('✓ Kamp bekreftet — resultater oppdatert');
    window.b3LukkModal();
    _naviger('baner');
    oppdaterPoengNav();
    visBaner();
  } catch (e) {
    console.error('[b3LagreKamp]', e);
    visMelding('Lagring feilet: ' + (e?.message ?? e), 'feil');
    _b3OppdaterUI();
  }
};

/** Åpner best-av-3-modal fra LAGRE-knapp i banekortet. */
window._apneBestAv3FraKort = function(baneNr, kampNr) {
  const bane = (app.baneOversikt ?? []).find(b => b.baneNr === baneNr);
  if (!bane) return;
  const parter = getParter(bane.spillere.length);
  const par    = parter.find(p => p.nr === kampNr);
  if (par) _apneBestAv3Modal(bane, par);
};

async function _hentKampDokIdB3(baneNr, kampNr) {
  const cachenøkkel = `${baneNr}_${kampNr}`;
  if (kampStatusCache[cachenøkkel]?.id) return kampStatusCache[cachenøkkel].id;
  const snap = await getDocs(query(
    collection(db, SAM.KAMPER),
    where('treningId', '==', app.treningId),
    where('rundeNr',   '==', app.runde),
    where('baneNr',    '==', baneNr),
    where('kampNr',    '==', kampNr),
  ));
  return snap.docs[0]?.id ?? null;
}

// CSS for poeng-picker bor nå i style.css — denne funksjonen gjør ingenting lenger.
function _byggPickerCSS() { /* no-op */ }

function _byggPickerGrid(kampIdx, lag) {
  const pickerId = `pp_${kampIdx}_${lag}`;
  const picker   = document.getElementById(pickerId);
  if (!picker) return;
  const gjeldende = parseInt(document.getElementById(`s${kampIdx}_${lag}`)?.value);
  picker.innerHTML = '';
  for (let n = 0; n <= 15; n++) {
    const el = document.createElement('div');
    el.className = 'poeng-picker-tall' + (n === gjeldende ? ' valgt' : '');
    el.textContent = n;
    el.onclick = (e) => { e.stopPropagation(); _velgPoeng(kampIdx, lag, n); };
    picker.appendChild(el);
  }
}

function _apnePicker(kampIdx, lag) {
  _byggPickerCSS();
  const annetLag = lag === 'l1' ? 'l2' : 'l1';
  // Lukk alltid picker for andre laget på samme kamp
  const annenPicker = document.getElementById(`pp_${kampIdx}_${annetLag}`);
  if (annenPicker) annenPicker.style.display = 'none';
  document.getElementById(`pvb_${kampIdx}_${annetLag}`)?.classList.remove('aktiv');

  const picker = document.getElementById(`pp_${kampIdx}_${lag}`);
  const boks   = document.getElementById(`pvb_${kampIdx}_${lag}`);
  if (!picker || !boks) return;

  const erApen = picker.style.display !== 'none';
  if (erApen) {
    picker.style.display = 'none';
    boks.classList.remove('aktiv');
  } else {
    _byggPickerGrid(kampIdx, lag);
    picker.style.display = 'grid';
    boks.classList.add('aktiv');
  }
}
window._apnePicker = _apnePicker;

function _velgPoeng(kampIdx, lag, verdi) {
  const input  = document.getElementById(`s${kampIdx}_${lag}`);
  const boks   = document.getElementById(`pvb_${kampIdx}_${lag}`);
  const picker = document.getElementById(`pp_${kampIdx}_${lag}`);
  if (!input || !boks) return;

  input.value      = verdi;
  boks.textContent = verdi;

  // Oppdater visuell markering i picker
  picker?.querySelectorAll('.poeng-picker-tall').forEach(el => {
    el.classList.toggle('valgt', parseInt(el.textContent) === verdi);
  });

  // Auto-fyll motstanderens poeng basert på makspoeng
  const annetLag   = lag === 'l1' ? 'l2' : 'l1';
  const kampKort   = document.getElementById(`kk-${kampIdx}`);
  const maks       = parseInt(kampKort?.dataset?.maks ?? app.poengPerKamp ?? 15);
  const annetVerdi = maks - verdi;
  const annetInput = document.getElementById(`s${kampIdx}_${annetLag}`);
  const annetBoks  = document.getElementById(`pvb_${kampIdx}_${annetLag}`);
  if (annetInput && annetBoks && annetVerdi >= 0) {
    annetInput.value      = annetVerdi;
    annetBoks.textContent = annetVerdi;
    const annetPicker = document.getElementById(`pp_${kampIdx}_${annetLag}`);
    annetPicker?.querySelectorAll('.poeng-picker-tall').forEach(el => {
      el.classList.toggle('valgt', parseInt(el.textContent) === annetVerdi);
    });
    validerInndata(kampIdx, annetLag);
  }

  // Kall validerInndata slik at autolagring fungerer som før
  validerInndata(kampIdx, lag);

  // Kort haptisk bekreftelse — fungerer på Android og iOS (via nettleser)
  navigator.vibrate?.(30);

  // Lukk picker etter kort forsinkelse
  setTimeout(() => {
    if (picker) picker.style.display = 'none';
    boks.classList.remove('aktiv');
  }, 250);
}
window._velgPoeng = _velgPoeng;
// Naviger til forrige/neste bane fra poengregistreringsskjermen.
// retning: -1 = forrige, +1 = neste
// Hvis neste og alle baner er ferdige: gå til resultater.
export function navigerBane(retning) {
  const baner     = app.baneOversikt ?? [];
  const gjeldende = app.aktivBane ?? 1;
  const idx       = baner.findIndex(b => b.baneNr === gjeldende);

  if (retning === -1) {
    // Alltid tilbake til oversikt — bruker velger kamp derfra
    _naviger('baner');
  } else {
    if (erAlleBanerFerdig()) {
      // Alle baner ferdig — gå til "se resultater"
      window.visRundeResultat();
      return;
    }
    // Alltid tilbake til oversikt — bruker velger kamp på neste bane derfra
    _naviger('baner');
  }
}
window.navigerBane = navigerBane;
// Oppdater Forrige/Neste-knappene basert på gjeldende bane og status
export function oppdaterPoengNav() {
  const baner     = app.baneOversikt ?? [];
  const gjeldende = app.aktivBane ?? 1;
  const idx       = baner.findIndex(b => b.baneNr === gjeldende);

  const forrigeKnapp = document.getElementById('poeng-forrige-knapp');
  const nesteKnapp   = document.getElementById('poeng-neste-knapp');
  if (!forrigeKnapp || !nesteKnapp) return;

  // Forrige: alltid tilgjengelig (bane 1 → tilbake til oversikt)
  forrigeKnapp.textContent = idx <= 0 ? '← Oversikt' : `← Bane ${baner[idx - 1]?.baneNr}`;

  if (erAlleBanerFerdig()) {
    nesteKnapp.textContent = '🏁 Se resultater';
    nesteKnapp.className   = 'knapp knapp-gronn';
  } else if (idx >= baner.length - 1) {
    nesteKnapp.textContent = '← Tilbake til oversikt';
    nesteKnapp.className   = 'knapp knapp-omriss';
  } else {
    nesteKnapp.textContent = `Bane ${baner[idx + 1]?.baneNr} →`;
    nesteKnapp.className   = 'knapp knapp-primaer';
  }
}
window.oppdaterPoengNav = oppdaterPoengNav;
// ════════════════════════════════════════════════════════
// REDIGER BANEFORDELING (admin)
// ════════════════════════════════════════════════════════

// Lokal arbeidskopi mens editoren er åpen
let _redigerBaner    = [];
let _redigerMaksPoeng = null; // null = bruk automatikk, tall = admin-overstyring

export function apneRedigerBaner() {
  if (!app.treningId) return;
  _naviger && window.krevAdmin
    ? window.krevAdmin('Rediger baner', 'Kun administrator kan endre banefordeling.', _visRedigerModal)
    : _visRedigerModal();
}
window.apneRedigerBaner = apneRedigerBaner;

function _visRedigerModal() {
  // Dyp kopi av baneOversikt så vi ikke muterer app-state før lagring
  _redigerBaner = (app.baneOversikt ?? []).map(b => ({
    ...b,
    spillere: [...(b.spillere ?? [])],
  }));
  // Start med gjeldende poengverdi fra første bane (bruker faktisk konfigurert verdi)
  _redigerMaksPoeng = (app.baneOversikt ?? [])[0]?.maksPoeng ?? app.poengPerKamp ?? 15;

  const modal = _byggRedigerModal();
  document.body.appendChild(modal);
  _oppdaterPoengVelger();
  _oppdaterRedigerVisning();
}

function _lukkRedigerModal() {
  document.getElementById('modal-rediger-baner')?.remove();
  _redigerBaner    = [];
  _redigerMaksPoeng = null;
}
window._lukkRedigerModal = _lukkRedigerModal;

/**
 * Åpner rediger-banefordeling med én spiller allerede fjernet.
 * Kalles fra deltaker-modalen når admin trykker «Ta ut nå».
 */
function _apneRedigerMedSpillerFjernet(spillerId) {
  // Lukk deltaker-modalen
  document.getElementById('modal-deltaker-admin')?.remove();

  // Bygg arbeidskopi med spilleren fjernet
  _redigerBaner = (app.baneOversikt ?? []).map(b => ({
    ...b,
    spillere: (b.spillere ?? []).filter(s => s.id !== spillerId),
  }));

  _redigerMaksPoeng = (app.baneOversikt ?? [])[0]?.maksPoeng ?? app.poengPerKamp ?? 15;
  const modal = _byggRedigerModal();
  document.body.appendChild(modal);
  _oppdaterPoengVelger();
  _oppdaterRedigerVisning();

  // Vis en hjelpetekst øverst i modalen
  const innhold = document.getElementById('rediger-baner-innhold');
  if (innhold) {
    const banner = document.createElement('div');
    banner.style.cssText = 'background:rgba(234,179,8,.12);border:1px solid rgba(234,179,8,.3);border-radius:10px;padding:10px 14px;margin-bottom:12px;font-size:14px;color:var(--yellow)';
    banner.textContent = '⚠️ Spilleren er fjernet. Fyll opp banen ved å dra inn en annen spiller, eller lagre slik det er.';
    innhold.prepend(banner);
  }
}
window._apneRedigerMedSpillerFjernet = _apneRedigerMedSpillerFjernet;

/**
 * Åpner rediger-banefordeling med én spiller allerede lagt til.
 * Spilleren plasseres på banen med færrest spillere (mest ledig plass).
 */
function _apneRedigerMedSpillerLagtTil(spillerId) {
  const spiller = (app.spillere ?? []).find(s => s.id === spillerId);
  if (!spiller) return;

  // Lukk deltaker-modalen
  document.getElementById('modal-deltaker-admin')?.remove();

  // Bygg arbeidskopi
  _redigerBaner = (app.baneOversikt ?? []).map(b => ({
    ...b,
    spillere: [...(b.spillere ?? [])],
  }));

  // Legg spilleren på banen med færrest spillere
  const maalBane = _redigerBaner.reduce((min, b) =>
    b.spillere.length < min.spillere.length ? b : min
  , _redigerBaner[0]);

  if (maalBane) {
    maalBane.spillere.push({
      id:     spiller.id,
      navn:   spiller.navn   ?? 'Ukjent',
      rating: spiller.rating ?? STARTRATING,
    });
  }

  _redigerMaksPoeng = (app.baneOversikt ?? [])[0]?.maksPoeng ?? app.poengPerKamp ?? 15;
  const modal = _byggRedigerModal();
  document.body.appendChild(modal);
  _oppdaterPoengVelger();
  _oppdaterRedigerVisning();

  // Vis hjelpetekst
  const innhold = document.getElementById('rediger-baner-innhold');
  if (innhold) {
    const banner = document.createElement('div');
    banner.style.cssText = 'background:rgba(34,197,94,.1);border:1px solid rgba(34,197,94,.3);border-radius:10px;padding:10px 14px;margin-bottom:12px;font-size:14px;color:var(--green2)';
    banner.textContent = `✓ ${spiller.navn} er lagt til på bane ${maalBane?.baneNr ?? ''}. Flytt til ønsket bane ved behov, og trykk Lagre.`;
    innhold.prepend(banner);
  }
}
window._apneRedigerMedSpillerLagtTil = _apneRedigerMedSpillerLagtTil;

function _byggRedigerModal() {
  const existing = document.getElementById('modal-rediger-baner');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'modal-rediger-baner';
  modal.style.cssText = `
    position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.85);
    display:flex;flex-direction:column;overflow-y:auto;padding:16px;box-sizing:border-box;
  `;
  modal.innerHTML = `
    <div style="max-width:560px;width:100%;margin:0 auto">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">
        <div style="font-size:20px;font-weight:700;color:var(--white)">✏️ Rediger banefordeling</div>
        <button onclick="_lukkRedigerModal()" style="background:none;border:1px solid var(--border);border-radius:8px;padding:6px 12px;color:var(--muted2);font-size:15px;cursor:pointer">✕ Avbryt</button>
      </div>
      <div id="rediger-poeng-velger" style="background:var(--navy3);border:1px solid var(--border);border-radius:12px;padding:12px 14px;margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px">
        <div>
          <div style="font-size:14px;font-weight:600;color:var(--white)">Poeng per kamp</div>
          <div id="rediger-poeng-hint" style="font-size:12px;color:var(--muted2);margin-top:2px"></div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <button onclick="_justerRedigerPoeng(-1)" style="width:36px;height:36px;border-radius:8px;border:1px solid var(--border2);background:var(--navy2);color:var(--white);font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center">−</button>
          <div id="rediger-poeng-verdi" style="font-family:'DM Mono',monospace;font-size:22px;font-weight:700;color:var(--yellow);min-width:36px;text-align:center"></div>
          <button onclick="_justerRedigerPoeng(1)" style="width:36px;height:36px;border-radius:8px;border:1px solid var(--border2);background:var(--navy2);color:var(--white);font-size:20px;cursor:pointer;display:flex;align-items:center;justify-content:center">+</button>
        </div>
      </div>
      <div id="rediger-baner-innhold"></div>
      <div id="rediger-feil" style="color:var(--red);font-size:14px;margin:8px 0;min-height:20px"></div>
      <button onclick="_lagreRedigerBaner()" class="knapp knapp-gronn" style="width:100%;margin-top:8px;font-size:17px">
        💾 Lagre ny banefordeling
      </button>
    </div>
  `;
  return modal;
}

// ── Poeng-velger for rediger-modal ───────────────────────────────────────────

/**
 * Oppdaterer poeng-velger-UI basert på _redigerMaksPoeng og gjeldende banesammensetning.
 * Viser hint om automatisk 5-spillerjustering når relevante banetyper er blandet.
 */
function _oppdaterPoengVelger() {
  const verdiEl = document.getElementById('rediger-poeng-verdi');
  const hintEl  = document.getElementById('rediger-poeng-hint');
  if (!verdiEl) return;

  const mp = _redigerMaksPoeng ?? app.poengPerKamp ?? 15;
  verdiEl.textContent = mp;

  // Beregn banesammensetning for hint-tekst
  const har4      = (_redigerBaner ?? []).some(b => (b.spillere?.length ?? 0) === 4 && !b.erSingel);
  const har5      = (_redigerBaner ?? []).some(b => (b.spillere?.length ?? 0) === 5);
  const harSingel = (_redigerBaner ?? []).some(b => b.erSingel === true || (b.spillere?.length ?? 0) === 2);

  if (hintEl) {
    if (har4 && har5) {
      const mp5 = Math.round(mp * 3 / 5);
      hintEl.textContent = `4-spillerbaner: ${mp} p  ·  5-spillerbaner: ${mp5} p (auto)`;
    } else if (harSingel && har4) {
      hintEl.textContent = `Dobbel: ${mp} p  ·  Singel: ${mp} p`;
    } else if (har5 && !har4) {
      hintEl.textContent = `Alle baner: ${mp} p — ingen 4-spillerbane å ta hensyn til`;
    } else {
      hintEl.textContent = `Alle baner spiller til ${mp} poeng`;
    }
  }
}

/**
 * Justerer _redigerMaksPoeng med ±1 (min 5, maks 50) og oppdaterer UI.
 */
window._justerRedigerPoeng = function(delta) {
  const gjeld = _redigerMaksPoeng ?? app.poengPerKamp ?? 15;
  _redigerMaksPoeng = Math.max(5, Math.min(50, gjeld + delta));
  _oppdaterPoengVelger();
};

function _oppdaterRedigerVisning() {
  const innhold = document.getElementById('rediger-baner-innhold');
  if (!innhold) return;
  // Oppdater hint-tekst når banesammensetningen endres (f.eks. etter dra-og-slipp)
  _oppdaterPoengVelger();

  innhold.innerHTML = _redigerBaner.map((bane, bi) => {
    const spillerHTML = (bane.spillere ?? []).map((s, si) => `
      <div class="rediger-spiller-rad" data-bane="${bi}" data-spiller="${si}"
           draggable="true"
           ondragstart="_dragStart(event,${bi},${si})"
           ondragover="event.preventDefault()"
           ondrop="_dragDrop(event,${bi},${si})"
           ontouchstart="_touchStart(event,${bi},${si})"
           style="display:flex;align-items:center;gap:10px;padding:8px 10px;background:var(--bg2);border-radius:8px;margin-bottom:6px;cursor:grab;border:1px solid var(--border);touch-action:none">
        <span style="color:var(--muted);font-size:18px">⠿</span>
        <span style="flex:1;font-size:16px;color:var(--white)">${escHtml(s.navn ?? 'Ukjent')}</span>
        <span style="font-family:'DM Mono',monospace;font-size:13px;color:var(--muted2)">⭐ ${s.rating ?? STARTRATING}</span>
        <select onchange="_flyttSpiller(${bi},${si},this.value)"
                style="background:var(--bg3,#1a2740);border:1px solid var(--border);border-radius:6px;padding:4px 8px;color:var(--white);font-size:13px;cursor:pointer">
          ${_redigerBaner.map((_, ti) => `<option value="${ti}" ${ti === bi ? 'selected' : ''}>Bane ${ti + 1}</option>`).join('')}
        </select>
      </div>
    `).join('');

    const antall = (bane.spillere ?? []).length;
    const gyldig = antall === 4 || antall === 5 || antall === 2;
    const fargeBord = gyldig ? 'var(--border)' : 'var(--red)';

    return `
      <div style="border:1px solid ${fargeBord};border-radius:12px;padding:14px;margin-bottom:14px;background:var(--bg1,#0a1628)"
           data-bane-container="${bi}"
           ondragover="event.preventDefault()"
           ondrop="_dragDropBane(event,${bi})">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
          <div style="font-size:22px;font-weight:800;color:var(--accent2)">Bane ${bane.baneNr}</div>
          <div style="font-size:13px;color:${gyldig ? 'var(--muted2)' : 'var(--red)'}">${antall} spillere${!gyldig ? ' — ugyldig (trenger 4 eller 5)' : ''}</div>
        </div>
        ${spillerHTML}
      </div>
    `;
  }).join('');
}

// ── Dra og slipp (HTML5 + Touch for Android/iOS) ─────────────────────────────
let _dragFraBane    = null;
let _dragFraSpiller = null;

// ── HTML5 drag (desktop) ──────────────────────────────────────────────────────
window._dragStart = function(e, baneIdx, spillerIdx) {
  _dragFraBane    = baneIdx;
  _dragFraSpiller = spillerIdx;
  e.dataTransfer.effectAllowed = 'move';
};

window._dragDrop = function(e, tilBane, tilSpiller) {
  e.preventDefault();
  if (_dragFraBane === null) return;
  _byttSpillere(_dragFraBane, _dragFraSpiller, tilBane, tilSpiller);
  _dragFraBane = null;
};

window._dragDropBane = function(e, tilBane) {
  e.preventDefault();
  if (_dragFraBane === null || _dragFraBane === tilBane) return;
  const spiller = _redigerBaner[_dragFraBane].spillere.splice(_dragFraSpiller, 1)[0];
  _redigerBaner[tilBane].spillere.push(spiller);
  _dragFraBane = null;
  _oppdaterRedigerVisning();
};

// ── Touch drag (Android / iOS) ────────────────────────────────────────────────
let _touchDragEl   = null;
let _touchKlone    = null;
let _touchFraBane  = null;
let _touchFraIdx   = null;
let _touchOffsetX  = 0;
let _touchOffsetY  = 0;

function _touchStart(e, baneIdx, spillerIdx) {
  const touch = e.touches[0];
  _touchFraBane = baneIdx;
  _touchFraIdx  = spillerIdx;
  _touchDragEl  = e.currentTarget;

  const rect = _touchDragEl.getBoundingClientRect();
  _touchOffsetX = touch.clientX - rect.left;
  _touchOffsetY = touch.clientY - rect.top;

  // Lag en klon som flyter over siden
  _touchKlone = _touchDragEl.cloneNode(true);
  _touchKlone.style.cssText = `
    position: fixed;
    left: ${rect.left}px;
    top: ${rect.top}px;
    width: ${rect.width}px;
    opacity: 0.85;
    pointer-events: none;
    z-index: 9999;
    border-radius: 8px;
    box-shadow: 0 4px 20px rgba(0,0,0,0.4);
    transition: none;
  `;
  document.body.appendChild(_touchKlone);
  _touchDragEl.style.opacity = '0.3';
  e.preventDefault();
}

function _touchMove(e) {
  if (!_touchKlone) return;
  const touch = e.touches[0];
  _touchKlone.style.left = (touch.clientX - _touchOffsetX) + 'px';
  _touchKlone.style.top  = (touch.clientY - _touchOffsetY) + 'px';
  e.preventDefault();
}

function _touchEnd(e) {
  if (!_touchKlone) return;
  const touch = e.changedTouches[0];

  // Fjern klonen og gjenopprett original
  _touchKlone.remove();
  _touchKlone = null;
  if (_touchDragEl) _touchDragEl.style.opacity = '';

  // Finn elementet under fingeren
  const maal = document.elementFromPoint(touch.clientX, touch.clientY);
  if (!maal) { _touchFraBane = null; return; }

  // Sjekk om vi slapp på en spillerrad
  const spillerRad = maal.closest('[data-bane][data-spiller]');
  if (spillerRad) {
    const tilBane    = parseInt(spillerRad.dataset.bane);
    const tilSpiller = parseInt(spillerRad.dataset.spiller);
    if (_touchFraBane !== null && !(tilBane === _touchFraBane && tilSpiller === _touchFraIdx)) {
      _byttSpillere(_touchFraBane, _touchFraIdx, tilBane, tilSpiller);
      _touchFraBane = null;
      return;
    }
  }

  // Sjekk om vi slapp på en bane-container (flytt til den banen)
  const baneContainer = maal.closest('[data-bane-container]');
  if (baneContainer) {
    const tilBane = parseInt(baneContainer.dataset.baneContainer);
    if (_touchFraBane !== null && tilBane !== _touchFraBane) {
      const spiller = _redigerBaner[_touchFraBane].spillere.splice(_touchFraIdx, 1)[0];
      _redigerBaner[tilBane].spillere.push(spiller);
      _oppdaterRedigerVisning();
      _touchFraBane = null;
      return;
    }
  }

  _touchFraBane = null;
}

document.addEventListener('touchmove', _touchMove, { passive: false });
document.addEventListener('touchend',  _touchEnd);

function _byttSpillere(fraBane, fraSpiller, tilBane, tilSpiller) {
  if (fraBane === tilBane && fraSpiller === tilSpiller) return;
  const fra = _redigerBaner[fraBane].spillere;
  const til = _redigerBaner[tilBane].spillere;

  if (fraBane === tilBane) {
    // Bytt rekkefølge innen samme bane
    [fra[fraSpiller], fra[tilSpiller]] = [fra[tilSpiller], fra[fraSpiller]];
  } else {
    // Bytt spillere mellom to baner
    const temp = fra[fraSpiller];
    fra[fraSpiller] = til[tilSpiller];
    til[tilSpiller] = temp;
  }
  _oppdaterRedigerVisning();
}

// ── Velg bane fra dropdown ────────────────────────────────────────────────────
window._flyttSpiller = function(fraBane, fraSpiller, tilBane) {
  tilBane = parseInt(tilBane, 10);
  if (fraBane === tilBane) return;
  const spiller = _redigerBaner[fraBane].spillere.splice(fraSpiller, 1)[0];
  _redigerBaner[tilBane].spillere.push(spiller);
  _oppdaterRedigerVisning();
};

// ── Lagre til Firestore ───────────────────────────────────────────────────────
window._lagreRedigerBaner = async function() {
  const feilEl = document.getElementById('rediger-feil');

  // Valider at alle baner har 4 eller 5 spillere (eller 2 for singel)
  const ugyldig = _redigerBaner.find(b => {
    const n = b.spillere?.length ?? 0;
    if (b.erSingel) return n !== 2;
    return n !== 4 && n !== 5;
  });
  if (ugyldig) {
    if (feilEl) feilEl.textContent = `Bane ${ugyldig.baneNr} har feil antall spillere.`;
    return;
  }
  if (feilEl) feilEl.textContent = '';

  const lagreBtn = document.querySelector('#modal-rediger-baner .knapp-gronn');
  if (lagreBtn) { lagreBtn.disabled = true; lagreBtn.textContent = 'Lagrer…'; }

  // Finn hvilke enkeltbaner som faktisk er endret — sammenlign per baneNr.
  // Dette er kritisk: vi må kun slette og skrive kampdokumenter for baner
  // som er endret, slik at ferdig-registrerte poeng på uberørte baner bevares.
  const gammelBaneMap = Object.fromEntries(
    (app.baneOversikt ?? []).map(b => [
      b.baneNr,
      (b.spillere ?? []).map(s => s.id).sort().join(','),
    ])
  );
  const endredeBaner = (_redigerBaner ?? []).filter(b => {
    const nyeIds = (b.spillere ?? []).map(s => s.id).sort().join(',');
    return gammelBaneMap[b.baneNr] !== nyeIds;
  });
  const spillereEndret = endredeBaner.length > 0;

  // Brukes av sitOutCount-logikken nedenfor for å finne nye spillere
  const spillereSomFor = JSON.stringify(
    (app.baneOversikt ?? []).map(b => ({
      baneNr: b.baneNr,
      ids: (b.spillere ?? []).map(s => s.id).sort(),
    }))
  );

  try {
    const batch = writeBatch(db);

    if (spillereEndret) {
      // Slett og skriv kun kampdokumenter for baner som faktisk er endret.
      // Uberørte baner beholdes i Firestore med sine registrerte poeng intakt.
      for (const bane of endredeBaner) {
        const eksisterendeSnap = await getDocs(query(
          collection(db, SAM.KAMPER),
          where('treningId', '==', app.treningId),
          where('rundeNr',   '==', app.runde),
          where('baneNr',    '==', `bane${bane.baneNr}`),
        ));
        eksisterendeSnap.docs.forEach(d => batch.delete(d.ref));
      }
    }

    // Skriv nye kamper kun for endrede baner
    if (spillereEndret) endredeBaner.forEach(bane => {
      const n = bane.spillere?.length ?? 0;
      const erSingel  = bane.erSingel === true || n === 2;
      const erDobbel6 = app.er6SpillerFormat && bane.erDobbel === true;

      if (erSingel && n === 2) {
        batch.set(doc(collection(db, SAM.KAMPER)), {
          treningId: app.treningId, klubbId: _getAktivKlubbId(),
          baneNr:    `bane${bane.baneNr}`,
          rundeNr:   app.runde,
          kampNr:    1,
          erSingel:  true,
          lag1_s1: bane.spillere[0].id,  lag1_s2: null,
          lag2_s1: bane.spillere[1].id,  lag2_s2: null,
          lag1_s1_navn: bane.spillere[0].navn, lag1_s2_navn: null,
          lag2_s1_navn: bane.spillere[1].navn, lag2_s2_navn: null,
          lag1Poeng: null, lag2Poeng: null, ferdig: false,
        });
      } else if (erMixEllerKval()) {
        // Mix/Opprykk: alltid 1 kamp per bane — 5. spiller hviler
        const [s1, s2, s3, s4, s5] = bane.spillere;
        if (!s1 || !s2 || !s3 || !s4) return;
        const hvilerFelt = s5 ? { hviler_id: s5.id, hviler_navn: s5.navn } : {};
        batch.set(doc(collection(db, SAM.KAMPER)), {
          treningId: app.treningId, klubbId: _getAktivKlubbId(),
          baneNr:    `bane${bane.baneNr}`,
          rundeNr:   app.runde,
          kampNr:    1,
          erSingel:  false,
          lag1_s1: s1.id, lag1_s2: s2.id,
          lag2_s1: s3.id, lag2_s2: s4.id,
          lag1_s1_navn: s1.navn, lag1_s2_navn: s2.navn,
          lag2_s1_navn: s3.navn, lag2_s2_navn: s4.navn,
          lag1Poeng: null, lag2Poeng: null, ferdig: false,
          ...hvilerFelt,
        });
      } else {
        const parter = erDobbel6 ? PARTER_6_DOBBEL : getParter(n);
        parter.forEach(par => {
          const dokData = {
            treningId: app.treningId, klubbId: _getAktivKlubbId(),
            baneNr:    `bane${bane.baneNr}`,
            rundeNr:   app.runde,
            kampNr:    par.nr,
            erSingel:  false,
            lag1_s1: bane.spillere[par.lag1[0]].id,  lag1_s2: bane.spillere[par.lag1[1]].id,
            lag2_s1: bane.spillere[par.lag2[0]].id,  lag2_s2: bane.spillere[par.lag2[1]].id,
            lag1_s1_navn: bane.spillere[par.lag1[0]].navn, lag1_s2_navn: bane.spillere[par.lag1[1]].navn,
            lag2_s1_navn: bane.spillere[par.lag2[0]].navn, lag2_s2_navn: bane.spillere[par.lag2[1]].navn,
            lag1Poeng: null, lag2Poeng: null, ferdig: false,
          };
          if (par.hviler != null && bane.spillere[par.hviler]) {
            dokData.hviler_id   = bane.spillere[par.hviler].id;
            dokData.hviler_navn = bane.spillere[par.hviler].navn;
          }
          batch.set(doc(collection(db, SAM.KAMPER)), dokData);
        });
      }
    }); // slutt endredeBaner.forEach

    // Mix/Opprykk: alltid fast poengmål — ingen 3/5-justering for 5-spillerbaner
    const mp   = _redigerMaksPoeng ?? app.poengPerKamp ?? 15;
    if (!erMixEllerKval()) {
      const har4 = _redigerBaner.some(b => (b.spillere?.length ?? 0) === 4);
      const har5 = _redigerBaner.some(b => (b.spillere?.length ?? 0) === 5);
      _redigerBaner.forEach(b => {
        const n = b.spillere?.length ?? 0;
        if (n === 4) {
          b.maksPoeng = mp;
        } else if (n === 5) {
          b.maksPoeng = (har4 && har5) ? Math.round(mp * 3 / 5) : mp;
        } else if (n === 2 || b.erSingel === true) {
          b.maksPoeng = mp;
        }
      });
    } else {
      // Mix/Opprykk: sett alltid mp, uavhengig av antall spillere
      _redigerBaner.forEach(b => { b.maksPoeng = mp; });
    }

    // Oppdater baneOversikt i treningsdokumentet.
    // Hvis én bane har 5 spillere i Mix-modus, lagres baneNr som mixEkstraBane
    // slik at bekreftNesteRunde() kan sende den videre til lagMixKampoppsett().
    // Sett til null om ingen bane har 5 spillere (tilbake til tilfeldig fordeling).
    const ekstraBane5 = erMixEllerKval()
      ? (_redigerBaner.find(b => (b.spillere?.length ?? 0) === 5)?.baneNr ?? null)
      : null;

    // ── Beregn gruppe-tildeling FØR batch.commit() ──────────────────────────
    // Gruppe-feltene skrives i SAMME batch som baneOversikt — atomisk.
    // Tidligere lå dette i en separat updateDoc() etter batch.commit(), noe som
    // skapte en race condition: UI ble oppdatert før gruppene var skrevet i Firestore.
    let gruppeOppdatering = {};
    if (erMixEllerKval() && spillereEndret) {
      try {
        const tRef2  = doc(db, SAM.TRENINGER, app.treningId);
        const tSnap2 = await getDoc(tRef2);
        if (tSnap2.exists()) {
          const td2         = tSnap2.data();
          const erKvalModus = erKval();
          const sitOutA    = { ...(erKvalModus ? (td2.kvalSitOutCountA      ?? {}) : (td2.mixAbSitOutCountA      ?? {})) };
          const lastSitA   = { ...(erKvalModus ? (td2.kvalLastSitOutRundeA  ?? {}) : (td2.mixAbLastSitOutRundeA  ?? {})) };
          const sitOutB    = { ...(erKvalModus ? (td2.kvalSitOutCountB      ?? {}) : (td2.mixAbSitOutCountB      ?? {})) };
          const lastSitB   = { ...(erKvalModus ? (td2.kvalLastSitOutRundeB  ?? {}) : (td2.mixAbLastSitOutRundeB  ?? {})) };
          const grpA       = new Set(erKvalModus ? (td2.kvalGruppeA ?? []) : (td2.mixAbGruppeA ?? []));
          const grpB       = new Set(erKvalModus ? (td2.kvalGruppeB ?? []) : (td2.mixAbGruppeB ?? []));
          const gamleIds2  = new Set([...grpA, ...grpB]);
          const banerA2    = erKvalModus
            ? (td2.kvalBanerA ?? Math.ceil((app.baneOversikt ?? []).length / 2))
            : (td2.mixAbBanerA ?? app.mixAbBanerA ?? Math.ceil((app.baneOversikt ?? []).length / 2));
          const baneNrMap  = {};
          _redigerBaner.forEach(b => {
            (b.spillere ?? []).forEach(s => { if (!gamleIds2.has(s.id)) baneNrMap[s.id] = b.baneNr; });
          });
          const snitt2 = (obj) => {
            const v = Object.values(obj);
            return v.length ? Math.round(v.reduce((a, x) => a + x, 0) / v.length) : 1;
          };
          let endret2 = false;
          _redigerBaner.flatMap(b => b.spillere ?? []).forEach(s => {
            if (gamleIds2.has(s.id)) return;
            if ((baneNrMap[s.id] ?? 999) <= banerA2) {
              grpA.add(s.id); sitOutA[s.id] = snitt2(sitOutA); lastSitA[s.id] = app.runde;
            } else {
              grpB.add(s.id); sitOutB[s.id] = snitt2(sitOutB); lastSitB[s.id] = app.runde;
            }
            endret2 = true;
          });
          if (endret2) {
            gruppeOppdatering = erKvalModus ? {
              kvalGruppeA: [...grpA], kvalGruppeB: [...grpB],
              kvalSitOutCountA: sitOutA, kvalLastSitOutRundeA: lastSitA,
              kvalSitOutCountB: sitOutB, kvalLastSitOutRundeB: lastSitB,
            } : {
              mixAbGruppeA: [...grpA], mixAbGruppeB: [...grpB],
              mixAbSitOutCountA: sitOutA, mixAbLastSitOutRundeA: lastSitA,
              mixAbSitOutCountB: sitOutB, mixAbLastSitOutRundeB: lastSitB,
            };
            if (erKvalModus) { app.kvalGruppeA = [...grpA]; app.kvalGruppeB = [...grpB]; }
            else             { app.mixAbGruppeA = [...grpA]; app.mixAbGruppeB = [...grpB]; }
          }
        }
      } catch (e2) {
        console.warn('[redigerBaner] gruppe-beregning feilet:', e2?.message ?? e2);
      }
    }

    batch.update(doc(db, SAM.TRENINGER, app.treningId), {
      baneOversikt:       _redigerBaner,
      sisteAktivitetDato: serverTimestamp(),
      ...(erMixEllerKval() ? { mixEkstraBane: ekstraBane5 } : {}),
      ...gruppeOppdatering,
    });

    await batch.commit();

    app.baneOversikt  = _redigerBaner;
    if (erMixEllerKval()) app.mixEkstraBane = ekstraBane5;
    kampStatusCache  = {};
    if (spillereEndret) _startKampLytter();
    _lukkRedigerModal();
    visBaner();
    visMelding('Banefordeling oppdatert ✓');

    // ── FIX: Registrer sitOutCount for nye spillere i vanlig Mix-modus ────────
    // Same problem som for Mix A/B og Opprykk, men for plain Mix:
    // nye spillere har sitOutCount = 0 og blir systematisk valgt til å hvile.
    // Løsning: sett til gjennomsnitt av eksisterende spillere i rotasjonen.
    if (erMix() && !erKval() && spillereEndret) {
      const gamleIds = new Set(
        JSON.parse(spillereSomFor).flatMap(b => b.ids ?? [])
      );
      try {
        const tRef  = doc(db, SAM.TRENINGER, app.treningId);
        const tSnap = await getDoc(tRef);
        if (tSnap.exists()) {
          const td      = tSnap.data();
          const sitOut  = { ...(td.mixSitOutCount     ?? {}) };
          const lastSit = { ...(td.mixLastSitOutRunde ?? {}) };

          const snittSitOut = () => {
            const verdier = Object.values(sitOut);
            if (!verdier.length) return 1;
            return Math.round(verdier.reduce((s, v) => s + v, 0) / verdier.length);
          };

          let endret = false;
          _redigerBaner.flatMap(b => b.spillere ?? []).forEach(s => {
            if (gamleIds.has(s.id)) return;
            if (!(s.id in sitOut)) {
              sitOut[s.id]  = snittSitOut();
              lastSit[s.id] = app.runde;
              endret = true;
            }
          });

          if (endret) {
            await updateDoc(tRef, {
              mixSitOutCount:     sitOut,
              mixLastSitOutRunde: lastSit,
            });
          }
        }
      } catch (statistikkFeil) {
        console.warn('[redigerBaner] Kunne ikke oppdatere mix sit-out statistikk:', statistikkFeil?.message ?? statistikkFeil);
      }
    }
  } catch (e) {
    console.error('[redigerBaner]', e);
    if (feilEl) feilEl.textContent = 'Lagring feilet: ' + (e?.message ?? e);
    if (lagreBtn) { lagreBtn.disabled = false; lagreBtn.textContent = '💾 Lagre ny banefordeling'; }
  }
};

// ════════════════════════════════════════════════════════
// ADMINISTRER DELTAKERE — modal for å legge til / fjerne spillere
// ════════════════════════════════════════════════════════

export function visDeltakerModal() {
  if (!app.treningId) return;
  window.krevAdmin('Administrer deltakere', 'Kun administrator kan endre deltakere.', _visModalInnhold);
}
window.visDeltakerModal = visDeltakerModal;

function _visModalInnhold() {
  const eksisterende = document.getElementById('modal-deltaker-admin');
  if (eksisterende) eksisterende.remove();

  const modal = document.createElement('div');
  modal.id = 'modal-deltaker-admin';
  modal.className = 'modal-bakgrunn';
  modal.style.cssText = 'display:flex';
  modal.onclick = e => { if (e.target === modal) modal.remove(); };

  modal.innerHTML = `
    <div class="modal" style="max-height:85vh;display:flex;flex-direction:column;border-radius:22px 22px 0 0">
      <div class="modal-tittel" style="flex-shrink:0">👥 Administrer deltakere</div>
      <div style="flex:1;overflow-y:auto;padding-bottom:8px" id="deltaker-modal-innhold"></div>
      <div style="flex-shrink:0;padding-top:8px">
        <button class="knapp knapp-omriss" style="width:100%" onclick="document.getElementById('modal-deltaker-admin').remove()">Lukk</button>
      </div>
    </div>`;

  document.body.appendChild(modal);
  _oppdaterDeltakerModalInnhold();
}

function _oppdaterDeltakerModalInnhold() {
  const el = document.getElementById('deltaker-modal-innhold');
  if (!el) return;

  const ekskl       = app.ekskluderteIds ?? new Set();
  const alleIBaner  = (app.baneOversikt ?? []).flatMap(b => b.spillere ?? []);
  const paVenteliste = app.venteliste ?? [];

  // Spillere som er aktivt i rotasjonen (bane eller venteliste, men ikke ekskludert)
  const idsIOkt = new Set([
    ...alleIBaner.map(s => s.id),
    ...paVenteliste.map(s => s.id),
  ]);
  // Utenfor = ikke på bane og ikke på venteliste (ekskluderte vises under bane-seksjonen)
  const utenfor = (app.spillere ?? []).filter(s => !idsIOkt.has(s.id));

  let html = '';

  // ── Aktive på baner ──────────────────────────────────
  if (alleIBaner.length > 0) {
    html += `<div class="seksjon-etikett" style="margin-top:4px">På bane nå</div>`;
    (app.baneOversikt ?? []).forEach(bane => {
      (bane.spillere ?? []).forEach(s => {
        const skalFjernes = ekskl.has(s.id);
        html += _deltakerRad(s, skalFjernes
          ? `<span style="color:var(--orange);font-size:13px">Tas ut etter runden</span>`
          : `<span style="color:var(--muted2);font-size:13px">Bane ${bane.baneNr}</span>`,
          skalFjernes
            ? `<button class="knapp knapp-omriss knapp-liten" style="font-size:13px;padding:5px 10px" onclick="_angre('${s.id}')">Angre</button>`
            : `<button class="knapp knapp-liten" style="background:rgba(220,38,38,.15);color:var(--red2);border:1px solid rgba(220,38,38,.3);font-size:13px;padding:5px 10px" onclick="_apneRedigerMedSpillerFjernet('${s.id}')">Ta ut nå</button>`
        );
      });
    });
  }

  // ── Venteliste ───────────────────────────────────────
  if (paVenteliste.length > 0) {
    html += `<div class="seksjon-etikett" style="margin-top:12px">Venteliste</div>`;
    paVenteliste.forEach(s => {
      const skalFjernes = ekskl.has(s.id);
      html += _deltakerRad(s,
        `<span style="color:var(--muted2);font-size:13px">Venteliste</span>`,
        `<button class="knapp knapp-liten" style="background:rgba(220,38,38,.15);color:var(--red2);border:1px solid rgba(220,38,38,.3);font-size:13px;padding:5px 10px" onclick="_fjernFraOkt('${s.id}')">Fjern</button>`
      );
    });
  }

  // ── Ikke med i økt ───────────────────────────────────
  if (utenfor.length > 0) {
    html += `<div class="seksjon-etikett" style="margin-top:12px">Ikke med — legg til</div>`;
    utenfor.forEach(s => {
      html += _deltakerRad(s,
        `<span style="color:var(--muted2);font-size:13px">⭐ ${s.rating ?? STARTRATING}</span>`,
        `<button class="knapp knapp-gronn knapp-liten" style="font-size:13px;padding:5px 10px" onclick="_apneRedigerMedSpillerLagtTil('${s.id}')">+ Legg til nå</button>`
      );
    });
  }

  // ── Legg til ny eller eksisterende spiller ──────────
  html += `<div class="seksjon-etikett" style="margin-top:12px">Legg til spiller</div>
  <div style="padding:8px 0">
    <div style="display:flex;gap:8px;margin-bottom:6px">
      <input id="deltaker-sok" type="text" placeholder="Søk på navn…"
        style="flex:1;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--navy3);color:var(--white);font-size:16px;font-family:inherit"
        oninput="_deltakerSok(this.value)" autocomplete="off"/>
    </div>
    <div id="deltaker-sok-resultat"></div>
    <div style="display:flex;gap:8px;margin-top:10px;align-items:center">
      <input id="deltaker-ny-navn" type="text" placeholder="Nytt navn (ikke registrert)"
        style="flex:1;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--navy3);color:var(--white);font-size:16px;font-family:inherit"
        autocomplete="off"/>
      <button class="knapp knapp-gronn" style="padding:10px 14px;font-size:15px;white-space:nowrap"
        onclick="_leggTilNySpillerIOkt()">+ Ny</button>
    </div>
  </div>`;

  el.innerHTML = html;

  // Fyll søkeresultat med utenfor-liste som standard
  _deltakerSok('');}

function _deltakerSok(q) {
  const el = document.getElementById('deltaker-sok-resultat');
  if (!el) return;
  const ekskl       = app.ekskluderteIds ?? new Set();
  const alleIBaner  = (app.baneOversikt ?? []).flatMap(b => b.spillere ?? []);
  const paVenteliste = app.venteliste ?? [];
  const idsIOkt = new Set([
    ...alleIBaner.map(s => s.id),
    ...paVenteliste.map(s => s.id),
  ]);
  const qLow = (q ?? '').toLowerCase().trim();
  const treff = (app.spillere ?? [])
    .filter(s => !idsIOkt.has(s.id))
    .filter(s => !qLow || (s.navn ?? '').toLowerCase().includes(qLow));

  if (!treff.length) {
    el.innerHTML = qLow
      ? `<div style="padding:6px 0;font-size:14px;color:var(--muted2)">Ingen treff — bruk «Ny»-feltet for å legge til.</div>`
      : `<div style="padding:6px 0;font-size:14px;color:var(--muted2)">Alle registrerte spillere er allerede med i økten.</div>`;
    return;
  }
  el.innerHTML = treff.map(s =>
    `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)">
      <span style="font-size:16px;color:var(--white)">${escHtml(s.navn ?? 'Ukjent')}</span>
      <button class="knapp knapp-gronn knapp-liten" style="font-size:13px;padding:5px 10px"
        onclick="_apneRedigerMedSpillerLagtTil('${s.id}')">+ Legg til nå</button>
    </div>`
  ).join('');
}
window._deltakerSok = _deltakerSok;

function _deltakerRad(s, subHTML, knappHTML) {
  const ini = (s.navn ?? '?').split(' ').map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?';
  return `<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--border)">
    <div style="width:36px;height:36px;border-radius:50%;background:rgba(96,165,250,.15);color:#60a5fa;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:600;flex-shrink:0">${escHtml(ini)}</div>
    <div style="flex:1;min-width:0">
      <div style="font-size:16px;font-weight:500;color:var(--white)">${escHtml(s.navn ?? 'Ukjent')}</div>
      ${subHTML}
    </div>
    ${knappHTML}
  </div>`;
}

window._leggTilIOkt = async function(spillerId) {
  await window.leggTilSpillerIOkt(spillerId);
  _oppdaterDeltakerModalInnhold();
};

window._fjernFraOkt = async function(spillerId) {
  await window.fjernSpillerFraOkt(spillerId);
  _oppdaterDeltakerModalInnhold();
};

window._angre = async function(spillerId) {
  app.ekskluderteIds?.delete(spillerId);
  const spiller = (app.spillere ?? []).find(s => s.id === spillerId);
  if (spiller) visMelding(`${spiller.navn} er tilbake i rotasjonen.`);
  // Lagre til Firestore
  if (db && app.treningId) {
    try {
      await updateDoc(doc(db, SAM.TRENINGER, app.treningId), {
        ekskluderteIds: [...(app.ekskluderteIds ?? new Set())],
      });
    } catch (e) { console.warn('[angre]', e?.message); }
  }
  _oppdaterDeltakerModalInnhold();
};

window._leggTilNySpillerIOkt = async function() {
  const inp  = document.getElementById('deltaker-ny-navn');
  const navn = (inp?.value ?? '').trim();
  if (!navn) { visMelding('Skriv inn et navn.', 'advarsel'); return; }
  if (navn.length > 50) { visMelding('Navnet er for langt.', 'advarsel'); return; }

  // Hent aktivKlubbId via window (satt av app.js)
  const klubbId = _getAktivKlubbId();
  if (!db || !klubbId) { visMelding('Ikke tilkoblet.', 'feil'); return; }

  try {
    const ref = await addDoc(collection(db, SAM.SPILLERE), {
      navn, rating: STARTRATING, klubbId, opprettetDato: serverTimestamp(),
    });
    // Legg til lokalt i app.spillere
    app.spillere.push({ id: ref.id, navn, rating: STARTRATING });
    if (inp) inp.value = '';
    // Åpne rediger-modal med ny spiller lagt til med en gang
    _apneRedigerMedSpillerLagtTil(ref.id);
  } catch (e) {
    visMelding('Feil ved opprettelse: ' + (e?.message ?? e), 'feil');
  }
};

// ════════════════════════════════════════════════════════
// 9. REDIGER MIX-KAMPER (admin) — alle runder
// ════════════════════════════════════════════════════════

let _mixRkAktivKampId  = null; // Firestore-ID for kampen som redigeres
let _mixRkMaksPoeng    = 15;   // maksPoeng for gjeldende kamp

/** Viser/skjuler «Rediger kamper»-knappen basert på modus og admin-status. */
export function oppdaterMixRedigerKnapp() {
  // Grid-knappene er fjernet — admin-meny håndterer visning ved åpning.
  // Denne funksjonen beholdes for bakoverkompatibilitet med app.js-kallene.
}
window.oppdaterMixRedigerKnapp = oppdaterMixRedigerKnapp;

/** Åpner modal med alle runder og kamper. */
export async function apneMixRedigerModal() {
  if (!db || !app.treningId) return;
  const modal = document.getElementById('modal-mix-rediger');
  const innhold = document.getElementById('mix-rediger-innhold');
  if (!modal || !innhold) return;

  innhold.innerHTML = '<div style="text-align:center;padding:24px;color:var(--muted2)">Laster kamper…</div>';
  modal.style.display = 'flex';

  try {
    const alleKamper = await _hentAlleOktKamper();

    // Grupper per runde
    const perRunde = {};
    alleKamper.forEach(k => {
      const r = k.rundeNr ?? 1;
      if (!perRunde[r]) perRunde[r] = [];
      perRunde[r].push(k);
    });

    const runder = Object.keys(perRunde).map(Number).sort((a, b) => b - a); // nyeste først

    if (!runder.length) {
      innhold.innerHTML = '<div style="text-align:center;padding:24px;color:var(--muted2)">Ingen kamper funnet.</div>';
      return;
    }

    innhold.innerHTML = runder.map(r => {
      const kamper = perRunde[r].sort((a, b) =>
        (a.baneNr ?? '').localeCompare(b.baneNr ?? '')
      );
      const erGjeldende = r === app.runde;
      const id = `mrunde-${r}`;

      const kamperHTML = kamper.map(k => {
        const baneNr  = k.baneNr?.replace('bane', '') ?? '?';
        const l1Navn  = lagNavnFraKamp(k, 1);
        const l2Navn  = lagNavnFraKamp(k, 2);
        const ferdig  = k.ferdig && k.lag1Poeng != null;
        const poengTekst = ferdig ? `${k.lag1Poeng} – ${k.lag2Poeng}` : 'Ikke registrert';
        const poengFarge = ferdig ? 'var(--green2)' : 'var(--muted)';

        return `<div style="padding:10px 14px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:12px">
          <div style="font-family:'Bebas Neue',cursive;font-size:22px;color:var(--accent);flex-shrink:0;width:22px">${baneNr}</div>
          <div style="flex:1;min-width:0">
            <div style="font-size:14px;color:var(--white);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(l1Navn)}</div>
            <div style="font-size:11px;color:var(--muted);margin:1px 0">vs</div>
            <div style="font-size:14px;color:var(--white);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(l2Navn)}</div>
          </div>
          <div style="font-family:'DM Mono',monospace;font-size:16px;font-weight:600;color:${poengFarge};flex-shrink:0">${poengTekst}</div>
          <button onclick="apneMixRedigerKamp('${k.id}')"
            style="flex-shrink:0;background:var(--navy3);border:1px solid var(--border2);border-radius:8px;color:var(--muted2);padding:6px 10px;font-size:13px;cursor:pointer">
            ✏️
          </button>
        </div>`;
      }).join('');

      return `<div style="background:var(--navy2);border:1px solid var(--border);border-radius:12px;overflow:hidden;margin-bottom:10px">
        <div onclick="_mixRedigertoggle('${id}',this)"
          style="display:flex;align-items:center;gap:10px;padding:11px 14px;cursor:pointer;user-select:none;background:rgba(255,255,255,.02)">
          <div style="font-family:'Bebas Neue',cursive;font-size:18px;color:var(--accent2)">
            Kamp ${r}${erGjeldende ? ' <span style="font-size:12px;color:var(--green2)">● Pågår</span>' : ''}
          </div>
          <div style="flex:1;font-size:13px;color:var(--muted2)">${kamper.length} kamp${kamper.length > 1 ? 'er' : ''}</div>
          <div id="${id}-chev" style="color:var(--muted2);font-size:12px;transition:transform .2s">▼</div>
        </div>
        <div id="${id}" style="display:none">${kamperHTML}</div>
      </div>`;
    }).join('');

  } catch (e) {
    innhold.innerHTML = `<div style="text-align:center;padding:24px;color:var(--red2)">Feil: ${escHtml(e?.message ?? String(e))}</div>`;
  }
}
window.apneMixRedigerModal = apneMixRedigerModal;

window._mixRedigertoggle = function(id, hdr) {
  const el   = document.getElementById(id);
  const chev = document.getElementById(id + '-chev');
  if (!el) return;
  const synlig = el.style.display === 'block';
  el.style.display = synlig ? 'none' : 'block';
  if (chev) chev.style.transform = synlig ? '' : 'rotate(180deg)';
};

export function lukkMixRedigerModal() {
  const modal = document.getElementById('modal-mix-rediger');
  if (modal) modal.style.display = 'none';
}
window.lukkMixRedigerModal = lukkMixRedigerModal;

/** Åpner rediger-kamp-modal for én spesifikk kamp. */
export async function apneMixRedigerKamp(kampId) {
  if (!db || !kampId) return;

  try {
    // Hent kun den ene kampen (1 lesing) — eller fra lytteren (0 lesinger) —
    // i stedet for å lese alle øktens kamper for å finne én.
    let kamp = getAlleOktKamper()?.find(k => k.id === kampId) ?? null;
    if (!kamp) {
      const snap = await getDoc(doc(db, SAM.KAMPER, kampId));
      if (snap.exists()) kamp = { id: snap.id, ...snap.data() };
    }
    if (!kamp || kamp.treningId !== app.treningId) { visMelding('Fant ikke kampen.', 'feil'); return; }

    _mixRkAktivKampId = kampId;
    _mixRkMaksPoeng   = kamp.maksPoeng ?? app.poengPerKamp ?? 15;

    const baneNr = kamp.baneNr?.replace('bane', '') ?? '?';
    const l1Navn = lagNavnFraKamp(kamp, 1);
    const l2Navn = lagNavnFraKamp(kamp, 2);

    document.getElementById('mix-rk-tittel').textContent    = `Rediger kamp — Bane ${baneNr}`;
    document.getElementById('mix-rk-lag1-navn').textContent = l1Navn;
    document.getElementById('mix-rk-lag2-navn').textContent = l2Navn;

    // Sett picker-boksene til gjeldende verdi eller –
    const pvb1 = document.getElementById('mix-rk-pvb-l1');
    const pvb2 = document.getElementById('mix-rk-pvb-l2');
    if (pvb1) pvb1.textContent = kamp.ferdig && kamp.lag1Poeng != null ? kamp.lag1Poeng : '–';
    if (pvb2) pvb2.textContent = kamp.ferdig && kamp.lag2Poeng != null ? kamp.lag2Poeng : '–';

    // Lukk eventuelle åpne pickere
    ['l1','l2'].forEach(lag => {
      const pp = document.getElementById(`mix-rk-pp-${lag}`);
      const pvb = document.getElementById(`mix-rk-pvb-${lag}`);
      if (pp)  pp.style.display = 'none';
      if (pvb) pvb.classList.remove('aktiv');
    });

    document.getElementById('mix-rk-feil').textContent = '';

    // Aktiver Lagre-knapp kun om begge verdier er satt
    const l1Ok = kamp.ferdig && kamp.lag1Poeng != null;
    const l2Ok = kamp.ferdig && kamp.lag2Poeng != null;
    document.getElementById('mix-rk-lagre').disabled = !(l1Ok && l2Ok);

    _byggPickerCSS();
    document.getElementById('modal-mix-rediger-kamp').style.display = 'flex';
  } catch (e) {
    visMelding('Feil ved lasting av kamp: ' + (e?.message ?? e), 'feil');
  }
}
window.apneMixRedigerKamp = apneMixRedigerKamp;

/** Åpner/lukker picker for ett lag i rediger-kamp-modalen. */
window._apneMixRkPicker = function(lag) {
  _byggPickerCSS();
  const annetLag = lag === 'l1' ? 'l2' : 'l1';

  // Lukk alltid den andre pickeren
  const annetPp  = document.getElementById(`mix-rk-pp-${annetLag}`);
  const annetPvb = document.getElementById(`mix-rk-pvb-${annetLag}`);
  if (annetPp)  annetPp.style.display = 'none';
  if (annetPvb) annetPvb.classList.remove('aktiv');

  const pp  = document.getElementById(`mix-rk-pp-${lag}`);
  const pvb = document.getElementById(`mix-rk-pvb-${lag}`);
  if (!pp || !pvb) return;

  const erApen = pp.style.display !== 'none';
  if (erApen) {
    pp.style.display = 'none';
    pvb.classList.remove('aktiv');
    return;
  }

  // Bygg picker-grid
  const gjeldende = parseInt(pvb.textContent);
  pp.innerHTML = '';
  for (let n = 0; n <= _mixRkMaksPoeng; n++) {
    const el = document.createElement('div');
    el.className = 'poeng-picker-tall' + (n === gjeldende ? ' valgt' : '');
    el.textContent = n;
    el.onclick = (e) => { e.stopPropagation(); _velgPoengRk(lag, n); };
    pp.appendChild(el);
  }

  pp.style.display = 'grid';
  pvb.classList.add('aktiv');
};

/** Velger poeng for ett lag i rediger-modal og autofyller motstanderen. */
function _velgPoengRk(lag, verdi) {
  const annetLag   = lag === 'l1' ? 'l2' : 'l1';
  const pvb        = document.getElementById(`mix-rk-pvb-${lag}`);
  const pp         = document.getElementById(`mix-rk-pp-${lag}`);
  const annetPvb   = document.getElementById(`mix-rk-pvb-${annetLag}`);
  const annetPp    = document.getElementById(`mix-rk-pp-${annetLag}`);
  const maks       = _mixRkMaksPoeng;
  const annetVerdi = maks - verdi;

  if (pvb) pvb.textContent = verdi;

  // Marker valgt tall
  pp?.querySelectorAll('.poeng-picker-tall').forEach(el => {
    el.classList.toggle('valgt', parseInt(el.textContent) === verdi);
  });

  // Autofyll motstanderen
  if (annetPvb) annetPvb.textContent = annetVerdi;
  annetPp?.querySelectorAll('.poeng-picker-tall').forEach(el => {
    el.classList.toggle('valgt', parseInt(el.textContent) === annetVerdi);
  });

  // Lukk picker etter kort forsinkelse
  setTimeout(() => {
    if (pp)  pp.style.display = 'none';
    if (pvb) pvb.classList.remove('aktiv');
  }, 250);

  mixRkValider();
}

/** Validerer at begge lag har gyldige poeng i rediger-modal. */
export function mixRkValider() {
  const l1  = parseInt(document.getElementById('mix-rk-pvb-l1')?.textContent);
  const l2  = parseInt(document.getElementById('mix-rk-pvb-l2')?.textContent);
  const btn  = document.getElementById('mix-rk-lagre');
  const feil = document.getElementById('mix-rk-feil');
  const maks = _mixRkMaksPoeng;

  if (isNaN(l1) || isNaN(l2)) {
    if (feil) feil.textContent = '';
    if (btn)  btn.disabled = true;
    return;
  }
  if (l1 + l2 !== maks) {
    if (feil) feil.textContent = `${l1} + ${l2} = ${l1 + l2} — skal være ${maks}`;
    if (btn)  btn.disabled = true;
    return;
  }
  if (feil) feil.textContent = '';
  if (btn)  btn.disabled = false;
}
window.mixRkValider = mixRkValider;

/** Lagrer korrigert score til Firestore. */
export async function lagreMixRedigerKamp() {
  if (!db || !_mixRkAktivKampId) return;
  const l1  = parseInt(document.getElementById('mix-rk-pvb-l1')?.textContent);
  const l2  = parseInt(document.getElementById('mix-rk-pvb-l2')?.textContent);
  if (isNaN(l1) || isNaN(l2) || l1 + l2 !== _mixRkMaksPoeng) return;

  const btn = document.getElementById('mix-rk-lagre');
  if (btn) { btn.disabled = true; btn.textContent = 'Lagrer…'; }

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, SAM.KAMPER, _mixRkAktivKampId), {
      lag1Poeng: l1, lag2Poeng: l2, ferdig: true,
    });
    await batch.commit();

    visMelding('Kamp oppdatert ✓');
    lukkMixRedigerKampModal();
    await apneMixRedigerModal();
  } catch (e) {
    visMelding('Lagring feilet: ' + (e?.message ?? e), 'feil');
    if (btn) { btn.disabled = false; btn.textContent = 'Lagre'; }
  }
}
window.lagreMixRedigerKamp = lagreMixRedigerKamp;

export function lukkMixRedigerKampModal() {
  const modal = document.getElementById('modal-mix-rediger-kamp');
  if (modal) modal.style.display = 'none';
  _mixRkAktivKampId = null;
  const btn = document.getElementById('mix-rk-lagre');
  if (btn) { btn.disabled = false; btn.textContent = 'Lagre'; }
}
window.lukkMixRedigerKampModal = lukkMixRedigerKampModal;

/** Lager lesbar lagnavn-streng fra et kamp-dokument. */
function lagNavnFraKamp(kamp, lag) {
  if (lag === 1) {
    const s1 = kamp.lag1_s1_navn ?? '?';
    const s2 = kamp.lag1_s2_navn ? ` + ${kamp.lag1_s2_navn}` : '';
    return s1 + s2;
  }
  const s1 = kamp.lag2_s1_navn ?? '?';
  const s2 = kamp.lag2_s2_navn ? ` + ${kamp.lag2_s2_navn}` : '';
  return s1 + s2;
}

// ════════════════════════════════════════════════════════
// KVELDSTURNERING — SLUTTFASE MODAL
// Viser forhåndsvisning av tabell og omgruppering.
// Admin kan velge hvem som får ekstra spiller ved oddetall.
// ════════════════════════════════════════════════════════
let _sluttfaseEkstra = 'topp';

export async function visSluttfaseModal() {
  if (!db || !app.treningId) return;
  _sluttfaseEkstra = 'topp';

  const modal = document.getElementById('modal-sluttfase');
  const forhandsvis = document.getElementById('sluttfase-tabell-forhandsvisning');
  const oddetallValg = document.getElementById('sluttfase-oddetall-valg');
  if (!modal || !forhandsvis) return;

  forhandsvis.innerHTML = '<div style="color:var(--muted2);font-size:14px">Laster tabell…</div>';
  if (oddetallValg) oddetallValg.style.display = 'none';
  modal.style.display = 'flex';

  try {
    const kamper = await _hentAlleOktKamper();

    const poengMap = {};
    const kampTeller = {};
    kamper.filter(k => k.ferdig && k.lag1Poeng != null).forEach(k => {
      const leggTil = (id, p) => {
        poengMap[id]   = (poengMap[id]   ?? 0) + p;
        kampTeller[id] = (kampTeller[id] ?? 0) + 1;
      };
      if (k.lag1_s1) leggTil(k.lag1_s1, k.lag1Poeng);
      if (k.lag1_s2) leggTil(k.lag1_s2, k.lag1Poeng);
      if (k.lag2_s1) leggTil(k.lag2_s1, k.lag2Poeng);
      if (k.lag2_s2) leggTil(k.lag2_s2, k.lag2Poeng);
    });

    const ekskl = app.ekskluderteIds ?? new Set();
    const alle = [
      ...(app.baneOversikt ?? []).flatMap(b => b.spillere ?? []),
      ...(app.venteliste   ?? []),
    ].filter(s => !ekskl.has(s.id));
    const unik = [...new Map(alle.map(s => [s.id, s])).values()];

    // Per-gruppe sortering
    const gruppeAIds = new Set(app.kvalGruppeA ?? []);
    const gruppeBIds = new Set(app.kvalGruppeB ?? []);

    // Nye spillere tildeles gruppen med færrest spillere
    unik.forEach(s => {
      if (!gruppeAIds.has(s.id) && !gruppeBIds.has(s.id)) {
        if (gruppeAIds.size <= gruppeBIds.size) gruppeAIds.add(s.id);
        else gruppeBIds.add(s.id);
      }
    });

    const sorter = liste => [...liste].sort((a, b) => {
      const pA = poengMap[a.id] ?? 0; const pB = poengMap[b.id] ?? 0;
      if (pB !== pA) return pB - pA;
      return (kampTeller[b.id] ?? 0) - (kampTeller[a.id] ?? 0);
    });

    const sortertA = sorter(unik.filter(s => gruppeAIds.has(s.id)));
    const sortertB = sorter(unik.filter(s => gruppeBIds.has(s.id)));

    const halvA  = Math.floor(sortertA.length / 2);
    const halvB  = Math.floor(sortertB.length / 2);
    const oddeA  = sortertA.length % 2 !== 0;
    const oddeB  = sortertB.length % 2 !== 0;
    const erOdde = oddeA || oddeB;

    if (oddetallValg) oddetallValg.style.display = erOdde ? 'block' : 'none';

    const oppdaterVisning = () => {
      const ekstra = _sluttfaseEkstra === 'topp';
      const toppA  = sortertA.slice(0, halvA + (oddeA && ekstra ? 1 : 0));
      const bunnA  = sortertA.slice(toppA.length);
      const toppB  = sortertB.slice(0, halvB + (oddeB && ekstra ? 1 : 0));
      const bunnB  = sortertB.slice(toppB.length);

      const lagSeksjon = (tittel, farge, liste, gruppe) =>
        `<div style="font-size:12px;font-weight:600;color:${farge};margin:8px 0 4px;text-transform:uppercase;letter-spacing:1px">${tittel}</div>` +
        liste.map((s, i) => {
          const erTopp = gruppe === 'topp';
          const merke  = erTopp ? '🏅' : '🤝';
          const poeng  = poengMap[s.id] ?? 0;
          return `<div style="display:flex;align-items:center;gap:10px;padding:5px 0;border-bottom:1px solid var(--border);font-size:14px">
            <div style="font-family:'DM Mono',monospace;color:var(--muted);width:20px;text-align:center">${i + 1}</div>
            <div style="flex:1;color:var(--white)">${escHtml(s.navn ?? '?')}</div>
            <div style="font-family:'DM Mono',monospace;color:var(--yellow);min-width:32px;text-align:right">${poeng}</div>
            <div style="font-size:16px">${merke}</div>
          </div>`;
        }).join('');

      forhandsvis.innerHTML =
        lagSeksjon('Gruppe A — rykker opp', 'var(--green2)', toppA, 'topp') +
        lagSeksjon('Gruppe A — rykker ned', 'var(--muted2)', bunnA, 'bunn') +
        lagSeksjon('Gruppe B — rykker opp', 'var(--accent2)', toppB, 'topp') +
        lagSeksjon('Gruppe B — rykker ned', 'var(--muted2)', bunnB, 'bunn') +
        `<div style="margin-top:8px;font-size:12px;color:var(--muted2)">🏅 Opprykksgruppe · 🤝 Nedrykkgruppe</div>`;
    };

    oppdaterVisning();
    window._sluttfaseOppdaterVisning = oppdaterVisning;
  } catch (e) {
    forhandsvis.innerHTML = `<div style="color:var(--red2);font-size:14px">Feil: ${escHtml(e?.message ?? String(e))}</div>`;
  }
}
window.visSluttfaseModal = visSluttfaseModal;

export function lukkSluttfaseModal() {
  const modal = document.getElementById('modal-sluttfase');
  if (modal) modal.style.display = 'none';
}
window.lukkSluttfaseModal = lukkSluttfaseModal;

export function settSluttfaseEkstra(val) {
  _sluttfaseEkstra = val;
  document.getElementById('sluttfase-ekstra-topp')?.classList.toggle('modus-aktiv', val === 'topp');
  document.getElementById('sluttfase-ekstra-bunn')?.classList.toggle('modus-aktiv', val === 'bunn');
  if (typeof window._sluttfaseOppdaterVisning === 'function') window._sluttfaseOppdaterVisning();
}
window.settSluttfaseEkstra = settSluttfaseEkstra;

export async function bekreftSluttfase() {
  lukkSluttfaseModal();
  if (typeof window.triggerSluttfase === 'function') {
    await window.triggerSluttfase(_sluttfaseEkstra);
  }
}
window.bekreftSluttfase = bekreftSluttfase;

// ════════════════════════════════════════════════════════
// AVSLUTT RUNDE NÅ (admin, kun konkurransemodus)
// ────────────────────────────────────────────────────────
// Lar admin avslutte runden selv om noen baner ikke er ferdige.
//  • Kamper som pågår registreres med stillingen slik den er
//    (ferdig:true, avbrutt:true) og teller både i baneplasseringen
//    og i ratingen — akkurat som en vanlig kamp.
//  • Kamper uten stilling (eller 0–0) droppes (avbrutt:true, ferdig:false)
//    og teller ingen steder.
// Deretter vises runderesultatet, og admin går videre som vanlig.
// ════════════════════════════════════════════════════════

/** true når kampen allerede er ferdig i gjeldende scoringsformat. */
function _erKampFerdig(k) {
  if (!k) return false;
  if (k.avbrutt === true) return true;
  return app.scoringsFormat === 'best_of_3' ? k.bekreftet === true : k.ferdig === true;
}

/** Bygger listen over uferdige kamper i gjeldende runde. */
function _hentUferdigeKamper() {
  const erB3 = app.scoringsFormat === 'best_of_3';
  const liste = [];
  (app.baneOversikt ?? []).forEach(bane => {
    const s = bane.spillere ?? [];
    const erSingel = erSingelBane(bane);
    if (!erSingel && s.length < 4) return;
    const parter = hentParter(bane, false, app.er6SpillerFormat);
    parter.forEach(par => {
      const k = kampStatusCache[`bane${bane.baneNr}_${par.nr}`];
      if (_erKampFerdig(k)) return;
      const navn = (idx) => s[idx]?.navn ?? '?';
      const lag1 = erSingel ? navn(0) : `${navn(par.lag1[0])} + ${navn(par.lag1[1])}`;
      const lag2 = erSingel ? navn(1) : `${navn(par.lag2[0])} + ${navn(par.lag2[1])}`;
      // Best av 3: forhåndsutfyll med games-stillingen som er autolagret
      let forslag = null;
      if (erB3 && k?.games?.length) {
        let g1 = 0, g2 = 0;
        k.games.filter(Boolean).forEach(g => { if (g.l1 > g.l2) g1++; else if (g.l2 > g.l1) g2++; });
        forslag = { l1: g1, l2: g2 };
      }
      liste.push({
        baneNr:   bane.baneNr,
        kampNr:   par.nr,
        lag1, lag2,
        maks:     erB3 ? 2 : (bane.maksPoeng ?? app.poengPerKamp ?? 15),
        harHviler: !erSingel && par.hviler != null && !!s[par.hviler],
        games:    erB3 ? (k?.games ?? []).filter(Boolean) : [],
        forslag,
      });
    });
  });
  return liste;
}

function _hentEllerLagAvsluttRundeModal() {
  let modal = document.getElementById('modal-avslutt-runde');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'modal-avslutt-runde';
  modal.className = 'modal-bakgrunn';
  modal.style.display = 'none';
  modal.onclick = e => { if (e.target === modal) lukkAvsluttRundeModal(); };
  modal.innerHTML = `
    <div class="modal" style="border-radius:22px 22px 0 0;max-height:90vh;overflow-y:auto;padding-bottom:calc(24px + var(--safe-bottom))">
      <div class="modal-tittel">⏱ Avslutt runde nå</div>
      <div id="avslutt-runde-info" style="font-size:15px;color:var(--muted2);line-height:1.5;margin-bottom:14px"></div>
      <div id="avslutt-runde-innhold"></div>
      <div id="avslutt-runde-feil" style="color:var(--red2);font-size:14px;min-height:18px;margin:6px 0 10px;text-align:center"></div>
      <div class="modal-knapper">
        <button class="knapp knapp-omriss" style="flex:1" onclick="lukkAvsluttRundeModal()">Avbryt</button>
        <button class="knapp knapp-fare" id="avslutt-runde-bekreft" style="flex:2;font-family:'Bebas Neue',cursive;font-size:21px;letter-spacing:1px" onclick="bekreftAvsluttRunde()">AVSLUTT RUNDE →</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  return modal;
}

export function apneAvsluttRundeModal() {
  if (!app.treningId) return;
  if (erMixEllerKval()) {
    visMelding('«Avslutt runde nå» er kun tilgjengelig i konkurransemodus.', 'advarsel');
    return;
  }
  const vis = () => {
    const uferdige = _hentUferdigeKamper();
    if (!uferdige.length) {
      visMelding('Alle kamper i runden er allerede ferdige.');
      return;
    }
    const erB3  = app.scoringsFormat === 'best_of_3';
    const modal = _hentEllerLagAvsluttRundeModal();
    modal.dataset.runde = String(app.runde);

    document.getElementById('avslutt-runde-info').innerHTML = erB3
      ? `Fyll inn <strong style="color:var(--white)">vunne games</strong> for kamper som pågår. Gamet som spilles nå gis til laget som leder.
         Tomt eller 0–0 = kampen droppes. Resultatene teller i plassering <strong style="color:var(--white)">og rating</strong>.`
      : `Fyll inn <strong style="color:var(--white)">stillingen</strong> for kamper som pågår.
         Tomt eller 0–0 = kampen droppes. Resultatene teller i plassering <strong style="color:var(--white)">og rating</strong> — likt teller som uavgjort.`;

    const velger = (id, maks, verdi) => `<select id="${id}" class="sammenlign-velger" style="width:76px;text-align:center;padding:9px 8px;font-size:17px">
        <option value="">–</option>
        ${Array.from({ length: maks + 1 }, (_, n) => `<option value="${n}" ${verdi === n ? 'selected' : ''}>${n}</option>`).join('')}
      </select>`;

    let html = '';
    let forrigeBane = null;
    uferdige.forEach((u, idx) => {
      if (u.baneNr !== forrigeBane) {
        html += `<div style="font-size:13px;text-transform:uppercase;letter-spacing:1.5px;color:var(--accent2);font-weight:600;margin:12px 0 6px">Bane ${u.baneNr}</div>`;
        forrigeBane = u.baneNr;
      }
      const gamesTekst = u.games.length
        ? `<div style="font-size:12px;color:var(--muted2);margin-top:2px">Games: ${u.games.map(g => `${g.l1}-${g.l2}`).join(', ')}</div>`
        : '';
      html += `<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--navy3);border:1px solid var(--border);border-radius:10px;margin-bottom:6px">
        <div style="flex:1;min-width:0">
          <div style="font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:1px">K${u.kampNr}${erB3 ? ' · games' : ` · til ${u.maks}`}</div>
          <div style="font-size:15px;color:var(--white);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(u.lag1)}</div>
          <div style="font-size:15px;color:var(--white);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(u.lag2)}</div>
          ${gamesTekst}
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;flex-shrink:0">
          ${velger(`ar-${idx}-l1`, u.maks, u.forslag?.l1 ?? null)}
          ${velger(`ar-${idx}-l2`, u.maks, u.forslag?.l2 ?? null)}
        </div>
      </div>`;
    });
    document.getElementById('avslutt-runde-innhold').innerHTML = html;
    document.getElementById('avslutt-runde-feil').textContent = '';
    const knapp = document.getElementById('avslutt-runde-bekreft');
    if (knapp) { knapp.disabled = false; knapp.textContent = 'AVSLUTT RUNDE →'; }
    modal._uferdige = uferdige;
    modal.style.display = 'flex';
  };
  if (typeof window.krevAdmin === 'function') {
    window.krevAdmin('Avslutt runde', 'Kun administrator kan avslutte runden før alle baner er ferdige.', vis);
  } else {
    vis();
  }
}
window.apneAvsluttRundeModal = apneAvsluttRundeModal;

/** Venter (maks `maksMs`) til kampStatusCache viser at alle skrevne kamper er avbrutt. */
async function _ventPaaKampLytter(skrevne, maksMs) {
  const start = Date.now();
  const erMottatt = () => skrevne.every(({ nokkel, droppes }) => {
    const k = kampStatusCache[nokkel];
    return k?.avbrutt === true && (droppes || k?.ferdig === true);
  });
  while (!erMottatt() && Date.now() - start < maksMs) {
    await new Promise(r => setTimeout(r, 150));
  }
}

export function lukkAvsluttRundeModal() {
  const modal = document.getElementById('modal-avslutt-runde');
  if (modal) modal.style.display = 'none';
}
window.lukkAvsluttRundeModal = lukkAvsluttRundeModal;

export async function bekreftAvsluttRunde() {
  const modal  = document.getElementById('modal-avslutt-runde');
  const feilEl = document.getElementById('avslutt-runde-feil');
  const knapp  = document.getElementById('avslutt-runde-bekreft');
  const uferdige = modal?._uferdige ?? [];
  if (!db || !app.treningId || !modal) return;

  const runde = Number(modal.dataset.runde);
  if (runde !== app.runde) {
    lukkAvsluttRundeModal();
    visMelding('Runden er allerede avsluttet.', 'advarsel');
    return;
  }

  // ── Les og valider inndata ─────────────────────────────
  const erB3 = app.scoringsFormat === 'best_of_3';
  const valg = [];
  for (let idx = 0; idx < uferdige.length; idx++) {
    const u  = uferdige[idx];
    const v1 = document.getElementById(`ar-${idx}-l1`)?.value ?? '';
    const v2 = document.getElementById(`ar-${idx}-l2`)?.value ?? '';
    const navn = `Bane ${u.baneNr} K${u.kampNr}`;
    if (v1 === '' && v2 === '') { valg.push({ ...u, droppes: true }); continue; }
    if (v1 === '' || v2 === '') { feilEl.textContent = `${navn}: fyll inn begge eller ingen.`; return; }
    const l1 = parseInt(v1, 10), l2 = parseInt(v2, 10);
    if (l1 === 0 && l2 === 0) { valg.push({ ...u, droppes: true }); continue; }
    if (erB3) {
      if (l1 > 2 || l2 > 2 || (l1 === 2 && l2 === 2)) { feilEl.textContent = `${navn}: ugyldig games-stilling.`; return; }
    } else if (l1 + l2 > u.maks) {
      feilEl.textContent = `${navn}: ${l1} + ${l2} er mer enn ${u.maks} poeng.`; return;
    }
    valg.push({ ...u, droppes: false, l1, l2 });
  }
  feilEl.textContent = '';
  if (knapp) { knapp.disabled = true; knapp.textContent = 'Lagrer…'; }

  try {
    // Hent kamp-IDer for runden ferskt (cachen kan mangle ID for kamper som
    // ikke er rørt ennå).
    const snap = await getDocs(query(
      collection(db, SAM.KAMPER),
      where('treningId', '==', app.treningId),
      where('rundeNr',   '==', runde),
    ));
    const idMap = {};
    snap.docs.forEach(d => { const k = d.data(); idMap[`${k.baneNr}_${k.kampNr}`] = d.id; });

    let hoppetOver = 0;
    let skrevne = [];   // [{ nokkel, droppes }] — kamper som faktisk ble oppdatert
    await runTransaction(db, async (tx) => {
      skrevne = [];     // transaksjonen kan kjøres flere ganger — nullstill
      const tRef  = doc(db, SAM.TRENINGER, app.treningId);
      const tSnap = await tx.get(tRef);
      if (!tSnap.exists()) throw new Error('Økt ikke funnet.');
      const t = tSnap.data();
      if (t.status !== 'aktiv')        throw new Error('Økten er allerede avsluttet.');
      if (t.gjeldendRunde !== runde)   throw new Error('Runden er allerede avsluttet av en annen bruker.');
      const laastMs = t.laastTid?.toMillis?.() ?? 0;
      if (t.laast === true && laastMs > 0 && Date.now() - laastMs < 90 * 1000) {
        throw new Error('En annen bruker jobber akkurat nå. Vent litt og prøv igjen.');
      }

      const refs = valg.map(v => {
        const id = idMap[`bane${v.baneNr}_${v.kampNr}`];
        return id ? doc(db, SAM.KAMPER, id) : null;
      });
      // Alle lesinger før skrivinger (krav i Firestore-transaksjoner)
      const kampSnaps = await Promise.all(refs.map(r => r ? tx.get(r) : Promise.resolve(null)));

      valg.forEach((v, i) => {
        const ks = kampSnaps[i];
        if (!ks?.exists()) { hoppetOver++; return; }
        // Kampen ble fullført på en annen enhet i mellomtiden — ikke overskriv
        if (_erKampFerdig(ks.data())) { hoppetOver++; return; }
        skrevne.push({ nokkel: `bane${v.baneNr}_${v.kampNr}`, droppes: v.droppes });
        if (v.droppes) {
          tx.update(refs[i], { avbrutt: true });
          return;
        }
        const oppdatering = {
          lag1Poeng: v.l1,
          lag2Poeng: v.l2,
          ferdig:    true,
          avbrutt:   true,
          dato:      serverTimestamp(),
        };
        if (erB3) oppdatering.bekreftet = true;
        else if (v.harHviler) oppdatering.hvilerPoeng = Math.ceil((v.l1 + v.l2) / 2);
        tx.update(refs[i], oppdatering);
      });
    });

    // Vent til kamp-lytteren har mottatt de nye dataene (transaksjoner
    // oppdaterer ikke den lokale cachen før serveren bekrefter). Ellers kan
    // runderesultatet — og opp/ned til neste runde — beregnes uten de
    // avbrutte kampene. Tilskuere får samme data før adminSkjerm endres.
    await _ventPaaKampLytter(skrevne, 4000);

    lukkAvsluttRundeModal();
    window.b3LukkModal?.();
    visMelding(hoppetOver
      ? `Runden er avsluttet (${hoppetOver} kamp${hoppetOver === 1 ? '' : 'er'} var allerede ferdig).`
      : 'Runden er avsluttet.');
    // Resultatet hentes direkte fra Firestore (ikke fra lytteren) for sikkerhets skyld
    await window.visRundeResultat?.({ fersk: true });
  } catch (e) {
    console.error('[bekreftAvsluttRunde]', e);
    feilEl.textContent = e?.message ?? 'Lagring feilet.';
  } finally {
    if (knapp) { knapp.disabled = false; knapp.textContent = 'AVSLUTT RUNDE →'; }
  }
}
window.bekreftAvsluttRunde = bekreftAvsluttRunde;
