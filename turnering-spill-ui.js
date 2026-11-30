// ════════════════════════════════════════════════════════
// turnering-spill-ui.js — Live-turneringsvisning
// Puljeskjerm, bracket, resultat-modal og sluttresultat.
// Ingen oppsett-logikk — det bor i turnering-ui.js.
//
// Avhengigheter fra turnering-ui.js løses via eksporterte
// hjelpefunksjoner: getAktivTurneringId(), navigerTurnering()
// og krevAdminTurnering().
// ════════════════════════════════════════════════════════

import { escHtml, visMelding } from './ui.js';
import { app } from './state.js';
import {
  T_STATUS,
  STANDARD_KAMPFORMAT,
  hentFormatForRunde,
  hentTurnering,
  registrerPuljeresultat,
  lagreLagspillFremgang,
  registrerWalkover,
  registrerSluttspillWalkover,
  flyttLag,
  beregnPuljetabell,
  kvalifiserTilSluttspill,
  startSluttspill,
  registrerSluttspillResultat,
  oppdaterKampformat,
  nullstillNedstrømsKamper,
  beregnEndeligRangering,
  beregnFremgang,
  avsluttTurnering,
  validerResultat,
  beregnBestOf3,
  nullstillSluttspill,
  beregnLagspill,
  validerLagspillDelspill,
  genererLagspillDelspill,
  erMixedByttet,
} from './turnering.js';
import {
  getAktivTurneringId,
  navigerTurnering,
  krevAdminTurnering,
} from './turnering-ui.js';

// ════════════════════════════════════════════════════════
// PULJESKJERM — tabeller og kampregistrering
// ════════════════════════════════════════════════════════
export async function visPulje(turnering) {
  const t = turnering ?? await hentTurnering(getAktivTurneringId());
  app.aktivTurnering = t;

  document.getElementById('pulje-turnering-navn').textContent = t.navn;

  const fremgang = beregnFremgang(t.puljer);
  const fp = document.getElementById('pulje-fremgang');
  if (fp) {
    fp.innerHTML = `
      <div class="fremgang-bar-wrap">
        <div class="fremgang-bar-spor">
          <div class="fremgang-bar-fyll" style="width:${fremgang.prosent}%"></div>
        </div>
        <div class="fremgang-bar-tekst">${fremgang.ferdig}/${fremgang.totalt} kamper</div>
      </div>`;
  }

  const lagMap = Object.fromEntries(t.lag.map(l => [l.id, l]));
  const innhold = document.getElementById('pulje-innhold');
  if (!innhold) return;

  innhold.innerHTML = (t.puljer ?? []).map(p => {
    const tabell = beregnPuljetabell(p, t.lag);
    const format = t.konfig?.spillformat === 'lagspill'
      ? (t.konfig?.kampformatLagspill ?? STANDARD_KAMPFORMAT)
      : (t.konfig?.kampformatPulje ?? STANDARD_KAMPFORMAT);
    return `
      <div class="seksjon-etikett">${escHtml(p.navn)}</div>
      <div class="kort"><div class="kort-innhold" style="padding:0">
        ${lagTabellHTML(tabell, lagMap, p.id)}
      </div></div>
      <div class="seksjon-etikett" style="margin-top:10px">Kamper — ${escHtml(p.navn)}</div>
      <div class="kort"><div class="kort-innhold" style="padding:0">
        ${_grupperKamperPerRunde(p.kamper ?? []).map(runde =>
          runde.kamper.map(k => kampRadHTML(k, p.id, lagMap, format)).join('')
        ).join('')}
      </div></div>`;
  }).join('');

  // Kvalifisering-boks
  const kvalBoks    = document.getElementById('kvalifisering-boks');
  const tilKnapp    = document.getElementById('til-sluttspill-knapp');
  const avsluttKnapp = document.getElementById('avslutt-lagspill-knapp');
  const erLagspillFormat = t.konfig?.spillformat === 'lagspill';

  const alleFerdig = (t.puljer ?? []).length > 0 &&
    (t.puljer ?? []).every(p => (p.kamper ?? []).every(k => k.ferdig));

  const skalViseAvslutning = alleFerdig && t.status !== T_STATUS.PLAYOFFS && t.status !== T_STATUS.FINISHED;

  if (skalViseAvslutning && !erLagspillFormat) {
    if (kvalBoks) { kvalBoks.style.display = 'block'; visKvalifisering(t, lagMap); }
    if (tilKnapp) tilKnapp.style.display = 'block';
    if (avsluttKnapp) avsluttKnapp.style.display = 'none';
  } else if (skalViseAvslutning && erLagspillFormat) {
    // Lagspill har ingen sluttspillfase — serien er ferdig når alle har møtt alle.
    if (kvalBoks) kvalBoks.style.display = 'none';
    if (tilKnapp) tilKnapp.style.display = 'none';
    if (avsluttKnapp) avsluttKnapp.style.display = 'block';
  } else {
    if (kvalBoks) kvalBoks.style.display = 'none';
    if (tilKnapp) tilKnapp.style.display = 'none';
    if (avsluttKnapp) avsluttKnapp.style.display = 'none';
  }
}

function _grupperKamperPerRunde(kamper) {
  const rundeMap = {};
  for (const k of kamper) {
    if (!rundeMap[k.runde]) rundeMap[k.runde] = { runde: k.runde, kamper: [] };
    rundeMap[k.runde].kamper.push(k);
  }
  return Object.values(rundeMap).sort((a, b) => a.runde - b.runde);
}

function lagTabellHTML(tabell, lagMap, puljeId = null) {
  if (!tabell?.length) return '<div class="tom-tilstand-liten">Ingen lag i puljen.</div>';

  const harInnbyrdes = tabell.some(r => r.tiebreakType === 'innbyrdes');
  const harPoengdiff = tabell.some(r => r.tiebreakType === 'poengdiff');
  const harPoengProsent = tabell.some(r => ((r.poengF ?? 0) + (r.poengM ?? 0)) > 0);

  const kanterCSS = `
    .tb-kant-inn  { border-left: 3px solid var(--accent2); padding-left: 5px; }
    .tb-kant-pd   { border-left: 3px solid var(--yellow);  padding-left: 5px; }
    .tb-kant-ingen{ padding-left: 8px; }
    .tb-fotnote   { font-size:12px; color:var(--muted2); padding:8px 12px 10px; display:flex; gap:14px; flex-wrap:wrap; }
    .tb-dot       { display:inline-block; width:8px; height:8px; border-radius:50%; margin-right:4px; vertical-align:middle; }
  `;

  let fotnote = '';
  if (harInnbyrdes || harPoengdiff) {
    fotnote = `<div class="tb-fotnote">`;
    if (harInnbyrdes) fotnote += `<span><span class="tb-dot" style="background:var(--accent2)"></span>Skilt via innbyrdes oppgjør</span>`;
    if (harPoengdiff) fotnote += `<span><span class="tb-dot" style="background:var(--yellow)"></span>Skilt via poengdiff (sirkeloppgjør)</span>`;
    fotnote += `</div>`;
  }

  return `
    <style>${kanterCSS}</style>
    <table style="width:100%;border-collapse:collapse;font-size:15px">
      <thead><tr>
        <th class="th-venstre">#</th>
        <th class="th-venstre">Lag</th>
        <th class="th-center">K</th>
        <th class="th-center">S</th>
        <th class="th-center">T</th>
        <th class="th-center">+/-</th>
        ${harPoengProsent ? '<th class="th-center">Poeng%</th>' : ''}
        ${puljeId ? '<th></th>' : ''}
      </tr></thead>
      <tbody>
        ${tabell.map((r, i) => {
          const kantKl = r.tiebreakType === 'innbyrdes' ? 'tb-kant-inn'
                       : r.tiebreakType === 'poengdiff'  ? 'tb-kant-pd'
                       : 'tb-kant-ingen';
          return `
          <tr class="td-rad-skille">
            <td class="td-center pulje-td-plass annen"><div class="${kantKl}">${i + 1}</div></td>
            <td class="td-venstre" style="font-weight:${i < 2 ? 600 : 400}">${escHtml(lagMap[r.lagId]?.navn ?? r.lagId)}</td>
            <td class="td-center">${r.kamper}</td>
            <td class="pulje-td-seire td-center">${r.seire}</td>
            <td class="td-center" style="color:var(--red2)">${r.tap}</td>
            <td class="td-center" style="color:${r.pd >= 0 ? 'var(--green2)' : 'var(--red2)'}">${r.pd > 0 ? '+' : ''}${r.pd}</td>
            ${harPoengProsent ? `<td class="td-center" style="color:var(--muted2)">${(r.poengProsent * 100).toFixed(1)}%</td>` : ''}
            <td class="td-center"><button class="t-rediger-knapp" title="Flytt lag til annen pulje" onclick="apneFlyttLagModal('${escHtml(r.lagId)}','${escHtml(puljeId)}')">↕</button></td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
    ${fotnote}`;
}

function kampRadHTML(kamp, puljeId, lagMap, format) {
  const l1 = lagMap[kamp.lag1Id]?.navn ?? '?';
  const l2 = lagMap[kamp.lag2Id]?.navn ?? '?';
  const l1Vant = kamp.ferdig && kamp.lag1Poeng > kamp.lag2Poeng;
  const l2Vant = kamp.ferdig && kamp.lag2Poeng > kamp.lag1Poeng;
  const erLagspill = format.type === 'lagspill';
  const typeLabel = erLagspill ? 'Lagspill' : (format.type === 'best_of_3' ? 'B3' : '1G');
  const poeng = format.points_to_win;
  const erOverstyrt = kamp.format != null;
  const erB3 = format.type === 'best_of_3';

  // Game-detaljer for best-av-3 og Lagspill — vises under kampresultatet
  const gameDetaljer = (erB3 || erLagspill) && kamp.ferdig && kamp.games?.length
    ? `<div style="font-size:12px;color:var(--muted2);margin-top:3px;letter-spacing:.3px">
        ${kamp.games.map((g, i) => {
          const g1Vant = g.l1 > g.l2;
          return `<span style="color:${g1Vant ? 'var(--green2)' : 'var(--muted2)'}">
            ${g.l1}</span><span style="color:var(--muted)">–</span><span style="color:${!g1Vant ? 'var(--green2)' : 'var(--muted2)'}">
            ${g.l2}</span>${i < kamp.games.length - 1 ? '<span style="color:var(--border2)"> · </span>' : ''}`;
        }).join('')}
       </div>`
    : '';

  // Lagspill: total poengsum (rå poeng, ikke delspillseire) som ekstra kontekst
  const poengSumHTML = erLagspill && kamp.ferdig && kamp.games?.length
    ? `<div style="font-size:11px;color:var(--muted);margin-top:2px">
        ${kamp.games.reduce((s, g) => s + (g.l1 ?? 0), 0)}–${kamp.games.reduce((s, g) => s + (g.l2 ?? 0), 0)} poeng
       </div>`
    : '';

  return `
    <div class="kamp-rad" style="opacity:${kamp.walkover ? 0.6 : 1}">
      <div class="lb-navn" style="min-width:0">
        <div class="kamp-lag-${l1Vant ? 'vinner' : 'taper'}" style="font-size:16px">${escHtml(l1)}</div>
        <div class="kamp-lag-${l2Vant ? 'vinner' : 'taper'}" style="font-size:16px">${escHtml(l2)}</div>
        <div style="font-size:12px;color:var(--muted2);margin-top:4px">
          ${typeLabel}${erLagspill ? '' : ` · ${poeng} pts`}${erOverstyrt ? ' ✎' : ''}
          ${kamp.walkover ? ' · walkover' : ''}
        </div>
        ${gameDetaljer}
        ${poengSumHTML}
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">
        ${kamp.ferdig
          ? `<div class="poeng-kolonne" style="margin-bottom:4px"><span>${kamp.lag1Poeng}</span><span>${kamp.lag2Poeng}</span></div>`
          : ''
        }
        <button class="t-rediger-knapp" title="${kamp.ferdig ? 'Rediger score' : 'Registrer score'}"
          onclick="apneResultatModal('${escHtml(puljeId)}','${escHtml(kamp.id)}','${escHtml(kamp.lag1Id)}','${escHtml(kamp.lag2Id)}')">✏️</button>
        ${!kamp.ferdig ? `<button class="knapp knapp-omriss knapp-liten" onclick="apneResultatModal('${escHtml(puljeId)}','${escHtml(kamp.id)}','${escHtml(kamp.lag1Id)}','${escHtml(kamp.lag2Id)}')">Registrer</button>` : ''}
      </div>
    </div>`;
}

function visKvalifisering(t, lagMap) {
  const boks = document.getElementById('kvalifisering-boks');
  if (!boks) return;
  try {
    const kval = kvalifiserTilSluttspill(t);
    const render = (ids, tittel, farge) => {
      if (!ids?.length) return '';
      return `<div class="kvalifisert-gruppe">
        <div class="kvalifisert-tittel" style="color:${farge}">${tittel}</div>
        ${ids.map((id, i) => `
          <div class="kvalifisert-rad">
            <span class="kvalifisert-nr">${i + 1}.</span>
            <span class="kvalifisert-navn">${escHtml(lagMap[id]?.navn ?? id)}</span>
          </div>`).join('')}
      </div>`;
    };
    boks.innerHTML = `
      <div class="seksjon-etikett">Kvalifisering til sluttspill</div>
      <div class="kort"><div class="kort-innhold">
        ${render(kval.A, '🥇 A-sluttspill (plass 1–8)', 'var(--yellow)')}
        ${render(kval.B, '🥈 B-sluttspill (plass 9–16)', 'var(--accent2)')}
        ${render(kval.C, '🥉 C-sluttspill (plass 17+)', 'var(--muted2)')}
      </div></div>`;
  } catch (e) {
    boks.innerHTML = `<div class="tom-tilstand-liten" style="color:var(--red2)">${escHtml(e.message)}</div>`;
  }
}

// ════════════════════════════════════════════════════════
// RESULTAT-MODAL — registrer kampresultat
// Støtter både single game og best av 3.
// ════════════════════════════════════════════════════════

// ── Modal-state ──────────────────────────────────────────
let _modalPuljeId  = null;
let _modalKampId   = null;
let _modalLag1Id   = null;
let _modalLag2Id   = null;
let _modalNivaa    = null;   // null = pulje | 'A' | 'B' | 'C'
let _modalFormat   = null;

// ── Best av 3 state ──────────────────────────────────────
let _games         = [null, null, null, null, null]; // [{l1, l2}, ...] — 5. slot brukes kun av Lagspill (dreambreaker)
let _aktivGame     = 0;                  // 0-indeksert
let _tAktivLag     = 1;
let _tMaxPoeng     = 15;
let _lagspillDelspill = null; // [{par, navn1, navn2}, ...] — kun satt når _modalFormat.type === 'lagspill'
let _lagspillByttMixed = false; // true = A1+B2/A2+B1 spiller sammen i stedet for A1+B1/A2+B2
let _lagspillAutolagreAktiv = false; // true = lagre delvis fremgang automatisk i bakgrunnen
let _lagspillEndret = new Set();     // delspill-indekser endret i denne modal-økten (kun disse autolagres)

// ════════════════════════════════════════════════════════
// ÅPNE / LUKK
// ════════════════════════════════════════════════════════
window.apneResultatModal = async function(puljeEllerNivaa, kampId, lag1Id, lag2Id, erSluttspill = false) {
  // Avbryt eventuell ventende autolagring fra forrige kamp før state byttes
  await _lagspillFlushAutolagre();

  _modalPuljeId = erSluttspill ? null : puljeEllerNivaa;
  _modalNivaa   = erSluttspill ? puljeEllerNivaa : null;
  _modalKampId  = kampId;
  _modalLag1Id  = lag1Id;
  _modalLag2Id  = lag2Id;
  _lagspillEndret = new Set();

  // Lagspill: delspill kan være registrert fra en annen enhet siden vi sist
  // hentet turneringen — hent ferske data så de vises (og ikke overskrives).
  if (!erSluttspill && app.aktivTurnering?.konfig?.spillformat === 'lagspill') {
    try { app.aktivTurnering = await hentTurnering(getAktivTurneringId()); } catch (_) {}
  }

  const t      = app.aktivTurnering;
  const lagMap = Object.fromEntries((t?.lag ?? []).map(l => [l.id, l]));
  const erLagspill = !erSluttspill && t?.konfig?.spillformat === 'lagspill';

  if (erSluttspill) {
    const kamp  = t?.sluttspill?.[puljeEllerNivaa]?.kamper?.find(k => k.id === kampId);
    _modalFormat = hentFormatForRunde(kamp?.runde ?? '', t?.konfig ?? {}, kamp?.format ?? null);
  } else if (erLagspill) {
    _modalFormat = t?.konfig?.kampformatLagspill;
  } else {
    _modalFormat = t?.konfig?.kampformatPulje ?? STANDARD_KAMPFORMAT;
  }

  _tMaxPoeng = _modalFormat.max_points ?? 15;

  // Hent eksisterende score for forhåndsutfylling
  let eksisterendeL1 = null, eksisterendeL2 = null, eksisterendeGames = null;
  if (erSluttspill) {
    const kamp = t?.sluttspill?.[puljeEllerNivaa]?.kamper?.find(k => k.id === kampId);
    if (kamp?.ferdig) { eksisterendeL1 = kamp.lag1Poeng; eksisterendeL2 = kamp.lag2Poeng; }
  } else {
    const pulje = t?.puljer?.find(p => p.id === puljeEllerNivaa);
    const kamp  = pulje?.kamper?.find(k => k.id === kampId);
    if (kamp?.ferdig) {
      eksisterendeL1 = kamp.lag1Poeng; eksisterendeL2 = kamp.lag2Poeng;
      if (erLagspill && kamp.games?.length) eksisterendeGames = kamp.games;
    } else if (erLagspill && kamp?.games?.length) {
      // Delvis fremgang lagret tidligere (autolagret) — last inn selv om kampen ikke er ferdig ennå
      eksisterendeGames = kamp.games;
    }
    // Autolagring skal kun skje for kamper som IKKE allerede var ferdigspilt da modalen ble åpnet.
    // Redigering av et allerede lagret resultat (PIN-beskyttet) skal ikke kunne "avferdigstille"
    // en kamp som andre enheter ser live, før man eksplisitt trykker LAGRE på nytt.
    _lagspillAutolagreAktiv = erLagspill && !kamp?.ferdig;
  }

  if (erLagspill) {
    _lagspillByttMixed = erMixedByttet(eksisterendeGames);
    _lagspillDelspill  = genererLagspillDelspill(lagMap[lag1Id], lagMap[lag2Id], _lagspillByttMixed);
  }

  // Nullstill game-state
  _games     = [null, null, null, null, null];
  _aktivGame = 0;
  _tAktivLag = 1;

  // Sett lagnavn og format-tekst
  if (!erLagspill) {
    document.getElementById('modal-resultat-lag1').textContent = lagMap[lag1Id]?.navn ?? 'Lag 1';
    document.getElementById('modal-resultat-lag2').textContent = lagMap[lag2Id]?.navn ?? 'Lag 2';
  }
  document.getElementById('modal-resultat-format').textContent = erLagspill
    ? `Lagspill · Til ${_modalFormat.points_to_win} · maks ${_modalFormat.max_points}`
    : `${_modalFormat.type === 'best_of_3' ? 'Best av 3 · ' : ''}Til ${_modalFormat.points_to_win} · maks ${_modalFormat.max_points}`;
  document.getElementById('modal-resultat-feil').textContent = '';

  // Fyll inn poeng-boksene (eksisterende eller blank)
  const startVerdier = { l1: eksisterendeL1, l2: eksisterendeL2 };
  ['l1', 'l2'].forEach(felt => {
    const boks = document.getElementById(`t-pvb-${felt}`);
    const val  = startVerdier[felt];
    if (boks) {
      boks.textContent = val != null ? String(val) : '—';
      boks.classList.remove('aktiv');
      boks.dataset.verdi = val != null ? String(val) : '';
    }
    const picker = document.getElementById(`t-pp-${felt}`);
    if (picker) { picker.style.display = 'none'; }
  });
  // Forhåndsutfyll _games for single game
  if (erLagspill && eksisterendeGames) {
    _games = [...eksisterendeGames, null, null, null, null].slice(0, 5);
  } else if (eksisterendeL1 != null && eksisterendeL2 != null && _modalFormat?.type !== 'best_of_3' && !erLagspill) {
    _games[0] = { l1: eksisterendeL1, l2: eksisterendeL2 };
  }

  // Lagspill: start på det første delspillet som ikke er fylt ut ennå (i stedet for alltid #1),
  // siden delspillene spilles samtidig på ulike baner, ikke i rekkefølge.
  if (erLagspill) {
    const forsteTomme = _games.slice(0, 4).findIndex(g => !g || g.l1 == null || g.l2 == null);
    _aktivGame = forsteTomme === -1 ? 0 : forsteTomme;
  }

  // Walkover-knapper — kun for kamper som ikke er ferdigspilt
  const woRad = document.getElementById('t-walkover-rad');
  if (woRad) {
    const kampData = erSluttspill
      ? t?.sluttspill?.[puljeEllerNivaa]?.kamper?.find(k => k.id === kampId)
      : t?.puljer?.find(p => p.id === puljeEllerNivaa)?.kamper?.find(k => k.id === kampId);
    const visWo = !!(lag1Id && lag2Id && !kampData?.ferdig);
    woRad.style.display = visWo ? 'block' : 'none';
    const wo1 = document.getElementById('t-wo-lag1');
    const wo2 = document.getElementById('t-wo-lag2');
    if (wo1) wo1.textContent = lagMap[lag1Id]?.navn ?? 'Lag 1';
    if (wo2) wo2.textContent = lagMap[lag2Id]?.navn ?? 'Lag 2';
  }

  document.getElementById('modal-resultat').style.display = 'flex';
  _tOppdaterModalUI();
};

window.lukkResultatModal = function() {
  _tLukkAllePickere();
  document.getElementById('modal-resultat').style.display = 'none';
  _lagspillFlushAutolagre();
};

// ════════════════════════════════════════════════════════
// UI-OPPDATERING
// ════════════════════════════════════════════════════════

/** Oppdaterer hele modalen basert på gjeldende game-state. */
function _tOppdaterModalUI() {
  const erB3       = _modalFormat?.type === 'best_of_3';
  const erLagspill = _modalFormat?.type === 'lagspill';

  // Lagspill: oppdater par-navn og delspill-etikett for aktivt delspill
  if (erLagspill) {
    const erDreambreaker = _aktivGame === 4;
    const navn1El = document.getElementById('modal-resultat-lag1');
    const navn2El = document.getElementById('modal-resultat-lag2');
    if (erDreambreaker) {
      if (navn1El) navn1El.textContent = 'Dreambreaker';
      if (navn2El) navn2El.textContent = '';
    } else {
      const d = _lagspillDelspill?.[_aktivGame];
      if (navn1El) navn1El.textContent = d?.navn1 ?? '';
      if (navn2El) navn2El.textContent = d?.navn2 ?? '';
    }
    const formatEl = document.getElementById('modal-resultat-format');
    if (formatEl) {
      formatEl.textContent = erDreambreaker
        ? 'Dreambreaker · Til 21 · maks 25'
        : `Delspill ${_aktivGame + 1} av 4 · Til ${_modalFormat.points_to_win} · maks ${_modalFormat.max_points}`;
    }
    _tMaxPoeng = erDreambreaker ? 25 : (_modalFormat.max_points ?? 25);

    // Mixed-par-bytte — kun relevant/synlig før delspill 3 og 4 er fylt ut,
    // og kan endres fritt siden delspillene ofte spilles samtidig på ulike baner.
    let byttEl = document.getElementById('t-lagspill-bytt-mixed');
    if (!byttEl) {
      byttEl = document.createElement('div');
      byttEl.id = 't-lagspill-bytt-mixed';
      byttEl.style.cssText = 'text-align:center;font-size:13px;color:var(--accent2);cursor:pointer;margin-bottom:8px;text-decoration:underline';
      document.getElementById('modal-resultat-format')?.insertAdjacentElement('afterend', byttEl);
    }
    const mixLabel = _lagspillByttMixed
      ? 'Mixed-par: A1+B2 · A2+B1 — bytt tilbake'
      : 'Mixed-par: A1+B1 · A2+B2 — bytt om';
    byttEl.textContent = mixLabel;
    byttEl.onclick = () => window.tByttMixedPar();
    byttEl.style.display = erDreambreaker ? 'none' : 'block';
  } else {
    document.getElementById('t-lagspill-bytt-mixed')?.remove();
  }

  // Game-indikatorer
  const indEl = document.getElementById('t-game-indikatorer');
  if (indEl) {
    if (erB3) {
      const stilling = beregnBestOf3(_games.filter(Boolean));
      indEl.style.display = 'flex';
      indEl.innerHTML = [0, 1, 2].map(i => {
        const g = _games[i];
        let klasse = 'game-sirkel';
        if (g) klasse += g.l1 > g.l2 ? ' game-vunnet-lag1' : ' game-vunnet-lag2';
        else if (i === _aktivGame) klasse += ' game-aktiv';
        return `<span class="${klasse}"></span>`;
      }).join('');

      // Stillingsdisplay
      const stEl = document.getElementById('t-game-stilling');
      if (stEl) {
        stEl.style.display = 'block';
        stEl.textContent = `${stilling.lag1Seire} – ${stilling.lag2Seire}`;
      }
    } else if (erLagspill) {
      const stilling = beregnLagspill(_games);
      const antallSirkler = stilling.trengerDreambreaker ? 5 : 4;
      indEl.style.display = 'flex';
      // Klikkbare sirkler — delspillene spilles samtidig på ulike baner, så
      // registrering kan skje i vilkårlig rekkefølge (i motsetning til best av 3).
      indEl.innerHTML = Array.from({ length: antallSirkler }, (_, i) => {
        const g = _games[i];
        let klasse = 'game-sirkel';
        if (g?.l1 != null && g?.l2 != null) klasse += g.l1 > g.l2 ? ' game-vunnet-lag1' : ' game-vunnet-lag2';
        else if (i === _aktivGame) klasse += ' game-aktiv';
        return `<span class="${klasse}" style="cursor:pointer" onclick="window.tHopTilDelspill(${i})"></span>`;
      }).join('');

      const stEl = document.getElementById('t-game-stilling');
      if (stEl) {
        stEl.style.display = 'block';
        stEl.textContent = `${stilling.lag1Seire} – ${stilling.lag2Seire}`;
      }
    } else {
      indEl.style.display = 'none';
      const stEl = document.getElementById('t-game-stilling');
      if (stEl) stEl.style.display = 'none';
    }
  }

  // Oppdater poeng-boksene og lukk pickere
  _tFremhevValgte();
  _tLukkAllePickere();

  // Åpne picker for neste lag automatisk (etter kort forsinkelse) — kun for
  // best av 3 / standard, der rekkefølgen uansett er sekvensiell. For Lagspill
  // ville dette forstyrre fri rekkefølge og gjøre det vanskelig å forlate
  // kampen (poeng-velgeren popper opp igjen rett før man rekker å trykke Avbryt).
  if (!erLagspill) {
    const game = _games[_aktivGame] ?? {};
    if (game.l1 == null) {
      setTimeout(() => window.tApnePicker('l1'), 60);
    } else if (game.l2 == null) {
      setTimeout(() => window.tApnePicker('l2'), 60);
    }
  }

  // LAGRE-knapp — synlig kun når kampen er ferdig
  const lagreKnapp = document.querySelector('#modal-resultat .knapp-gronn');
  if (lagreKnapp) {
    if (erB3) {
      const stilling = beregnBestOf3(_games.filter(Boolean));
      lagreKnapp.disabled = !stilling.ferdig;
      lagreKnapp.style.opacity = stilling.ferdig ? '1' : '0.4';
    } else if (erLagspill) {
      const stilling = beregnLagspill(_games);
      lagreKnapp.disabled = !stilling.ferdig;
      lagreKnapp.style.opacity = stilling.ferdig ? '1' : '0.4';
    } else {
      const g = _games[0] ?? {};
      lagreKnapp.disabled = g.l1 == null || g.l2 == null;
      lagreKnapp.style.opacity = (g.l1 != null && g.l2 != null) ? '1' : '0.4';
    }
  }

  _tFremhevValgte();
}

function _tSettAktivLagUI(lag) {
  // Lag-indikator er erstattet av poeng-velger-boks — ingen separat UI-oppdatering nødvendig
  _tAktivLag = lag;
}

function _tBygPickerGrid(felt, maks) {
  const picker = document.getElementById(`t-pp-${felt}`);
  if (!picker) return;
  const game    = _games[_aktivGame] ?? {};
  const gjeldende = felt === 'l1' ? game.l1 : game.l2;
  picker.innerHTML = '';
  for (let n = 0; n <= maks; n++) {
    const el = document.createElement('div');
    el.className = 'poeng-picker-tall' + (n === gjeldende ? ' valgt' : '');
    el.textContent = n;
    el.onclick = (e) => { e.stopPropagation(); tVelgPoeng(n); };
    picker.appendChild(el);
  }
}

// Lagspill — hopp direkte til et valgt delspill (fri rekkefølge, siden de
// 4 delspillene ofte spilles samtidig på ulike baner).
window.tHopTilDelspill = function(i) {
  if (_modalFormat?.type !== 'lagspill') return;
  if (i === 4) {
    const stilling = beregnLagspill(_games);
    if (!stilling.trengerDreambreaker) return; // dreambreaker ikke aktuell ennå
  }
  _aktivGame = i;
  _tAktivLag = 1;
  _tOppdaterModalUI();
};

// Lagspill — bytt om hvem som spiller mixed-parene (delspill 3–4):
// A1+B1/A2+B2 (standard) ↔ A1+B2/A2+B1.
window.tByttMixedPar = function() {
  _lagspillByttMixed = !_lagspillByttMixed;
  const t = app.aktivTurnering;
  const lagMap = Object.fromEntries((t?.lag ?? []).map(l => [l.id, l]));
  _lagspillDelspill = genererLagspillDelspill(lagMap[_modalLag1Id], lagMap[_modalLag2Id], _lagspillByttMixed);
  // Allerede registrerte mixed-delspill får ny par-etikett, slik at valget huskes
  [2, 3].forEach(i => {
    if (_games[i]) {
      _games[i] = { ..._games[i], par: _lagspillDelspill[i]?.par ?? null };
      _lagspillEndret.add(i);
    }
  });
  if (_lagspillEndret.size) _lagspillAutolagre();
  _tOppdaterModalUI();
};

// Lagspill — autolagrer delvis fremgang i bakgrunnen (stille, ikke-blokkerende).
// Gjør at man kan lukke en kamp midt i registreringen og fortsette senere,
// eller registrere delspill i flere kamper om hverandre.
let _lagspillAutolagreTimer = null;

async function _lagspillFlushAutolagre() {
  clearTimeout(_lagspillAutolagreTimer);
  if (!_lagspillAutolagreAktiv || !_modalPuljeId || !_modalKampId) return;
  if (!_lagspillEndret.size) return;
  // Send kun delspillene DENNE enheten har endret — de flettes inn på serveren,
  // så delspill registrert samtidig fra andre enheter ikke overskrives.
  const endringer = {};
  for (const i of _lagspillEndret) endringer[i] = _games[i] ? { ..._games[i] } : null;
  const sendt = new Set(_lagspillEndret);
  const turneringId = getAktivTurneringId();
  try {
    await lagreLagspillFremgang(turneringId, _modalPuljeId, _modalKampId, endringer);
    sendt.forEach(i => _lagspillEndret.delete(i));
    // Viktig: oppdater den lokale kopien av turneringen, ellers vil apneResultatModal
    // lese utdaterte data (uten det nettopp lagrede delspillet) neste gang en kamp åpnes.
    const oppdatert = await hentTurnering(turneringId);
    app.aktivTurnering = oppdatert;
  } catch (e) {
    console.warn('[Lagspill] Autolagring feilet:', e?.message ?? e);
  }
}

function _lagspillAutolagre() {
  if (!_lagspillAutolagreAktiv || !_modalPuljeId || !_modalKampId) return;
  clearTimeout(_lagspillAutolagreTimer);
  _lagspillAutolagreTimer = setTimeout(_lagspillFlushAutolagre, 400);
}

window.tApnePicker = function(felt) {
  const annet  = felt === 'l1' ? 'l2' : 'l1';
  // Lukk den andre pickeren
  const annenP = document.getElementById(`t-pp-${annet}`);
  if (annenP) annenP.style.display = 'none';
  document.getElementById(`t-pvb-${annet}`)?.classList.remove('aktiv');

  const picker = document.getElementById(`t-pp-${felt}`);
  const boks   = document.getElementById(`t-pvb-${felt}`);
  if (!picker || !boks) return;

  _tAktivLag = felt === 'l1' ? 1 : 2;

  const erApen = picker.style.display !== 'none';
  if (erApen) {
    picker.style.display = 'none';
    boks.classList.remove('aktiv');
  } else {
    _tBygPickerGrid(felt, _tMaxPoeng);
    picker.style.display = 'grid';
    boks.classList.add('aktiv');
  }
};

function _tLukkAllePickere() {
  ['l1', 'l2'].forEach(felt => {
    const picker = document.getElementById(`t-pp-${felt}`);
    const boks   = document.getElementById(`t-pvb-${felt}`);
    if (picker) picker.style.display = 'none';
    if (boks)   boks.classList.remove('aktiv');
  });
}

function _tFremhevValgte() {
  const game = _games[_aktivGame] ?? {};
  ['l1', 'l2'].forEach(felt => {
    const boks = document.getElementById(`t-pvb-${felt}`);
    const verdi = felt === 'l1' ? game.l1 : game.l2;
    if (boks) boks.textContent = verdi != null ? String(verdi) : '—';
  });
}

// ════════════════════════════════════════════════════════
// POENGVALG
// ════════════════════════════════════════════════════════
window.tSettAktivLag = function(lag) {
  _tAktivLag = lag;
  window.tApnePicker(lag === 1 ? 'l1' : 'l2');
};

window.tVelgPoeng = function(verdi) {
  // Sett poeng for aktivt lag i aktivt game
  if (!_games[_aktivGame]) _games[_aktivGame] = { l1: null, l2: null };
  if (_tAktivLag === 1) _games[_aktivGame].l1 = verdi;
  else                  _games[_aktivGame].l2 = verdi;

  // Oppdater boks umiddelbart og lukk picker
  const felt = _tAktivLag === 1 ? 'l1' : 'l2';
  const boks = document.getElementById(`t-pvb-${felt}`);
  if (boks) { boks.textContent = String(verdi); boks.classList.remove('aktiv'); }
  const picker = document.getElementById(`t-pp-${felt}`);
  if (picker) picker.style.display = 'none';

  const game = _games[_aktivGame];
  const beggeValgt = game.l1 != null && game.l2 != null;

  if (beggeValgt) {
    if (_modalFormat?.type === 'best_of_3') {
      // Valider dette gamet
      const val = validerResultat(game.l1, game.l2, _modalFormat);
      if (!val.ok) {
        document.getElementById('modal-resultat-feil').textContent = val.feil;
        // Nullstill det ugyldige gamet
        _games[_aktivGame] = null;
        _tAktivLag = 1;
        _tOppdaterModalUI();
        return;
      }
      document.getElementById('modal-resultat-feil').textContent = '';

      // Sjekk stilling — er kampen avgjort?
      const fullteGames = _games.filter(Boolean);
      const stilling    = beregnBestOf3(fullteGames);

      if (stilling.ferdig) {
        // Kampen er ferdig — aktiver LAGRE
        _tOppdaterModalUI();
      } else {
        // Gå til neste game automatisk
        const nesteGame = _aktivGame + 1;
        if (nesteGame < 3) {
          _aktivGame = nesteGame;
          _tAktivLag = 1;
          _tOppdaterModalUI();
        }
      }
    } else if (_modalFormat?.type === 'lagspill') {
      const erDreambreaker = _aktivGame === 4;
      const val = validerLagspillDelspill(game.l1, game.l2, erDreambreaker, _modalFormat);
      if (!val.ok) {
        document.getElementById('modal-resultat-feil').textContent = val.feil;
        _games[_aktivGame] = null;
        _tAktivLag = 1;
        _tOppdaterModalUI();
        return;
      }
      document.getElementById('modal-resultat-feil').textContent = '';

      // Merk delspillet med hvilket par som spilte det (A1A2, A1B2 …) slik at
      // mixed-parringen huskes neste gang kampen åpnes
      _games[_aktivGame].par = erDreambreaker ? 'DB' : (_lagspillDelspill?.[_aktivGame]?.par ?? null);
      _lagspillEndret.add(_aktivGame);

      // Autolagre delvis fremgang i bakgrunnen — slik at man kan lukke kampen
      // og fortsette på en annen kamp uten å miste det som allerede er registrert.
      _lagspillAutolagre();

      const stilling = beregnLagspill(_games);
      if (stilling.ferdig) {
        // Kampen er avgjort (3+ delspillseire) — aktiver LAGRE
        _tOppdaterModalUI();
      } else if (stilling.trengerDreambreaker && _aktivGame < 4) {
        // 2-2 etter 4 delspill — gå til dreambreaker
        _aktivGame = 4;
        _tAktivLag = 1;
        _tOppdaterModalUI();
      } else if (_aktivGame < 4) {
        // Gå til neste TOMME delspill (ikke nødvendigvis det påfølgende —
        // delspillene spilles ofte samtidig på ulike baner)
        const nesteTomme = _games.slice(0, 4).findIndex(g => !g || g.l1 == null || g.l2 == null);
        if (nesteTomme !== -1) {
          _aktivGame = nesteTomme;
          _tAktivLag = 1;
          _tOppdaterModalUI();
        }
      }
    } else {
      // Single game — bytt til lag 2 hvis lag 1 nettopp valgte
      if (_tAktivLag === 1) {
        _tAktivLag = 2;
      }
      _tOppdaterModalUI();
    }
  } else {
    // Bare ett lag har valgt — bytt til det andre
    _tAktivLag = _tAktivLag === 1 ? 2 : 1;
    _tOppdaterModalUI();
  }
};

// ════════════════════════════════════════════════════════
// LAGRE
// ════════════════════════════════════════════════════════
window.bekreftResultat = async function() {
  const erB3       = _modalFormat?.type === 'best_of_3';
  const erLagspill = _modalFormat?.type === 'lagspill';
  const feilEl   = document.getElementById('modal-resultat-feil');
  const lagreBtn = document.querySelector('#modal-resultat .knapp-gronn');

  let lag1Poeng, lag2Poeng, games = null;

  if (erLagspill) {
    const stilling = beregnLagspill(_games);
    if (!stilling.ferdig) {
      feilEl.textContent = 'Kampen er ikke avgjort ennå.';
      return;
    }
    games = _games.filter(Boolean).map(g => ({ par: g.par ?? null, l1: g.l1, l2: g.l2 }));
    lag1Poeng = stilling.lag1Seire;
    lag2Poeng = stilling.lag2Seire;
  } else if (erB3) {
    const fullteGames = _games.filter(Boolean);
    const stilling    = beregnBestOf3(fullteGames);
    if (!stilling.ferdig) {
      feilEl.textContent = 'Kampen er ikke ferdig ennå.';
      return;
    }
    games     = fullteGames;
    lag1Poeng = stilling.lag1Seire;
    lag2Poeng = stilling.lag2Seire;
  } else {
    const game = _games[0];
    if (!game || game.l1 == null || game.l2 == null) {
      feilEl.textContent = 'Velg poeng for begge lag.';
      return;
    }
    const val = validerResultat(game.l1, game.l2, _modalFormat);
    if (!val.ok) { feilEl.textContent = val.feil; return; }
    lag1Poeng = game.l1;
    lag2Poeng = game.l2;
  }

  if (lagreBtn) lagreBtn.disabled = true;
  feilEl.textContent = '';

  // Stopp autolagringen FØR den endelige lagringen starter. Ellers kan en
  // ventende autolagring (400 ms) fyre midt i lagringen og skrive
  // ferdig:false over resultatet. (Serveren ignorerer i tillegg autolagring
  // av kamper som allerede er ferdige.)
  const autolagreVar = _lagspillAutolagreAktiv;
  clearTimeout(_lagspillAutolagreTimer);
  _lagspillAutolagreAktiv = false;

  try {
    const id = getAktivTurneringId();
    const t  = app.aktivTurnering;
    if (_modalNivaa) {
      const oppdatert = await registrerSluttspillResultat(id, _modalNivaa, _modalKampId, lag1Poeng, lag2Poeng, games);
      app.aktivTurnering = { ...t, sluttspill: oppdatert };
      lukkResultatModal();
      visBracket(app.aktivTurnering);
    } else {
      await registrerPuljeresultat(id, _modalPuljeId, _modalKampId, lag1Poeng, lag2Poeng, games);
      const oppdatert = await hentTurnering(id);
      app.aktivTurnering = oppdatert;
      lukkResultatModal();
      visPulje(oppdatert);
    }
  } catch (e) {
    // Lagringen feilet — modalen er fortsatt åpen, så slå autolagring på igjen
    _lagspillAutolagreAktiv = autolagreVar;
    feilEl.textContent = e?.message ?? 'Feil ved lagring.';
  } finally {
    if (lagreBtn) lagreBtn.disabled = false;
  }
};

/**
 * Walkover — `vinnerLag` er 1 eller 2 (laget som tildeles seieren).
 * Virker både i puljespill og sluttspill. Resultatet tilpasses kampformatet
 * (f.eks. 11–0, 15–0, 2–0 i best av 3, 3–0 i Lagspill).
 */
window.registrerWalkoverUI = function(vinnerLag) {
  if (!_modalKampId || (!_modalPuljeId && !_modalNivaa)) return;
  const puljeId  = _modalPuljeId;
  const nivaa    = _modalNivaa;
  const kampId   = _modalKampId;
  const vinnerId = vinnerLag === 1 ? _modalLag1Id : _modalLag2Id;
  if (!vinnerId) return;
  const lagMap   = Object.fromEntries((app.aktivTurnering?.lag ?? []).map(l => [l.id, l]));
  const navn     = lagMap[vinnerId]?.navn ?? 'Laget';

  // Lukk resultatmodalen først (PIN-dialogen ligger ellers bak den),
  // uten å autolagre delvise Lagspill-delspill.
  clearTimeout(_lagspillAutolagreTimer);
  _lagspillAutolagreAktiv = false;
  lukkResultatModal();

  krevAdminTurnering('Walkover', `Bekreft walkover — ${navn} tildeles seieren.`, async () => {
    try {
      const id = getAktivTurneringId();
      if (nivaa) {
        await registrerSluttspillWalkover(id, nivaa, kampId, vinnerId);
        const oppdatert = await hentTurnering(id);
        app.aktivTurnering = oppdatert;
        visBracket(oppdatert);
      } else {
        await registrerWalkover(id, puljeId, kampId, vinnerId);
        const oppdatert = await hentTurnering(id);
        app.aktivTurnering = oppdatert;
        visPulje(oppdatert);
      }
      visMelding(`Walkover registrert — ${navn} vinner.`);
    } catch (e) {
      visMelding(e?.message ?? 'Feil ved walkover.', 'feil');
    }
  });
};
// ════════════════════════════════════════════════════════
// BRACKET-SKJERM
// ════════════════════════════════════════════════════════
export async function visBracket(turnering) {
  const t = turnering ?? await hentTurnering(getAktivTurneringId());
  app.aktivTurnering = t;

  document.getElementById('bracket-turnering-navn').textContent = t.navn;

  const lagMap    = Object.fromEntries(t.lag.map(l => [l.id, l]));
  const container = document.getElementById('bracket-innhold');
  if (!container) return;

  const aKamper = t.sluttspill?.A?.kamper ?? [];
  const bKamper = t.sluttspill?.B?.kamper ?? [];
  const cKamper = t.sluttspill?.C?.kamper ?? [];

  // Bygg opp én global liste med {kamp, nivaa, farge} for alle kamper
  const alleKamper = [
    ...aKamper.map(k => ({ kamp: k, nivaa: 'A', farge: 'var(--yellow)' })),
    ...bKamper.map(k => ({ kamp: k, nivaa: 'B', farge: 'var(--accent2)' })),
    ...cKamper.map(k => ({ kamp: k, nivaa: 'C', farge: 'var(--muted2)' })),
  ];

  // Grupper alle kamper i globale spillerunder basert på runde-navn
  const rundeRekkefølge = ['Åttedelsfinale', 'Kvartfinale', 'Plass 5–8', 'Plass 5–6', 'Plass 13–16', 'Plass 21–24', 'Plass 9–12', 'Plass 17–20', 'Semifinale', '5. plass', '7. plass', '3. plass', '1. plass', 'Finale', '9. plass', '11. plass', '13. plass', '15. plass', '17. plass', '19. plass', '21. plass', '23. plass'];
  const rundeMap = {};
  for (const { kamp, nivaa, farge } of alleKamper) {
    const r = kamp.runde ?? 'Ukjent';
    if (!rundeMap[r]) rundeMap[r] = [];
    rundeMap[r].push({ kamp, nivaa, farge });
  }
  const sorterteRunder = Object.entries(rundeMap).sort(([a], [b]) => {
    const ia = rundeRekkefølge.indexOf(a);
    const ib = rundeRekkefølge.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  // En kamp er spilleklar når begge lag er kjent og kampen ikke er ferdig
  const erKlar = (k) => !!(k.lag1Id && k.lag2Id && !k.ferdig);

  container.innerHTML = sorterteRunder.map(([rundeNavn, kampListe]) => {
    // Vis runden dersom minst én kamp er ferdig eller spilleklar
    const harSynligeKamper = kampListe.some(({ kamp }) => kamp.ferdig || erKlar(kamp));
    if (!harSynligeKamper) return '';

    const harFlereNivaa = new Set(kampListe.map(x => x.nivaa)).size > 1;

    return `
      <div class="seksjon-etikett" style="margin-top:16px">${escHtml(rundeNavn)}</div>
      <div class="kort"><div class="kort-innhold" style="padding:8px 0">
        ${kampListe.map(({ kamp, nivaa, farge }) => {
          // Skjul kamper der ingen av lagene er kjent ennå
          if (!kamp.ferdig && !erKlar(kamp) && !kamp.lag1Id && !kamp.lag2Id) return '';
          return bracketKampHTML(kamp, lagMap, nivaa, farge, harFlereNivaa);
        }).join('')}
      </div></div>`;
  }).filter(Boolean).join('');

  const avsluttKnapp = document.getElementById('avslutt-turnering-knapp');
  if (avsluttKnapp) avsluttKnapp.style.display = erAltFerdig(t) ? 'block' : 'none';
}

// bracketNivaaHTML beholdes ikke lenger — visBracket håndterer all visning direkte.

function grupperKamperIRunder(kamper) {
  const rundeRekkefølge = ['Åttedelsfinale', 'Kvartfinale', 'Plass 5–8', 'Plass 5–6', 'Plass 13–16', 'Plass 21–24', 'Plass 9–12', 'Plass 17–20', 'Semifinale', '5. plass', '7. plass', '3. plass', '1. plass', 'Finale', '9. plass', '11. plass', '13. plass', '15. plass', '17. plass', '19. plass', '21. plass', '23. plass'];
  const rundeMap = {};
  for (const k of kamper) {
    if (!rundeMap[k.runde]) rundeMap[k.runde] = [];
    rundeMap[k.runde].push(k);
  }
  return Object.entries(rundeMap)
    .sort(([a], [b]) => {
      const ia = rundeRekkefølge.indexOf(a);
      const ib = rundeRekkefølge.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    })
    .map(([runde, kamper]) => ({ runde, kamper }));
}


function bracketKampHTML(kamp, lagMap, nivaa, farge = 'var(--muted2)', harFlereNivaa = false) {
  const l1     = lagMap[kamp.lag1Id]?.navn ?? (kamp.lag1Id ? '?' : 'TBD');
  const l2     = lagMap[kamp.lag2Id]?.navn ?? (kamp.lag2Id ? '?' : 'TBD');
  const v1     = kamp.ferdig && kamp.lag1Poeng > kamp.lag2Poeng;
  const v2     = kamp.ferdig && kamp.lag2Poeng > kamp.lag1Poeng;
  const kanReg = kamp.lag1Id && kamp.lag2Id && !kamp.ferdig;

  const gameDetaljer = kamp.ferdig && kamp.games?.length
    ? `<div style="font-size:11px;color:var(--muted2);margin-top:4px;letter-spacing:.3px">
        ${kamp.games.map((g, i) => {
          const g1Vant = g.l1 > g.l2;
          return `<span style="color:${g1Vant ? 'var(--green2)' : 'var(--muted2)'}">${g.l1}</span><span style="color:var(--muted)">–</span><span style="color:${!g1Vant ? 'var(--green2)' : 'var(--muted2)'}">${g.l2}</span>${i < kamp.games.length - 1 ? '<span style="color:var(--border2)"> · </span>' : ''}`;
        }).join('')}
       </div>`
    : '';

  // Nivå-prikk — vises kun når runden inneholder kamper fra flere bracket-nivåer (A/B/C)
  const nivaaIndikator = harFlereNivaa
    ? `<div style="font-size:11px;color:${farge};margin-bottom:4px;display:flex;align-items:center;gap:5px"><span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${farge};flex-shrink:0"></span>${nivaa}-sluttspill</div>`
    : '';

  return `
    <div class="kamp-rad bracket-kamp-rad" style="cursor:${kanReg ? 'pointer' : 'default'}"
      ${kanReg ? `onclick="apneResultatModal('${nivaa}','${escHtml(kamp.id)}','${escHtml(kamp.lag1Id)}','${escHtml(kamp.lag2Id)}',true)"` : ''}>
      <div class="lb-navn" style="min-width:0">
        ${nivaaIndikator}
        <div class="kamp-lag-${v1 ? 'vinner' : 'taper'}" style="font-size:15px">${escHtml(l1)}</div>
        <div class="kamp-lag-${v2 ? 'vinner' : 'taper'}" style="font-size:15px;margin-top:4px">${escHtml(l2)}</div>
        ${gameDetaljer}
      </div>
      ${kamp.ferdig
        ? `<div class="poeng-kolonne" style="font-size:18px"><span>${kamp.lag1Poeng}</span><span>${kamp.lag2Poeng}</span></div>`
        : kanReg ? `<div style="font-size:20px;color:var(--muted2)">✏️</div>` : ''
      }
    </div>
    ${kamp.ferdig
      ? `<div style="text-align:right;margin-bottom:4px">
           <button class="knapp-tekst bracket-rediger-knapp" onclick="redigerSluttspillKamp('${nivaa}','${escHtml(kamp.id)}')">Rediger</button>
         </div>` : ''}`;
}


// ════════════════════════════════════════════════════════
// FLYTT LAG MELLOM PULJER
// ════════════════════════════════════════════════════════
let _flyttLagId   = null;
let _flyttFraPulje = null;

window.apneFlyttLagModal = function(lagId, fraPuljeId) {
  krevAdminTurnering('Flytt lag', 'PIN kreves for å flytte lag mellom puljer.', () => {
    _flyttLagId    = lagId;
    _flyttFraPulje = fraPuljeId;
    const t      = app.aktivTurnering;
    const lagMap = Object.fromEntries((t?.lag ?? []).map(l => [l.id, l]));
    const lagNavn = lagMap[lagId]?.navn ?? lagId;

    // Bygg modal dynamisk
    let modal = document.getElementById('modal-flytt-lag');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'modal-flytt-lag';
      modal.className = 'modal-bakgrunn';
      modal.style.display = 'none';
      modal.onclick = e => { if (e.target === modal) lukkFlyttLagModal(); };
      document.body.appendChild(modal);
    }

    const andrePuljer = (t?.puljer ?? []).filter(p => p.id !== fraPuljeId);
    modal.innerHTML = `
      <div class="modal">
        <div class="modal-tittel">↕ Flytt lag</div>
        <div class="modal-tekst" style="font-size:16px;margin-bottom:16px">
          Flytt <strong>${escHtml(lagNavn)}</strong> til:
        </div>
        ${t?.status === T_STATUS.GROUP_PLAY ? `<div style="font-size:13px;color:var(--orange);margin:-8px 0 14px">
          Resultater mellom de andre lagene beholdes. Lagets allerede spilte kamper i nåværende pulje fjernes.
        </div>` : ''}
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:20px">
          ${andrePuljer.map(p => `
            <button class="knapp knapp-omriss" style="text-align:left;font-size:16px"
              onclick="bekreftFlyttLag('${escHtml(p.id)}','${escHtml(p.navn)}')">
              ${escHtml(p.navn)}
            </button>`).join('')}
        </div>
        <button class="knapp knapp-omriss" style="width:100%" onclick="lukkFlyttLagModal()">Avbryt</button>
      </div>`;
    modal.style.display = 'flex';
  });
};

window.lukkFlyttLagModal = function() {
  const modal = document.getElementById('modal-flytt-lag');
  if (modal) modal.style.display = 'none';
};

window.bekreftFlyttLag = async function(tilPuljeId, tilPuljeNavn) {
  lukkFlyttLagModal();
  const id = getAktivTurneringId();
  try {
    const res = await flyttLag(id, _flyttLagId, tilPuljeId);
    const oppdatert = await hentTurnering(id);
    app.aktivTurnering = oppdatert;
    visPulje(oppdatert);
    const slettet = res?.slettedeResultater ?? 0;
    visMelding(slettet > 0
      ? `Lag flyttet til ${tilPuljeNavn}. ${slettet} spilt${slettet === 1 ? '' : 'e'} kamp${slettet === 1 ? '' : 'er'} fra gammel pulje ble fjernet.`
      : `Lag flyttet til ${tilPuljeNavn}. Nye kamper lagt til.`);
  } catch (e) {
    visMelding(e?.message ?? 'Feil ved flytting av lag.', 'feil');
  }
};

function erAltFerdig(t) {
  const sjekkBracket = (kamper) => kamper.length > 0 && kamper.every(k => k.ferdig);
  return sjekkBracket(t.sluttspill?.A?.kamper ?? []) &&
    (!t.sluttspill?.B?.kamper?.length || sjekkBracket(t.sluttspill.B.kamper)) &&
    (!t.sluttspill?.C?.kamper?.length || sjekkBracket(t.sluttspill.C.kamper));
}

function _hentEllerLagRedigerAdvarselBoks() {
  let boks = document.getElementById('rediger-advarsel-boks');
  if (boks) return boks;

  // Boksen mangler i HTML — bygg den dynamisk første gang
  boks = document.createElement('div');
  boks.id = 'rediger-advarsel-boks';
  boks.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:999;align-items:flex-end;justify-content:center';
  boks.innerHTML = `
    <div style="background:var(--navy2,#0d1f3c);border-radius:22px 22px 0 0;padding:24px 20px;width:100%;max-width:480px;box-sizing:border-box">
      <div style="font-size:18px;font-weight:700;color:var(--white);margin-bottom:10px">⚠️ Rediger ferdig kamp?</div>
      <div style="font-size:14px;color:var(--muted2);margin-bottom:20px">Alle kamper som avhenger av dette resultatet vil bli nullstilt.</div>
      <div style="display:flex;gap:10px">
        <button class="knapp knapp-omriss" style="flex:1" onclick="lukkRedigerAdvarsel()">Avbryt</button>
        <button class="knapp knapp-fare" style="flex:2;font-family:'Bebas Neue',cursive;font-size:20px" onclick="bekreftRediger()">REDIGER LIKEVEL</button>
      </div>
    </div>`;
  document.body.appendChild(boks);
  return boks;
}

window.redigerSluttspillKamp = function(nivaa, kampId) {
  krevAdminTurnering('Rediger kamp', 'PIN kreves for å redigere et ferdig resultat.', () => {
    const t    = app.aktivTurnering;
    const kamp = t?.sluttspill?.[nivaa]?.kamper?.find(k => k.id === kampId);
    if (!kamp) return;
    const boks = _hentEllerLagRedigerAdvarselBoks();
    boks.dataset.nivaa  = nivaa;
    boks.dataset.kampId = kampId;
    boks.style.display  = 'flex';
  });
};

window.lukkRedigerAdvarsel = function() {
  const boks = document.getElementById('rediger-advarsel-boks');
  if (boks) boks.style.display = 'none';
};

window.bekreftRediger = async function() {
  const boks   = document.getElementById('rediger-advarsel-boks');
  const nivaa  = boks?.dataset?.nivaa;
  const kampId = boks?.dataset?.kampId;
  if (!nivaa || !kampId) return;
  lukkRedigerAdvarsel();
  try {
    const id = getAktivTurneringId();
    await nullstillNedstrømsKamper(id, nivaa, kampId);
    const oppdatert = await hentTurnering(id);
    app.aktivTurnering = oppdatert;
    const kamp = oppdatert.sluttspill?.[nivaa]?.kamper?.find(k => k.id === kampId);
    if (kamp) apneResultatModal(nivaa, kampId, kamp.lag1Id, kamp.lag2Id, true);
    visBracket(oppdatert);
  } catch (e) {
    visMelding(e?.message ?? 'Feil.', 'feil');
  }
};

function _finnNedstrøms(kampId, alleKamper) {
  const resultat = [];
  const kamp = alleKamper.find(k => k.id === kampId);
  if (!kamp) return resultat;
  if (kamp.winner_to) resultat.push(..._finnNedstrøms(kamp.winner_to, alleKamper));
  if (kamp.loser_to)  resultat.push(..._finnNedstrøms(kamp.loser_to,  alleKamper));
  resultat.push(kampId);
  return resultat;
}

window.tilSluttspillUI = function() {
  krevAdminTurnering('Start sluttspill', 'PIN kreves for å starte sluttspill.', async () => {
    try {
      const id        = getAktivTurneringId();
      const sluttspill = await startSluttspill(id);
      const oppdatert  = await hentTurnering(id);
      app.aktivTurnering = oppdatert;
      navigerTurnering('turnering-pulje', 'turnering-bracket');
      visBracket(oppdatert);
    } catch (e) {
      visMelding(e?.message ?? 'Feil ved start av sluttspill.', 'feil');
    }
  });
};

window.avsluttTurneringUI = function() {
  krevAdminTurnering('Avslutt turnering', 'PIN kreves for å avslutte turneringen.', async () => {
    try {
      const id         = getAktivTurneringId();
      // Lagspill avsluttes fra puljeskjermen (ingen bracket-fase),
      // standardformatet avsluttes fra bracket-skjermen.
      const fraSkjerm  = app.aktivTurnering?.konfig?.spillformat === 'lagspill'
        ? 'turnering-pulje' : 'turnering-bracket';
      const rangering  = await avsluttTurnering(id);
      const oppdatert  = await hentTurnering(id);
      app.aktivTurnering = oppdatert;
      navigerTurnering(fraSkjerm, 'turnering-resultat');
      visResultat(oppdatert, rangering);
    } catch (e) {
      visMelding(e?.message ?? 'Feil ved avslutning.', 'feil');
    }
  });
};

window.nullstillSluttspillUI = function() {
  krevAdminTurnering('Nullstill sluttspill', 'PIN kreves for å nullstille sluttspillet.', async () => {
    try {
      const id = getAktivTurneringId();
      await nullstillSluttspill(id);
      const oppdatert = await hentTurnering(id);
      app.aktivTurnering = oppdatert;
      navigerTurnering('turnering-bracket', 'turnering-oppsett');
      visMelding('Sluttspill nullstilt — juster seeding og start på nytt.');
    } catch (e) {
      visMelding(e?.message ?? 'Feil ved nullstilling.', 'feil');
    }
  });
};

// ════════════════════════════════════════════════════════
// SLUTTRESULTAT
// ════════════════════════════════════════════════════════
export async function visResultat(turnering, rangeringOverstyr = null) {
  const t         = turnering ?? await hentTurnering(getAktivTurneringId());
  const rangering = rangeringOverstyr ?? beregnEndeligRangering(t);

  document.getElementById('resultat-turnering-navn').textContent = t.navn;

  const lagMap  = Object.fromEntries((t.lag ?? []).map(l => [l.id, l]));
  const innhold = document.getElementById('t-resultat-innhold');
  if (!innhold) return;

  const plassFarge = (p) => p === 1 ? 'var(--yellow)' : p === 2 ? 'var(--muted2)' : p === 3 ? '#cd7f32' : 'var(--muted2)';
  const hentNavn   = (r) => r.lag?.navn ?? lagMap[r.lagId]?.navn ?? r.lagId ?? '?';

  innhold.innerHTML = `
    <div class="kort"><div class="kort-innhold" style="padding:0">
      ${rangering.map(r => `
        <div class="lb-rad" style="padding:14px 16px">
          <div class="lb-plass" style="color:${plassFarge(r.plass)}">${r.plass}</div>
          <div class="lb-navn" style="font-weight:${r.plass <= 3 ? 600 : 400}">${escHtml(hentNavn(r))}</div>
          <div style="font-size:20px">${r.plass === 1 ? '🏆' : r.plass === 2 ? '🥈' : r.plass === 3 ? '🥉' : ''}</div>
        </div>`).join('')}
    </div></div>`;
}
