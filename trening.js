// ════════════════════════════════════════════════════════
// trening.js — start økt, neste runde, avslutt økt
// ════════════════════════════════════════════════════════
import {
  db, SAM, STARTRATING, PARTER_6_DOBBEL, PARTER_6_SINGEL,
  collection, doc, getDocs, getDoc, updateDoc,
  query, where, limit, serverTimestamp, writeBatch, runTransaction,
} from './firebase.js';
import { app, erMix, erMixAB, erKval } from './state.js';
import {
  getParter, blandArray, lagSpillerMiniobjekt,
  fordelBaner, fordelBanerMix,
  lagMixKampoppsett, oppdaterMixStatistikk, hentMixStatistikk,
  lagMixABKampoppsett, hentMixABStatistikk,
  lagFastMix7Oppsett,
  neste6SpillerRunde, oppdater6SpillerStreak, hent6SpillerStreak,
  snakeDraft,
} from './rotasjon.js';
import { MIX_ROTASJON_FAST, MIX_ROTASJON_DYNAMISK, UBEGRENSET_RUNDER } from './konstanter.js';
import { beregnEloForOkt } from './rating.js';
import {
  visMelding, visFBFeil,
  lasUI, frigiUI, startFailSafe, stoppFailSafe,
} from './ui.js';
import { setErAdmin } from './admin.js';

// ── Avhengigheter injisert fra app.js via treningInit() ──────────────────────
let _getAktivKlubbId        = () => null;
let _krevAdmin              = () => {};
let _getKampStatusCache     = () => ({});
let _setKampStatusCache     = (v) => {};
let _startLyttere           = () => {};
let _stoppLyttere           = () => {};
let _startKampLytter        = () => {};
let _oppdaterRundeUI        = () => {};
let _naviger                = () => {};
let _visSpillere            = () => {};
let _toggleSisteDeltakere   = () => {};
let _getSisteDeltakereApen  = () => false;
let _setSisteDeltakereCache = () => {};

export function treningInit(deps) {
  _getAktivKlubbId        = deps.getAktivKlubbId;
  _krevAdmin              = deps.krevAdmin;
  _getKampStatusCache     = deps.getKampStatusCache;
  _setKampStatusCache     = deps.setKampStatusCache;
  _startLyttere           = deps.startLyttere;
  _stoppLyttere           = deps.stoppLyttere;
  _startKampLytter        = deps.startKampLytter;
  _oppdaterRundeUI        = deps.oppdaterRundeUI;
  _naviger                = deps.naviger;
  _visSpillere            = deps.visSpillere;
  _toggleSisteDeltakere   = deps.toggleSisteDeltakere;
  _getSisteDeltakereApen  = deps.getSisteDeltakereApen;
  _setSisteDeltakereCache = deps.setSisteDeltakereCache;
}

/** Konkurranse = verken Mix, Mix A/B eller Opprykk. */
const erKonkurranseModus = () => !erMix() && !erKval();

/** true når gjeldende økt er en konkurranse-økt UTEN rating. */
export function erUtenRating() {
  return erKonkurranseModus() && app.ratingAktiv === false;
}

/**
 * Henter gjeldende treningsdokument fra Firestore.
 * @returns {Promise<{id, data}>}
 */
async function hentTrening() {
  if (!app.treningId) throw new Error('Ingen aktiv økt.');
  const snap = await getDoc(doc(db, SAM.TRENINGER, app.treningId));
  if (!snap.exists()) throw new Error('Øktdokument ikke funnet.');
  return { id: snap.id, data: snap.data() };
}

/**
 * Setter lås på treningsdokumentet via transaksjon.
 * Stopper hvis allerede låst, avsluttet, eller runden ikke stemmer.
 * @param {number|null} forventetRunde — hvis satt, sjekkes mot Firestore-runden
 * @returns {Promise<object>} treningsdata
 */
// En lås eldre enn dette regnes som forlatt (f.eks. telefonen ble låst eller
// appen lukket midt i «Neste runde»). Uten utløp ble låsen stående til økten
// ble auto-avsluttet etter 5 timer, og ingen kunne gå videre.
const LAAS_UTLOP_MS = 90 * 1000;

async function lassTrening(forventetRunde = null) {
  let treningsData = null;

  await runTransaction(db, async (tx) => {
    const ref  = doc(db, SAM.TRENINGER, app.treningId);
    const snap = await tx.get(ref);

    if (!snap.exists())              throw new Error('Økt ikke funnet.');
    const data = snap.data();

    if (data.status !== 'aktiv')     throw new Error('Økten er allerede avsluttet.');
    if (data.laast === true) {
      const laastMs = data.laastTid?.toMillis?.() ?? 0;
      // Låser uten tidsstempel (fra eldre versjon) eller eldre enn utløpstiden er forlatte
      const erFersk = laastMs > 0 && (Date.now() - laastMs) < LAAS_UTLOP_MS;
      if (erFersk) throw new Error('En annen bruker jobber akkurat nå. Vent litt og prøv igjen.');
      console.warn('[Lås] Overtar forlatt lås fra', laastMs ? new Date(laastMs).toISOString() : 'ukjent tidspunkt');
    }

    if (forventetRunde !== null && data.gjeldendRunde !== forventetRunde) {
      throw new Error(`Runden har blitt oppdatert av en annen bruker (runde ${data.gjeldendRunde}). Last siden på nytt.`);
    }

    tx.update(ref, {
      laast:              true,
      laastTid:           serverTimestamp(),
      // Holder økten «levende» — 5-timersgrensen regnes fra siste aktivitet,
      // ikke fra start. Ny runde og avslutning går alltid gjennom denne låsen.
      sisteAktivitetDato: serverTimestamp(),
    });
    treningsData = data;
  });

  return treningsData;
}

/**
 * Løser låsen på treningsdokumentet.
 */
async function lossTrening() {
  if (!app.treningId || !db) return;
  try {
    await updateDoc(doc(db, SAM.TRENINGER, app.treningId), { laast: false });
  } catch (e) {
    console.warn('[Lås] Kunne ikke løse lås:', e?.message ?? e);
  }
}// ════════════════════════════════════════════════════════
// START ØKT
// ════════════════════════════════════════════════════════
export async function startTrening() {
  if (!db) { visMelding('Firebase ikke tilkoblet.', 'feil'); return; }
  if (!_getAktivKlubbId()) { visMelding('Velg en klubb først.', 'advarsel'); return; }
  // 6-spiller-format: nøyaktig 6 spillere og 2 baner
  const er6SpillerFormat = app.antallBaner === 2 && app.valgtIds.size === 6;
  const min = er6SpillerFormat ? 6 : app.antallBaner * 4;
  if (app.valgtIds.size < min) return;

  const valgte = [...app.valgtIds]
    .map(id => (app.spillere ?? []).find(s => s.id === id))
    .filter(Boolean);

  if (valgte.length < min) {
    visMelding('Noen valgte spillere finnes ikke lenger i databasen.', 'advarsel');
    return;
  }

  // ── Fordel spillere på baner ─────────────────────────────────────────────
  // KONKURRANSE : rating-sortert fordeling (beste øverst)
  // MIX         : smart matchmaking — minimerer partner/motstander-gjentakelse
  // 6-spiller/2-baner: alltid dobbel (4 spl) + singel (2 spl) uansett modus
  let baneOversikt, mixHviler = [], mixAbHvilerA = [], mixAbHvilerB = [];
  if (erKval()) {
    const { gruppeA, gruppeB } = snakeDraft(valgte);
    app.kvalGruppeA = gruppeA.map(s => s.id);
    app.kvalGruppeB = gruppeB.map(s => s.id);
    app.kvalFase    = 'innledning';
    const banerA = Math.ceil((app.antallBaner ?? 2) / 2);
    const banerB = Math.max(1, (app.antallBaner ?? 2) - banerA);
    if (gruppeA.length < 4 || gruppeB.length < 4) {
      visMelding('Trenger minst 8 spillere (4 per gruppe).', 'advarsel');
      return;
    }
    const res = lagMixABKampoppsett(
      gruppeA.map(lagSpillerMiniobjekt),
      gruppeB.map(lagSpillerMiniobjekt),
      {}, {}, banerA, banerB, 1, app.poengPerKamp ?? 15,
    );
    baneOversikt = res.baneOversikt;
    mixAbHvilerA = res.hvilerA ?? [];
    mixAbHvilerB = res.hvilerB ?? [];
  } else if (erMixAB()) {
    // ── MIX A/B: fordel gruppe A og B på separate baner ──────────────────
    const banerA  = app.mixAbBanerA ?? 1;
    const banerB  = Math.max(1, (app.antallBaner ?? 2) - banerA);
    const gruppeA = valgte.filter(s => (app.mixAbGruppeA ?? []).includes(s.id));
    const gruppeB = valgte.filter(s => (app.mixAbGruppeB ?? []).includes(s.id));

    if (gruppeA.length < 4 || gruppeB.length < 4) {
      visMelding('Hver gruppe må ha minst 4 spillere.', 'advarsel');
      return;
    }

    const res = lagMixABKampoppsett(
      gruppeA.map(lagSpillerMiniobjekt),
      gruppeB.map(lagSpillerMiniobjekt),
      {}, {},   // tom statistikk ved runde 1
      banerA, banerB,
      1, app.poengPerKamp ?? 15,
    );
    baneOversikt  = res.baneOversikt;
    mixAbHvilerA  = res.hvilerA ?? [];
    mixAbHvilerB  = res.hvilerB ?? [];
  } else if (erMix()) {
    if (er6SpillerFormat) {
      // 6-spiller mix: tilfeldig fordeling til dobbel + singel
      const blandede = blandArray([...valgte]);
      const mp = app.poengPerKamp ?? 15;
      const dblSpl = blandede.slice(0, 4).map(s => ({ id: s.id, navn: s.navn ?? 'Ukjent', rating: s.rating ?? STARTRATING }));
      const sinSpl = blandede.slice(4, 6).map(s => ({ id: s.id, navn: s.navn ?? 'Ukjent', rating: s.rating ?? STARTRATING }));
      baneOversikt = [
        { baneNr: 1, erDobbel: true,  erSingel: false, maksPoeng: mp, spillere: dblSpl },
        { baneNr: 2, erDobbel: false, erSingel: true,  maksPoeng: mp, spillere: sinSpl },
      ];
    } else {
      const brukFastRotasjon = app.mixRotasjonsModus === MIX_ROTASJON_FAST
        && valgte.length === 7
        && app.antallBaner === 1;

      if (brukFastRotasjon) {
        const rekkefølge = blandArray(valgte).map(lagSpillerMiniobjekt);
        app.mixRotasjonSpillere = rekkefølge;
        const resultat = lagFastMix7Oppsett(rekkefølge, 1, app.poengPerKamp ?? 15);
        baneOversikt = resultat.baneOversikt;
        mixHviler    = resultat.hviler ?? [];
      } else {
        if (app.mixRotasjonsModus === MIX_ROTASJON_FAST) app.mixRotasjonsModus = MIX_ROTASJON_DYNAMISK;
        const resultat = fordelBanerMix(valgte, app.antallBaner, app.poengPerKamp ?? 15);
        baneOversikt = resultat.baneOversikt;
        mixHviler    = resultat.hviler ?? [];
      }
    }
  } else {
    baneOversikt = fordelBaner(valgte, app.antallBaner, app.poengPerKamp ?? 17);
  }

  // Guard: alle baner skal ha 2, 4 eller 5 spillere (2 = singel i 6-spiller-format)
  const ugyldigBane = baneOversikt.find(b => b.spillere.length < 2 || b.spillere.length > 5 || b.spillere.length === 3);
  if (ugyldigBane) {
    visMelding(`Bane ${ugyldigBane.baneNr} har ugyldig antall spillere (${ugyldigBane.spillere.length}).`, 'feil');
    return;
  }

  // Spillere som ikke fikk plass: i mix brukes hviler fra algoritmen, ellers beregnes det
  const venteliste = erMixAB()
    ? [
        ...(mixAbHvilerA.map(s => ({ ...s, mixAbGruppe: 'A' }))),
        ...(mixAbHvilerB.map(s => ({ ...s, mixAbGruppe: 'B' }))),
      ]
    : erKval()
    ? [
        ...(mixAbHvilerA.map(s => ({ ...s, kvalGruppe: 'A' }))),
        ...(mixAbHvilerB.map(s => ({ ...s, kvalGruppe: 'B' }))),
      ]
    : erMix()
    ? mixHviler.map(s => ({ id: s.id, navn: s.navn ?? 'Ukjent', rating: s.rating ?? STARTRATING }))
    : valgte
        .filter(s => !new Set(baneOversikt.flatMap(b => b.spillere.map(x => x.id))).has(s.id))
        .map(s => ({ id: s.id, navn: s.navn ?? 'Ukjent', rating: s.rating ?? STARTRATING }));

  // Ingen fast rundetgrense — admin avslutter manuelt
  const effektivMaksRunder = UBEGRENSET_RUNDER;

  try {
    const batch    = writeBatch(db);
    const treningRef = doc(collection(db, SAM.TRENINGER));

    // ── Mix & Match: initialiser statistikk-felter i Firestore ──────────────
    // Tomme ved runde 1 — oppdateres etter hver runde i bekreftNesteRunde.
    // Konkurranse-modus berøres ikke av disse feltene.
    const mixFelter = erMixAB() ? {
      mixAbPlayedWithA:      {},
      mixAbPlayedAgainstA:   {},
      mixAbGamesPlayedA:     {},
      mixAbSitOutCountA:     {},
      mixAbLastSitOutRundeA: {},
      mixAbPlayedWithB:      {},
      mixAbPlayedAgainstB:   {},
      mixAbGamesPlayedB:     {},
      mixAbSitOutCountB:     {},
      mixAbLastSitOutRundeB: {},
      mixAbGruppeA:          app.mixAbGruppeA ?? [],
      mixAbGruppeB:          app.mixAbGruppeB ?? [],
      mixAbBanerA:           app.mixAbBanerA  ?? 1,
    } : erKval() ? {
      kvalPlayedWithA:      {},
      kvalPlayedAgainstA:   {},
      kvalGamesPlayedA:     {},
      kvalSitOutCountA:     {},
      kvalLastSitOutRundeA: {},
      kvalPlayedWithB:      {},
      kvalPlayedAgainstB:   {},
      kvalGamesPlayedB:     {},
      kvalSitOutCountB:     {},
      kvalLastSitOutRundeB: {},
      kvalGruppeA:          app.kvalGruppeA ?? [],
      kvalGruppeB:          app.kvalGruppeB ?? [],
      kvalBanerA:           Math.ceil((app.antallBaner ?? 2) / 2),
      kvalFase:             'innledning',
      kvalToppgruppe:       [],
      kvalBunngruppe:       [],
    } : erMix() ? {
      mixPlayedWith:       {},
      mixPlayedAgainst:    {},
      mixGamesPlayed:      {},
      mixSitOutCount:      {},
      mixLastSitOutRunde:  {},
      mix6DobbelStreak:    {},
      mix6DobbelTotalt:    {},
      mixRotasjonsModus:   app.mixRotasjonsModus ?? MIX_ROTASJON_DYNAMISK,
      mixRotasjonSpillere: app.mixRotasjonSpillere ?? [],
    } : {};

    batch.set(treningRef, {
      antallBaner:     baneOversikt.length,
      poengPerKamp:    app.poengPerKamp,
      maksRunder:      effektivMaksRunder,
      gjeldendRunde:   1,
      status:          'aktiv',
      laast:           false,
      adminSkjerm:     'baner',
      opprettetDato:   serverTimestamp(),
      avsluttetDato:   null,
      baneOversikt,
      venteliste,
      er6SpillerFormat: er6SpillerFormat,
      spillModus:      app.spillModus,
      scoringsFormat: app.scoringsFormat ?? 'americano',
      klubbId:         _getAktivKlubbId(),
      // Konkurranse: om økten skal gi ratingendring. Låst fra start — avslutningen
      // leser verdien fra dokumentet, ikke fra enhetens minne.
      ...(erKonkurranseModus() ? { ratingAktiv: app.ratingAktiv !== false } : {}),
      ...mixFelter,
    });

    baneOversikt.forEach(b => b.spillere.forEach(s => {
      batch.set(doc(collection(db, SAM.TS)), {
        treningId: treningRef.id, spillerId: s.id,
        spillerNavn: s.navn ?? 'Ukjent', ratingVedStart: s.rating ?? STARTRATING,
        sluttPlassering: null, paVenteliste: false,
      });
    }));
    venteliste.forEach(s => {
      batch.set(doc(collection(db, SAM.TS)), {
        treningId: treningRef.id, spillerId: s.id,
        spillerNavn: s.navn ?? 'Ukjent', ratingVedStart: s.rating ?? STARTRATING,
        sluttPlassering: null, paVenteliste: true,
      });
    });

    // Skriv kamper for runde 1
    if (erMix() || erKval()) {
      skrivMixKamper(batch, treningRef.id, 1, baneOversikt, venteliste, _getAktivKlubbId());
    } else {
      baneOversikt.forEach(bane =>
        skrivKamper(batch, treningRef.id, 1, bane.baneNr, bane.spillere, bane.erSingel ?? false, bane.erDobbel ?? false, _getAktivKlubbId())
      );
    }
    await batch.commit();

    app.treningId         = treningRef.id;
    app.baneOversikt      = baneOversikt;
    app.venteliste        = venteliste;
    app.runde             = 1;
    app.maksRunder        = effektivMaksRunder;
    app.er6SpillerFormat  = er6SpillerFormat;
    app.ratingAktiv       = erKonkurranseModus() ? app.ratingAktiv !== false : true;

    sessionStorage.setItem('aktivTreningId',      treningRef.id);
    sessionStorage.setItem('aktivTreningKlubbId', _getAktivKlubbId());
    localStorage.setItem('aktivTreningId',        treningRef.id);
    localStorage.setItem('aktivTreningKlubbId',   _getAktivKlubbId());
    try { history.replaceState(null, '', '?okt=' + treningRef.id); } catch (_) {}
    _oppdaterRundeUI();
    _naviger('baner');
    _startLyttere();
  } catch (e) {
    visFBFeil('Kunne ikke starte økt: ' + (e?.message ?? e));
  }
}
export function delLenke() {
  // Kun admin, aldri i Demo (se krevAdminForDeling i app.js)
  const del = () => _delOktLenke();
  if (typeof window.krevAdminForDeling === 'function') window.krevAdminForDeling('Del økt', del);
  else _krevAdmin('Del økt', 'Kun administrator kan dele lenken.', del);
}

function _delOktLenke() {
  const url = location.href;
  if (navigator.share) {
    navigator.share({ title: 'Pb Jæren Americano', url })
      .catch(e => {
        // Delingsdialogen kan avvises når den åpnes etter PIN-dialogen — kopier i stedet
        if (e?.name !== 'AbortError') {
          navigator.clipboard?.writeText(url)
            .then(() => visMelding('Lenke kopiert!'))
            .catch(() => {});
        }
      });
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(url).then(() => {
      visMelding('Lenke kopiert!');
    }).catch(() => {
      visMelding('Kunne ikke kopiere lenke.', 'feil');
    });
  } else {
    prompt('Kopier lenken:', url);
  }
}
window.delLenke = delLenke;

window.startTrening = startTrening;

function skrivKamper(batch, treningId, rundeNr, baneNr, spillere, erSingel = false, erDobbel6 = false, klubbId = null) {
  const n = spillere?.length ?? 0;
  // 6-spiller singel-bane har 2 spillere; vanlige baner trenger minst 4
  if (erSingel && n === 2) {
    const dokData = {
      treningId, klubbId, baneNr: `bane${baneNr}`, rundeNr, kampNr: 1,
      erSingel: true,
      lag1_s1: spillere[0].id,  lag1_s2: null,
      lag2_s1: spillere[1].id,  lag2_s2: null,
      lag1_s1_navn: spillere[0].navn, lag1_s2_navn: null,
      lag2_s1_navn: spillere[1].navn, lag2_s2_navn: null,
      lag1Poeng: null, lag2Poeng: null, ferdig: false,
    };
    batch.set(doc(collection(db, SAM.KAMPER)), dokData);
    return;
  }
  if (n < 4) {
    console.warn(`skrivKamper: bane ${baneNr} har kun ${n} spillere — hopper over.`);
    return;
  }
  const parter = erDobbel6 ? PARTER_6_DOBBEL : getParter(n);
  parter.forEach(par => {
    const dokData = {
      treningId, klubbId, baneNr: `bane${baneNr}`, rundeNr, kampNr: par.nr,
      erSingel: false,
      lag1_s1: spillere[par.lag1[0]].id,  lag1_s2: spillere[par.lag1[1]].id,
      lag2_s1: spillere[par.lag2[0]].id,  lag2_s2: spillere[par.lag2[1]].id,
      lag1_s1_navn: spillere[par.lag1[0]].navn, lag1_s2_navn: spillere[par.lag1[1]].navn,
      lag2_s1_navn: spillere[par.lag2[0]].navn, lag2_s2_navn: spillere[par.lag2[1]].navn,
      lag1Poeng: null, lag2Poeng: null, ferdig: false,
    };
    // For 5-spillerbaner: lagre hvem som hviler
    if (par.hviler != null && spillere[par.hviler]) {
      dokData.hviler_id   = spillere[par.hviler].id;
      dokData.hviler_navn = spillere[par.hviler].navn;
    }
    batch.set(doc(collection(db, SAM.KAMPER)), dokData);
  });
}

// Mix & Match — skriv én kamp per bane per runde.
// Håndterer både dobbel (4 spl) og singel (2 spl) baner.
function skrivMixKamper(batch, treningId, rundeNr, baneOversikt, hvilerListe = [], klubbId = null) {
  // Fordel venteliste-hviler-spillere på baner.
  // Hvis hviler-objektet har gruppe-felt (kvalGruppe, kvalSluttGruppe, mixAbGruppe),
  // tildeles spilleren en bane fra sin egen gruppe — ikke syklisk på tvers av grupper.
  // Dette forhindrer at bunn-gruppe-hviler havner på topp-gruppe-baner.
  const hvilerPrBane = {};
  const leggTilHviler = (s, bane) => {
    if (!bane) return;
    if (!hvilerPrBane[bane.baneNr]) hvilerPrBane[bane.baneNr] = [];
    hvilerPrBane[bane.baneNr].push(s);
  };
  // Tell baner per gruppe for syklisk fordeling innad i gruppen
  const baneTeller = {};
  hvilerListe.forEach(s => {
    // Finn hvilken gruppe hviler-spilleren tilhører
    const gruppe = s.kvalSluttGruppe ?? s.kvalGruppe ?? s.mixAbGruppe ?? null;
    let kandidatBaner;
    if (gruppe === 'topp' || gruppe === 'A') {
      // Topp-gruppe eller gruppe A — baner med lavest baneNr (banerA)
      const sortert = [...baneOversikt].sort((a, b) => a.baneNr - b.baneNr);
      const halvpunkt = Math.ceil(sortert.length / 2);
      kandidatBaner = sortert.slice(0, halvpunkt);
    } else if (gruppe === 'bunn' || gruppe === 'B') {
      // Bunn-gruppe eller gruppe B — baner med høyest baneNr
      const sortert = [...baneOversikt].sort((a, b) => a.baneNr - b.baneNr);
      const halvpunkt = Math.ceil(sortert.length / 2);
      kandidatBaner = sortert.slice(halvpunkt);
      if (kandidatBaner.length === 0) kandidatBaner = sortert; // fallback
    } else {
      // Ingen gruppe-info — syklisk fordeling som før
      kandidatBaner = baneOversikt;
    }
    const idx = (baneTeller[gruppe ?? '_'] ?? 0) % kandidatBaner.length;
    baneTeller[gruppe ?? '_'] = (baneTeller[gruppe ?? '_'] ?? 0) + 1;
    leggTilHviler(s, kandidatBaner[idx]);
  });

  baneOversikt.forEach(bane => {
    const spl = bane.spillere ?? [];

    // Singel-bane (2 spillere)
    if (bane.erSingel || spl.length === 2) {
      const [s1, s2] = spl;
      if (!s1 || !s2) return;
      batch.set(doc(collection(db, SAM.KAMPER)), {
        treningId, klubbId,
        baneNr:   `bane${bane.baneNr}`,
        rundeNr,
        kampNr:   1,
        erSingel: true,
        lag1_s1: s1.id, lag1_s2: null,
        lag2_s1: s2.id, lag2_s2: null,
        lag1_s1_navn: s1.navn, lag1_s2_navn: null,
        lag2_s1_navn: s2.navn, lag2_s2_navn: null,
        lag1Poeng: null, lag2Poeng: null, ferdig: false,
      });
      return;
    }

    // Dobbel-bane (4 spillere)
    const [s1, s2, s3, s4, s5] = spl;
    if (!s1 || !s2 || !s3 || !s4) return;

    // 5. spiller på banen hviler, ellers sjekk venteliste-hviler for denne banen
    const baneHviler = s5 ?? hvilerPrBane[bane.baneNr]?.[0] ?? null;
    const hvilerFelt = baneHviler
      ? { hviler_id: baneHviler.id, hviler_navn: baneHviler.navn }
      : {};

    batch.set(doc(collection(db, SAM.KAMPER)), {
      treningId, klubbId,
      baneNr:   `bane${bane.baneNr}`,
      rundeNr,
      kampNr:   1,
      erSingel: false,
      lag1_s1: s1.id, lag1_s2: s2.id,
      lag2_s1: s3.id, lag2_s2: s4.id,
      lag1_s1_navn: s1.navn, lag1_s2_navn: s2.navn,
      lag2_s1_navn: s3.navn, lag2_s2_navn: s4.navn,
      lag1Poeng: null, lag2Poeng: null, ferdig: false,
      ...hvilerFelt,
    });
  });
}
// ════════════════════════════════════════════════════════
// LYTTERE — delegerer til lyttere.js
export function visNesteRundeModal() {
  _krevAdmin(
    erMix() ? 'Neste kamp' : 'Neste runde',
    erMix()
      ? 'Kun administrator kan gå videre. Nye lag trekkes automatisk.'
      : 'Kun administrator kan gå videre til neste runde. Skriv inn PIN-koden.',
    () => {
      const erSiste  = app.runde >= app.maksRunder;
      const tittelEl = document.getElementById('modal-neste-tittel');
      const tekstEl  = document.getElementById('modal-neste-tekst');
      const seBtn    = document.querySelector('#modal-neste .knapp-primaer');

      if (erMix()) {
        if (tittelEl) tittelEl.textContent = erSiste ? 'Avslutte Mix & Match?' : 'Neste kamp?';
        if (tekstEl)  tekstEl.textContent  = erSiste
          ? 'Siste kamp er ferdig! Vil du se hvem som scoret mest? 🎉'
          : `Kamp ${app.runde} er ferdig. Klar for nye lag? 🎲`;
        if (seBtn) seBtn.textContent = erSiste ? 'SE RESULTATER' : 'NYE LAG →';
      } else {
        if (tittelEl) tittelEl.textContent = 'Neste runde?';
        if (tekstEl)  tekstEl.textContent  = erSiste
          ? `Runde ${app.runde} er siste runde. Vil du se resultatene og avslutte økten?`
          : `Runde ${app.runde} er ferdig. Vil du se rangeringer og forflytninger?`;
        if (seBtn) seBtn.textContent = 'SE RESULTATER';
      }

      document.getElementById('modal-neste').style.display = 'flex';
    }
  );
}
window.visNesteRundeModal = visNesteRundeModal;
export async function bekreftNesteRunde() {
  if (!db || !app.treningId) { visMelding('Økt ikke aktiv.', 'feil'); return; }
  const n = app.rangerteBaner.length;
  if (n === 0) { visMelding('Ingen baner å flytte.', 'advarsel'); return; }

  lasUI('Starter neste runde…');
  startFailSafe(async () => { await updateDoc(doc(db, SAM.TRENINGER, app.treningId), { laast: false }); });

  try {
    await lassTrening(app.runde);

    // Vis resultater for alle brukere i klubben mens admin forbereder neste runde


    const nyRunde = app.runde + 1;

    // ══════════════════════════════════════════
    // MIX A/B — separat matchmaking per gruppe
    // ══════════════════════════════════════════
    if (erMixAB()) {
      const { data: treningData } = await hentTrening();
      const { statistikkA, statistikkB } = hentMixABStatistikk(treningData);

      const banerA     = treningData?.mixAbBanerA ?? app.mixAbBanerA ?? 1;
      const banerB     = Math.max(1, (app.baneOversikt ?? []).length - banerA);
      const gruppeAIds = new Set(treningData?.mixAbGruppeA ?? []);
      const gruppeBIds = new Set(treningData?.mixAbGruppeB ?? []);

      // Hent alle spillere i rotasjonen (baner + venteliste)
      const alleSpillere = [
        ...(app.baneOversikt ?? []).flatMap(b => b.spillere ?? []),
        ...(app.venteliste   ?? []),
      ];
      // Bygg oppslag fra ventelisten — spillere lagt til midt i økten har
      // mixAbGruppe: 'A'/'B' på ventelisteobjektet men mangler i gruppeAIds/B.
      const ventelisteGruppeAB = {};
      (app.venteliste ?? []).forEach(s => {
        if (s?.id && s.mixAbGruppe) ventelisteGruppeAB[s.id] = s.mixAbGruppe;
      });
      const unikAlleAB = [...new Map(alleSpillere.map(s => [s.id, s])).values()];
      unikAlleAB.forEach(s => {
        if (gruppeAIds.has(s.id) || gruppeBIds.has(s.id)) return;
        if (ventelisteGruppeAB[s.id] === 'B') { gruppeBIds.add(s.id); return; }
        if (ventelisteGruppeAB[s.id] === 'A') { gruppeAIds.add(s.id); return; }
        if (gruppeAIds.size <= gruppeBIds.size) gruppeAIds.add(s.id);
        else gruppeBIds.add(s.id);
      });
      const spillereA = alleSpillere.filter(s => gruppeAIds.has(s.id));
      const spillereB = alleSpillere.filter(s => gruppeBIds.has(s.id));

      // Oppdater statistikk for kamper som nettopp ble spilt
      const gjeldBaneOversikt = app.baneOversikt ?? [];
      const baneHvilere = gjeldBaneOversikt
        .filter(b => (b.spillere?.length ?? 0) === 5)
        .map(b => b.spillere[4]).filter(Boolean);
      const forrigeHvilere = [...(app.venteliste ?? []), ...baneHvilere];
      const baneOversiktA = gjeldBaneOversikt.filter(b => b.baneNr <= banerA);
      const baneOversiktB = gjeldBaneOversikt.filter(b => b.baneNr > banerA);
      const baneHvilereAB_A = baneOversiktA.filter(b => (b.spillere?.length ?? 0) === 5).map(b => b.spillere[4]).filter(Boolean);
      const baneHvilereAB_B = baneOversiktB.filter(b => (b.spillere?.length ?? 0) === 5).map(b => b.spillere[4]).filter(Boolean);
      const hvilerA = [...forrigeHvilere.filter(s => gruppeAIds.has(s.id)), ...baneHvilereAB_A];
      const hvilerB = [...forrigeHvilere.filter(s => gruppeBIds.has(s.id)), ...baneHvilereAB_B];

      oppdaterMixStatistikk(
        baneOversiktA, hvilerA,
        statistikkA.playedWith, statistikkA.playedAgainst,
        statistikkA.gamesPlayed, statistikkA.sitOutCount,
        statistikkA.lastSitOutRunde, app.runde,
      );
      oppdaterMixStatistikk(
        baneOversiktB, hvilerB,
        statistikkB.playedWith, statistikkB.playedAgainst,
        statistikkB.gamesPlayed, statistikkB.sitOutCount,
        statistikkB.lastSitOutRunde, app.runde,
      );

      const res = lagMixABKampoppsett(
        spillereA, spillereB,
        statistikkA, statistikkB,
        banerA, banerB,
        nyRunde, app.poengPerKamp ?? 15,
        treningData?.mixEkstraBane != null && treningData.mixEkstraBane <= banerA ? treningData.mixEkstraBane : null,
        treningData?.mixEkstraBane != null && treningData.mixEkstraBane > banerA  ? treningData.mixEkstraBane : null,
      );

      const nyBaneOversikt = res.baneOversikt;
      const nyVenteliste   = [
        ...(res.hvilerA ?? []).map(s => ({ ...s, mixAbGruppe: 'A' })),
        ...(res.hvilerB ?? []).map(s => ({ ...s, mixAbGruppe: 'B' })),
      ];

      const batch = writeBatch(db);
      batch.update(doc(db, SAM.TRENINGER, app.treningId), {
        gjeldendRunde:         nyRunde,
        baneOversikt:          nyBaneOversikt,
        venteliste:            nyVenteliste,
        laast:                 false,
        mixAbPlayedWithA:      statistikkA.playedWith,
        mixAbPlayedAgainstA:   statistikkA.playedAgainst,
        mixAbGamesPlayedA:     statistikkA.gamesPlayed,
        mixAbSitOutCountA:     statistikkA.sitOutCount,
        mixAbLastSitOutRundeA: statistikkA.lastSitOutRunde,
        mixAbPlayedWithB:      statistikkB.playedWith,
        mixAbPlayedAgainstB:   statistikkB.playedAgainst,
        mixAbGamesPlayedB:     statistikkB.gamesPlayed,
        mixAbSitOutCountB:     statistikkB.sitOutCount,
        mixAbLastSitOutRundeB: statistikkB.lastSitOutRunde,
        mixAbGruppeA: [...gruppeAIds], mixAbGruppeB: [...gruppeBIds],
      });
      skrivMixKamper(batch, app.treningId, nyRunde, nyBaneOversikt, nyVenteliste, _getAktivKlubbId());
      await batch.commit();

      app.runde        = nyRunde;
      app.baneOversikt = nyBaneOversikt;
      app.venteliste   = nyVenteliste;
      app.mixAbGruppeA = [...gruppeAIds];
      app.mixAbGruppeB = [...gruppeBIds];
      _setKampStatusCache({});
      _oppdaterRundeUI();
      _startKampLytter();
      _naviger('baner');
      visMelding('Kamp ' + nyRunde + ' startet — nye lag!');
      return;
    }

    // ══════════════════════════════════════════
    // MIX & MATCH — smart ny lagfordeling
    // Ingen opprykk/nedrykk, ingen rating-hensyn.
    // Bruker spillehistorikk og hvile-historikk for rettferdig rotasjon.
    // ══════════════════════════════════════════
    if (erMix()) {
      // Hent oppdatert statistikk fra Firestore
      const { data: treningData } = await hentTrening();
      const { playedWith, playedAgainst, gamesPlayed, sitOutCount, lastSitOutRunde } =
        hentMixStatistikk(treningData);

      // Oppdater statistikk med kampene og hvile-runden som nettopp ble spilt
      const gjeldBaneOversikt = app.baneOversikt ?? [];
      // Inkluder spillere som hviler på banen (indeks 4 ved 5-spillers bane)
      // i tillegg til de som er på ventelisten
      const baneHvilere = gjeldBaneOversikt
        .filter(b => (b.spillere?.length ?? 0) === 5)
        .map(b => b.spillere[4])
        .filter(Boolean);
      const forrigeHvilere = [
        ...(app.venteliste ?? []),
        ...baneHvilere,
      ];
      oppdaterMixStatistikk(
        gjeldBaneOversikt, forrigeHvilere,
        playedWith, playedAgainst, gamesPlayed,
        sitOutCount, lastSitOutRunde,
        app.runde
      );

      // Alle spillere i rotasjonen — dedupliser siden 5. spiller på bane
      // er inkludert både i baneOversikt og forrigeHvilere
      const alleSpillereRaw = [
        ...(app.baneOversikt ?? []).flatMap(b => b.spillere ?? []),
        ...forrigeHvilere,
      ];
      const alleSpillere = [...new Map(alleSpillereRaw.map(s => [s.id, s])).values()];

      let nyBaneOversikt, nyVenteliste = [];
      const mp = app.poengPerKamp ?? 15;

      // Streak-statistikk for 6-spiller format — løftet ut slik at batch.update får tilgang
      let oppdatertDobbelStreak = null;
      let oppdatertDobbelTotalt = null;

      // 6-spiller mix: bruk rotasjonslogikk basert på forrige rundes resultat
      if (app.er6SpillerFormat) {
        const gjeldBane1 = gjeldBaneOversikt.find(b => b.baneNr === 1);
        const gjeldBane2 = gjeldBaneOversikt.find(b => b.baneNr === 2);

        if (!gjeldBane1 || !gjeldBane2) throw new Error('Kunne ikke finne bane 1 og 2.');

        // Les dobbelresultat fra cache
        const dobbelKampData = _getKampStatusCache()['bane1_1'];
        if (!dobbelKampData?.ferdig) {
          visMelding('Dobbel-kampen på bane 1 er ikke ferdig ennå.', 'advarsel');
          await lossTrening();
          return;
        }

        const finnSpiller = (id) => gjeldBane1.spillere.find(s => s.id === id);
        const lag1Spillere = [finnSpiller(dobbelKampData.lag1_s1), finnSpiller(dobbelKampData.lag1_s2)].filter(Boolean);
        const lag2Spillere = [finnSpiller(dobbelKampData.lag2_s1), finnSpiller(dobbelKampData.lag2_s2)].filter(Boolean);

        const vinnerId = dobbelKampData.lag1Poeng > dobbelKampData.lag2Poeng ? 1
                       : dobbelKampData.lag2Poeng > dobbelKampData.lag1Poeng ? 2
                       : 1;

        // Hent streak-statistikk fra Firestore og send inn i rotasjonslogikken
        const { dobbelStreak, dobbelTotalt } = hent6SpillerStreak(treningData);

        const { baneOversikt: ny6Baner } = neste6SpillerRunde(
          { lag1Spillere, lag2Spillere, vinnerId },
          gjeldBane2.spillere,
          playedWith,
          dobbelStreak,
          dobbelTotalt,
          mp
        );

        // Oppdater streak in-place basert på hvem som spiller dobbel/singel neste runde
        const nesteDobbelSpl = ny6Baner[0]?.spillere ?? [];
        const nesteSingelSpl = ny6Baner[1]?.spillere ?? [];
        oppdater6SpillerStreak(nesteDobbelSpl, nesteSingelSpl, dobbelStreak, dobbelTotalt);

        // Lagre de oppdaterte verdiene slik at batch.update kan bruke dem
        oppdatertDobbelStreak = dobbelStreak;
        oppdatertDobbelTotalt = dobbelTotalt;

        nyBaneOversikt = ny6Baner;
      } else {
        const brukFast = treningData?.mixRotasjonsModus === MIX_ROTASJON_FAST
          && Array.isArray(treningData?.mixRotasjonSpillere)
          && treningData.mixRotasjonSpillere.length === 7;

        if (brukFast) {
          const resultat = lagFastMix7Oppsett(
            treningData.mixRotasjonSpillere,
            nyRunde,
            mp
          );
          nyBaneOversikt = resultat.baneOversikt;
          nyVenteliste   = resultat.hviler ?? [];
        } else {
          const resultat = lagMixKampoppsett(
            alleSpillere,
            playedWith, playedAgainst, gamesPlayed,
            sitOutCount, lastSitOutRunde,
            app.baneOversikt.length,
            nyRunde,
            mp,
            treningData?.mixEkstraBane ?? null,
          );
          nyBaneOversikt = resultat.baneOversikt;
          nyVenteliste   = resultat.hviler ?? [];
        }
      }

      const batch = writeBatch(db);
      batch.update(doc(db, SAM.TRENINGER, app.treningId), {
        gjeldendRunde:       nyRunde,
        baneOversikt:        nyBaneOversikt,
        venteliste:          nyVenteliste,
        laast:               false,
        // Lagre all oppdatert statistikk til Firestore
        mixPlayedWith:       playedWith,
        mixPlayedAgainst:    playedAgainst,
        mixGamesPlayed:      gamesPlayed,
        mixSitOutCount:      sitOutCount,
        mixLastSitOutRunde:  lastSitOutRunde,
        // 6-spiller streak — kun satt for er6SpillerFormat, ellers null (ignoreres)
        ...(oppdatertDobbelStreak !== null ? {
          mix6DobbelStreak: oppdatertDobbelStreak,
          mix6DobbelTotalt: oppdatertDobbelTotalt,
        } : {}),
      });
      // Mix: én kamp per bane per runde — lagene er allerede trukket i nyBaneOversikt
      skrivMixKamper(batch, app.treningId, nyRunde, nyBaneOversikt, nyVenteliste, _getAktivKlubbId());
      await batch.commit();

      app.runde        = nyRunde;
      app.baneOversikt = nyBaneOversikt;
      app.venteliste   = nyVenteliste;
      _setKampStatusCache({});
      _oppdaterRundeUI();
      _startKampLytter();
      _naviger('baner');
      visMelding('Runde ' + nyRunde + ' startet — nye lag!');
      return;
    }

    // ══════════════════════════════════════════
    // KVELDSTURNERING — innledningsfase
    // ══════════════════════════════════════════
    if (erKval() && app.kvalFase === 'innledning') {
      const { data: treningData } = await hentTrening();
      const statistikkA = {
        playedWith:      treningData?.kvalPlayedWithA      ?? {},
        playedAgainst:   treningData?.kvalPlayedAgainstA   ?? {},
        gamesPlayed:     treningData?.kvalGamesPlayedA     ?? {},
        sitOutCount:     treningData?.kvalSitOutCountA     ?? {},
        lastSitOutRunde: treningData?.kvalLastSitOutRundeA ?? {},
      };
      const statistikkB = {
        playedWith:      treningData?.kvalPlayedWithB      ?? {},
        playedAgainst:   treningData?.kvalPlayedAgainstB   ?? {},
        gamesPlayed:     treningData?.kvalGamesPlayedB     ?? {},
        sitOutCount:     treningData?.kvalSitOutCountB     ?? {},
        lastSitOutRunde: treningData?.kvalLastSitOutRundeB ?? {},
      };
      const banerA     = treningData?.kvalBanerA ?? Math.ceil((app.baneOversikt ?? []).length / 2);
      const banerB     = Math.max(1, (app.baneOversikt ?? []).length - banerA);
      const gruppeAIds = new Set(treningData?.kvalGruppeA ?? []);
      const gruppeBIds = new Set(treningData?.kvalGruppeB ?? []);

      // Nye spillere som er lagt til etter oppstart og ikke er i noen gruppe ennå
      const alleSpillere = [
        ...(app.baneOversikt ?? []).flatMap(b => b.spillere ?? []),
        ...(app.venteliste   ?? []),
      ];
      // Bygg oppslag fra ventelisten — spillere lagt til midt i økten har
      // kvalGruppe: 'A'/'B' på ventelisteobjektet men mangler i gruppeAIds/B.
      const ventelisteGruppe = {};
      (app.venteliste ?? []).forEach(s => {
        if (s?.id && s.kvalGruppe) ventelisteGruppe[s.id] = s.kvalGruppe;
      });
      const unikAlleSpillere = [...new Map(alleSpillere.map(s => [s.id, s])).values()];
      unikAlleSpillere.forEach(s => {
        if (gruppeAIds.has(s.id) || gruppeBIds.has(s.id)) return;
        if (ventelisteGruppe[s.id] === 'B') { gruppeBIds.add(s.id); return; }
        if (ventelisteGruppe[s.id] === 'A') { gruppeAIds.add(s.id); return; }
        if (gruppeAIds.size <= gruppeBIds.size) gruppeAIds.add(s.id);
        else gruppeBIds.add(s.id);
      });
      const spillereA = alleSpillere.filter(s => gruppeAIds.has(s.id));
      const spillereB = alleSpillere.filter(s => gruppeBIds.has(s.id));
      const baneOversiktA = (app.baneOversikt ?? []).filter(b => b.baneNr <= banerA);
      const baneOversiktB = (app.baneOversikt ?? []).filter(b => b.baneNr > banerA);
      const baneHvilereA = baneOversiktA.filter(b => (b.spillere?.length ?? 0) === 5).map(b => b.spillere[4]).filter(Boolean);
      const baneHvilereB = baneOversiktB.filter(b => (b.spillere?.length ?? 0) === 5).map(b => b.spillere[4]).filter(Boolean);
      const hvilerA = [...(app.venteliste ?? []).filter(s => gruppeAIds.has(s.id)), ...baneHvilereA];
      const hvilerB = [...(app.venteliste ?? []).filter(s => gruppeBIds.has(s.id)), ...baneHvilereB];
      oppdaterMixStatistikk(baneOversiktA, hvilerA, statistikkA.playedWith, statistikkA.playedAgainst, statistikkA.gamesPlayed, statistikkA.sitOutCount, statistikkA.lastSitOutRunde, app.runde);
      oppdaterMixStatistikk(baneOversiktB, hvilerB, statistikkB.playedWith, statistikkB.playedAgainst, statistikkB.gamesPlayed, statistikkB.sitOutCount, statistikkB.lastSitOutRunde, app.runde);
      const res = lagMixABKampoppsett(spillereA, spillereB, statistikkA, statistikkB, banerA, banerB, nyRunde, app.poengPerKamp ?? 15,
        treningData?.mixEkstraBane != null && treningData.mixEkstraBane <= banerA ? treningData.mixEkstraBane : null,
        treningData?.mixEkstraBane != null && treningData.mixEkstraBane > banerA  ? treningData.mixEkstraBane : null,
      );
      const nyBaneOversikt = res.baneOversikt;
      const nyVenteliste   = [
        ...(res.hvilerA ?? []).map(s => ({ ...s, kvalGruppe: 'A' })),
        ...(res.hvilerB ?? []).map(s => ({ ...s, kvalGruppe: 'B' })),
      ];
      const batch = writeBatch(db);
      batch.update(doc(db, SAM.TRENINGER, app.treningId), {
        gjeldendRunde: nyRunde, baneOversikt: nyBaneOversikt, venteliste: nyVenteliste, laast: false,
        kvalGruppeA: [...gruppeAIds], kvalGruppeB: [...gruppeBIds],
        kvalPlayedWithA: statistikkA.playedWith, kvalPlayedAgainstA: statistikkA.playedAgainst,
        kvalGamesPlayedA: statistikkA.gamesPlayed, kvalSitOutCountA: statistikkA.sitOutCount,
        kvalLastSitOutRundeA: statistikkA.lastSitOutRunde,
        kvalPlayedWithB: statistikkB.playedWith, kvalPlayedAgainstB: statistikkB.playedAgainst,
        kvalGamesPlayedB: statistikkB.gamesPlayed, kvalSitOutCountB: statistikkB.sitOutCount,
        kvalLastSitOutRundeB: statistikkB.lastSitOutRunde,
      });
      skrivMixKamper(batch, app.treningId, nyRunde, nyBaneOversikt, nyVenteliste, _getAktivKlubbId());
      await batch.commit();
      app.runde = nyRunde; app.baneOversikt = nyBaneOversikt; app.venteliste = nyVenteliste;
      app.kvalGruppeA = [...gruppeAIds]; app.kvalGruppeB = [...gruppeBIds];
      _setKampStatusCache({}); _oppdaterRundeUI(); _startKampLytter(); _naviger('baner');
      visMelding('Runde ' + nyRunde + ' startet — nye lag!');
      return;
    }

    // ══════════════════════════════════════════
    // KVELDSTURNERING — sluttfase
    // ══════════════════════════════════════════
    if (erKval() && app.kvalFase === 'sluttfase') {
      const { data: treningData } = await hentTrening();
      const toppIds = new Set(treningData?.kvalToppgruppe ?? []);
      const bunnIds = new Set(treningData?.kvalBunngruppe ?? []);
      const statistikkA = {
        playedWith:      treningData?.kvalPlayedWithA      ?? {},
        playedAgainst:   treningData?.kvalPlayedAgainstA   ?? {},
        gamesPlayed:     treningData?.kvalGamesPlayedA     ?? {},
        sitOutCount:     treningData?.kvalSitOutCountA     ?? {},
        lastSitOutRunde: treningData?.kvalLastSitOutRundeA ?? {},
      };
      const statistikkB = {
        playedWith:      treningData?.kvalPlayedWithB      ?? {},
        playedAgainst:   treningData?.kvalPlayedAgainstB   ?? {},
        gamesPlayed:     treningData?.kvalGamesPlayedB     ?? {},
        sitOutCount:     treningData?.kvalSitOutCountB     ?? {},
        lastSitOutRunde: treningData?.kvalLastSitOutRundeB ?? {},
      };
      const alleSpillere = [
        ...(app.baneOversikt ?? []).flatMap(b => b.spillere ?? []),
        ...(app.venteliste   ?? []),
      ];
      const spillereTopp = alleSpillere.filter(s => toppIds.has(s.id));
      const spillereBunn = alleSpillere.filter(s => bunnIds.has(s.id));
      const banerA = Math.max(1, Math.round((app.baneOversikt ?? []).length * spillereTopp.length / (spillereTopp.length + spillereBunn.length)));
      const banerB = Math.max(1, (app.baneOversikt ?? []).length - banerA);
      const baneOversiktA = (app.baneOversikt ?? []).filter(b => b.baneNr <= banerA);
      const baneOversiktB = (app.baneOversikt ?? []).filter(b => b.baneNr > banerA);
      const baneHvilereAS = baneOversiktA.filter(b => (b.spillere?.length ?? 0) === 5).map(b => b.spillere[4]).filter(Boolean);
      const baneHvilereBS = baneOversiktB.filter(b => (b.spillere?.length ?? 0) === 5).map(b => b.spillere[4]).filter(Boolean);
      const hvilerA = [...(app.venteliste ?? []).filter(s => toppIds.has(s.id)), ...baneHvilereAS];
      const hvilerB = [...(app.venteliste ?? []).filter(s => bunnIds.has(s.id)), ...baneHvilereBS];
      oppdaterMixStatistikk(baneOversiktA, hvilerA, statistikkA.playedWith, statistikkA.playedAgainst, statistikkA.gamesPlayed, statistikkA.sitOutCount, statistikkA.lastSitOutRunde, app.runde);
      oppdaterMixStatistikk(baneOversiktB, hvilerB, statistikkB.playedWith, statistikkB.playedAgainst, statistikkB.gamesPlayed, statistikkB.sitOutCount, statistikkB.lastSitOutRunde, app.runde);
      const res = lagMixABKampoppsett(spillereTopp, spillereBunn, statistikkA, statistikkB, banerA, banerB, nyRunde, app.poengPerKamp ?? 15,
        treningData?.mixEkstraBane != null && treningData.mixEkstraBane <= banerA ? treningData.mixEkstraBane : null,
        treningData?.mixEkstraBane != null && treningData.mixEkstraBane > banerA  ? treningData.mixEkstraBane : null,
      );
      const nyBaneOversikt = res.baneOversikt;
      const nyVenteliste   = [
        ...(res.hvilerA ?? []).map(s => ({ ...s, kvalSluttGruppe: 'topp' })),
        ...(res.hvilerB ?? []).map(s => ({ ...s, kvalSluttGruppe: 'bunn' })),
      ];
      const batch = writeBatch(db);
      batch.update(doc(db, SAM.TRENINGER, app.treningId), {
        gjeldendRunde: nyRunde, baneOversikt: nyBaneOversikt, venteliste: nyVenteliste, laast: false,
        kvalToppgruppe: [...toppIds], kvalBunngruppe: [...bunnIds],
        kvalPlayedWithA: statistikkA.playedWith, kvalPlayedAgainstA: statistikkA.playedAgainst,
        kvalGamesPlayedA: statistikkA.gamesPlayed, kvalSitOutCountA: statistikkA.sitOutCount,
        kvalLastSitOutRundeA: statistikkA.lastSitOutRunde,
        kvalPlayedWithB: statistikkB.playedWith, kvalPlayedAgainstB: statistikkB.playedAgainst,
        kvalGamesPlayedB: statistikkB.gamesPlayed, kvalSitOutCountB: statistikkB.sitOutCount,
        kvalLastSitOutRundeB: statistikkB.lastSitOutRunde,
      });
      skrivMixKamper(batch, app.treningId, nyRunde, nyBaneOversikt, nyVenteliste, _getAktivKlubbId());
      await batch.commit();
      app.runde = nyRunde; app.baneOversikt = nyBaneOversikt; app.venteliste = nyVenteliste;
      app.kvalToppgruppe = [...toppIds]; app.kvalBunngruppe = [...bunnIds];
      _setKampStatusCache({}); _oppdaterRundeUI(); _startKampLytter(); _naviger('baner');
      visMelding('Runde ' + nyRunde + ' — opprykksrunde startet!');
      return;
    }

    // ══════════════════════════════════════════
    // KONKURRANSE — 6-spiller rotasjon og standard opprykk/nedrykk
    // ══════════════════════════════════════════
    if (app.er6SpillerFormat) {
      const gjeldBane1 = (app.baneOversikt ?? []).find(b => b.baneNr === 1);
      const gjeldBane2 = (app.baneOversikt ?? []).find(b => b.baneNr === 2);
      const mp = gjeldBane1?.maksPoeng ?? gjeldBane2?.maksPoeng ?? app.poengPerKamp ?? 15;

      if (!gjeldBane1 || !gjeldBane2) throw new Error('Kunne ikke finne bane 1 og 2.');

      // ── Les kampresultat fra dobbelkampen (bane 1, kamp 1) ──
      const dobbelKampData = _getKampStatusCache()['bane1_1'];
      if (!dobbelKampData?.ferdig) {
        visMelding('Dobbel-kampen på bane 1 er ikke ferdig ennå.', 'advarsel');
        await lossTrening();
        return;
      }

      const finnSpiller = (id) => gjeldBane1.spillere.find(s => s.id === id);
      const lag1Spillere = [finnSpiller(dobbelKampData.lag1_s1), finnSpiller(dobbelKampData.lag1_s2)].filter(Boolean);
      const lag2Spillere = [finnSpiller(dobbelKampData.lag2_s1), finnSpiller(dobbelKampData.lag2_s2)].filter(Boolean);

      if (lag1Spillere.length < 2 || lag2Spillere.length < 2) throw new Error('Kunne ikke rekonstruere lag fra kampdata.');

      const vinnerId = dobbelKampData.lag1Poeng > dobbelKampData.lag2Poeng ? 1
                     : dobbelKampData.lag2Poeng > dobbelKampData.lag1Poeng ? 2
                     : 1; // uavgjort: lag1 som vinner (arbitrært)

      const singelSpillere = gjeldBane2.spillere;

      // Kjør rotasjonslogikken — ingen playedWith/streak i konkurranse
      const { baneOversikt } = neste6SpillerRunde(
        { lag1Spillere, lag2Spillere, vinnerId },
        singelSpillere,
        {}, {}, {},
        mp
      );

      const batch = writeBatch(db);
      batch.update(doc(db, SAM.TRENINGER, app.treningId), {
        gjeldendRunde: nyRunde,
        baneOversikt,
        venteliste:    [],
        laast:         false,
      });
      baneOversikt.forEach(bane =>
        skrivKamper(batch, app.treningId, nyRunde, bane.baneNr, bane.spillere, bane.erSingel ?? false, bane.erDobbel ?? false, _getAktivKlubbId())
      );
      await batch.commit();

      app.runde        = nyRunde;
      app.baneOversikt = baneOversikt;
      app.venteliste   = [];
      _setKampStatusCache({});
      _oppdaterRundeUI();
      _startKampLytter();
      _naviger('baner');
      visMelding('Runde ' + nyRunde + ' startet!');
      return;
    }

    // ══════════════════════════════════════════
    // STANDARD AMERICANO — forfremmelse/degradering
    // ══════════════════════════════════════════

    // Filtrer ut ekskluderte spillere fra alle baner og venteliste
    const ekskl = app.ekskluderteIds ?? new Set();

    // Behold midtsjiktet (alle unntatt topp og bunn) fra forrige runde
    const neste = app.rangerteBaner.map(b => {
      // Hent maksPoeng fra gjeldende baneOversikt så det ikke mistes ved ny runde
      const gjeldendeBane = (app.baneOversikt ?? []).find(ob => ob.baneNr === b.baneNr);
      return {
        baneNr:    b.baneNr,
        maksPoeng: gjeldendeBane?.maksPoeng ?? (app.poengPerKamp ?? 17),
        // For 4-spillerbane: behold plass 2 og 3 (index 1,2)
        // For 5-spillerbane: behold plass 2, 3 og 4 (index 1,2,3)
        spillere: (b.rangert ?? [])
          .filter((_, ri) => ri > 0 && ri < (b.rangert.length - 1))
          .map(r => (b.spillere ?? []).find(s => s.id === r.spillerId))
          .filter(s => s && !ekskl.has(s.id)),
      };
    });

    // Fjern ekskluderte fra venteliste
    const nyVenteliste = (app.venteliste ?? []).filter(s => !ekskl.has(s.id));

    for (let i = 0; i < app.rangerteBaner.length; i++) {
      const bane    = app.rangerteBaner[i];
      const r       = bane?.rangert ?? [];
      if (r.length < 4) continue;
      const sist    = r.length - 1;
      // finn() returnerer null for ekskluderte spillere — de hoppes over i forflytning
      const finn    = (rang) => { const s = (bane.spillere ?? []).find(s => s.id === r[rang]?.spillerId); return s && !ekskl.has(s.id) ? s : null; };
      const erForst = i === 0;
      const erSist  = i === n - 1;

      if (n === 1) {
        // Én bane: topp og bunn blir — evt. bytt siste mot venteliste
        const topp = finn(0); if (topp) neste[0].spillere.push(topp);
        if (nyVenteliste.length > 0) {
          const inn = nyVenteliste.shift();
          if (inn) neste[0].spillere.push(inn);
          const bunn = finn(sist); if (bunn) nyVenteliste.push(bunn);
        } else {
          const bunn = finn(sist); if (bunn) neste[0].spillere.push(bunn);
        }
      } else if (!erForst && !erSist) {
        const opp = finn(0);    if (opp) neste[i-1].spillere.push(opp);
        const ned = finn(sist); if (ned) neste[i+1].spillere.push(ned);
      } else if (erForst) {
        const opp = finn(0); if (opp) neste[0].spillere.push(opp);
        if (n > 1) { const ned = finn(sist); if (ned) neste[1].spillere.push(ned); }
      } else {
        if (n > 1) { const opp = finn(0); if (opp) neste[n-2].spillere.push(opp); }
        if (nyVenteliste.length > 0) {
          const inn = nyVenteliste.shift();
          if (inn) neste[n-1].spillere.push(inn);
          const ut = finn(sist); if (ut) nyVenteliste.push(ut);
        } else {
          const ned = finn(sist); if (ned) neste[n-1].spillere.push(ned);
        }
      }
    }

    // Valider at alle baner har 4 eller 5 spillere — stopp hvis ikke
    const ugyldigBaneNeste = neste.find(b => b.spillere.length < 4 || b.spillere.length > 5);
    if (ugyldigBaneNeste) {
      throw new Error(
        `Bane ${ugyldigBaneNeste.baneNr} fikk ${ugyldigBaneNeste.spillere.length} spillere etter forflytning. ` +
        `Kontroller at antall spillere er delelig med 4 (eller gir 5-spillerbaner).`
      );
    }

    const baneOversikt = neste.map(b => ({
      baneNr:    b.baneNr,
      maksPoeng: b.maksPoeng, // bevares fra runde til runde
      spillere:  b.spillere.filter(Boolean).map(s => ({
        id: s.id, navn: s.navn ?? 'Ukjent', rating: s.rating ?? STARTRATING,
      })),
    }));

    const batch = writeBatch(db);
    batch.update(doc(db, SAM.TRENINGER, app.treningId), {
      gjeldendRunde:  nyRunde,
      baneOversikt,
      venteliste:     nyVenteliste,
      ekskluderteIds: [...ekskl],   // bevar liste slik andre enheter også respekterer den
      laast:          false,
      adminSkjerm:    'baner',  // atomisk med ny runde — lyttere navigerer til baner
    });
    baneOversikt.forEach(bane =>
      skrivKamper(batch, app.treningId, nyRunde, bane.baneNr, bane.spillere, false, false, _getAktivKlubbId())
    );
    await batch.commit();

    app.runde        = nyRunde;
    app.baneOversikt = baneOversikt;
    app.venteliste   = nyVenteliste;
    _setKampStatusCache({});
    _oppdaterRundeUI();
    _startKampLytter();
    _naviger('baner');
    visMelding('Runde ' + nyRunde + ' startet!');
  } catch (e) {
    console.error('[bekreftNesteRunde]', e);
    visMelding(e?.message ?? 'Feil ved neste runde.', 'feil');
    if (!e?.message?.includes('jobber akkurat nå') && !e?.message?.includes('oppdatert av en annen')) {
      await lossTrening();
    }
  } finally {
    stoppFailSafe();
    frigiUI();
  }
}
window.bekreftNesteRunde = bekreftNesteRunde;
export function visAvsluttModal() {
  _krevAdmin(
    'Avslutt økt',
    erMix()
      ? 'Kun administrator kan avslutte Mix & Match-økten.'
      : 'Kun administrator kan avslutte økten og oppdatere ratingene. Skriv inn PIN-koden.',
    () => {
      // Oppdater modal-tekst basert på modus
      const tekstEl = document.getElementById('modal-avslutt-tekst');
      if (tekstEl) {
        tekstEl.textContent = erMix()
          ? 'Dette avslutter Mix & Match-økten og beregner sluttrangeringen. Ingen ratingendringer.'
          : erUtenRating()
            ? 'Dette avslutter økten og beregner sluttrangeringen. Økten er uten rating — ingen ratingendringer. Kan ikke angres.'
            : 'Dette beregner sluttrangeringen og oppdaterer alle spilleres rating. Kan ikke angres.';
      }
      document.getElementById('modal-avslutt').style.display = 'flex';
    }
  );
}
window.visAvsluttModal = visAvsluttModal;
export async function avsluttTreningUI() {
  if (!db || !app.treningId) { visMelding('Økt ikke aktiv.', 'feil'); return; }
  document.getElementById('modal-avslutt').style.display = 'none';
  document.getElementById('modal-neste').style.display   = 'none';

  lasUI('Avslutter økt…');
  startFailSafe(async () => { await updateDoc(doc(db, SAM.TRENINGER, app.treningId), { laast: false }); });

  try {
    // Lås treningsdokumentet — forhindrer at to admin-er avslutter samtidig
    // Rundekonflikt-sjekk ikke nødvendig her (avslutning er alltid gyldig)
    const låstData = await lassTrening(null);

    // Rating-valget er låst ved øktstart og leses fra dokumentet (ikke fra
    // minnet på denne enheten). Eldre økter uten feltet gir rating som før.
    const ratingAktiv = erKonkurranseModus() && låstData?.ratingAktiv !== false;
    const ingenRating = !ratingAktiv;

    // ── Hent ALLE kamper for hele økten (alle runder) ────
    // Elo beregnes per kamp sekvensielt, så vi trenger alle runder.
    const kamperSnap = await getDocs(
      query(collection(db, SAM.KAMPER),
        where('treningId', '==', app.treningId)
      )
    );
    const alleKamper = kamperSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Finn alle fullførte runder (kamper med registrerte poeng).
    // Beskytter mot runder som er satt opp men ikke spilt.
    // Best av 3: krev bekreftet=true for å telle i rating; Americano: ferdig holder
    const harPoeng = k => k != null && k.lag1Poeng != null && k.lag2Poeng != null
      && (app.scoringsFormat !== 'best_of_3' || k.bekreftet === true);
    const alleKamperMedPoeng = alleKamper.filter(harPoeng);

    if (alleKamperMedPoeng.length === 0) {
      visMelding('Ingen kamper med registrerte poeng funnet. Sjekk at poeng er registrert.', 'advarsel');
      await lossTrening();
      return;
    }

    // ── Beregn sluttrangering på tvers av ALLE fullførte runder ──────────
    // En runde regnes som fullført kun hvis ALLE kampene i runden har registrerte poeng.
    const alleRunder = [...new Set(alleKamper.map(k => k.rundeNr))];
    const fullforteRunder = alleRunder
      .filter(rundeNr => {
        const kamperIRunde = alleKamper.filter(k => k.rundeNr === rundeNr);
        return kamperIRunde.some(harPoeng);
      })
      .sort((a, b) => a - b);

    const baneNrListe = [...new Set(alleKamper
      .filter(k => fullforteRunder.includes(k.rundeNr))
      .map(k => k.baneNr))].sort();
    const spillerTotaler = {};

    // Beregn statistikk direkte fra kamp-dokumentene ved å matche spillerId mot lag1/lag2.
    // Dette unngår avhengighet av PARTER-indekser og er alltid korrekt uansett spillerrekkefølge.
    fullforteRunder.forEach(rundeNr => {
      const kamperIRunde = alleKamper.filter(k => k.rundeNr === rundeNr && harPoeng(k));
      kamperIRunde.forEach(kamp => {
        // Hent alle spillere i denne kampen med id og navn
        const lag1 = [
          kamp.lag1_s1 ? { id: kamp.lag1_s1, navn: kamp.lag1_s1_navn ?? 'Ukjent', lag: 1 } : null,
          kamp.lag1_s2 ? { id: kamp.lag1_s2, navn: kamp.lag1_s2_navn ?? 'Ukjent', lag: 1 } : null,
        ].filter(Boolean);
        const lag2 = [
          kamp.lag2_s1 ? { id: kamp.lag2_s1, navn: kamp.lag2_s1_navn ?? 'Ukjent', lag: 2 } : null,
          kamp.lag2_s2 ? { id: kamp.lag2_s2, navn: kamp.lag2_s2_navn ?? 'Ukjent', lag: 2 } : null,
        ].filter(Boolean);

        const lag1Vant = kamp.lag1Poeng > kamp.lag2Poeng;
        const lag2Vant = kamp.lag2Poeng > kamp.lag1Poeng;

        [...lag1, ...lag2].forEach(spiller => {
          if (!spiller?.id) return;
          if (!spillerTotaler[spiller.id]) {
            spillerTotaler[spiller.id] = { spillerId: spiller.id, navn: spiller.navn, seire: 0, kamper: 0, for: 0, imot: 0, diff: 0 };
          }
          const erLag1 = spiller.lag === 1;
          const mine  = erLag1 ? kamp.lag1Poeng : kamp.lag2Poeng;
          const deres = erLag1 ? kamp.lag2Poeng : kamp.lag1Poeng;
          if ((erLag1 && lag1Vant) || (!erLag1 && lag2Vant)) {
            spillerTotaler[spiller.id].seire += 1;
          }
          spillerTotaler[spiller.id].kamper += 1;
          spillerTotaler[spiller.id].for    += mine;
          spillerTotaler[spiller.id].imot   += deres;
          spillerTotaler[spiller.id].diff   += mine - deres;
        });

        // Hvilende spiller får snittpoeng men ingen seir
        if (kamp.hviler_id) {
          if (!spillerTotaler[kamp.hviler_id]) {
            spillerTotaler[kamp.hviler_id] = { spillerId: kamp.hviler_id, navn: kamp.hviler_navn ?? 'Ukjent', seire: 0, kamper: 0, for: 0, imot: 0, diff: 0 };
          }
          const hvilPoeng = kamp.hvilerPoeng ?? Math.ceil((kamp.lag1Poeng + kamp.lag2Poeng) / 2);
          spillerTotaler[kamp.hviler_id].for  += hvilPoeng;
          spillerTotaler[kamp.hviler_id].diff += hvilPoeng;
        }
      });
    });

    // Sluttrangering:
    // KONKURRANSE — basert på SISTE fullførte runde (bane-plassering med opprykk/nedrykk)
    // MIX         — basert på AKKUMULERT statistikk fra alle fullførte runder

    let rangerteBaner;

    if (erMix()) {
      // Mix: sorter alle spillere etter total-statistikk på tvers av alle runder
      const alle = Object.values(spillerTotaler)
        .sort((a, b) => b.for - a.for || b.seire - a.seire || b.diff - a.diff || Math.random() - 0.5);
      rangerteBaner = [{ baneNr: 1, erSingel: false, rangert: alle.map((s, i) => ({ ...s, baneRang: i + 1 })) }];

    } else if (erKval()) {
      // Kval: sorter per sluttfase-gruppe (toppgruppe og bunngruppe separat)
      // Kun sluttfase-kamper teller for sluttrangeringen
      const toppIds = new Set(app.kvalToppgruppe ?? []);
      const bunnIds = new Set(app.kvalBunngruppe ?? []);

      // Kun kamper fra sluttfasen — bruk kvalSluttfaseStartRunde som grense
      const startRunde = app.kvalSluttfaseStartRunde ?? null;
      const sluttfaseKamper = alleKamper.filter(k =>
        harPoeng(k) && startRunde !== null && k.rundeNr >= startRunde
      );

      const sluttTotaler = {};
      sluttfaseKamper.forEach(kamp => {
        const lag1 = [
          kamp.lag1_s1 ? { id: kamp.lag1_s1, navn: kamp.lag1_s1_navn ?? 'Ukjent', lag: 1 } : null,
          kamp.lag1_s2 ? { id: kamp.lag1_s2, navn: kamp.lag1_s2_navn ?? 'Ukjent', lag: 1 } : null,
        ].filter(Boolean);
        const lag2 = [
          kamp.lag2_s1 ? { id: kamp.lag2_s1, navn: kamp.lag2_s1_navn ?? 'Ukjent', lag: 2 } : null,
          kamp.lag2_s2 ? { id: kamp.lag2_s2, navn: kamp.lag2_s2_navn ?? 'Ukjent', lag: 2 } : null,
        ].filter(Boolean);
        const lag1Vant = kamp.lag1Poeng > kamp.lag2Poeng;
        const lag2Vant = kamp.lag2Poeng > kamp.lag1Poeng;
        [...lag1, ...lag2].forEach(spiller => {
          if (!spiller?.id) return;
          if (!sluttTotaler[spiller.id]) {
            sluttTotaler[spiller.id] = { spillerId: spiller.id, navn: spiller.navn, seire: 0, kamper: 0, for: 0, imot: 0, diff: 0 };
          }
          const erLag1 = spiller.lag === 1;
          const mine   = erLag1 ? kamp.lag1Poeng : kamp.lag2Poeng;
          const deres  = erLag1 ? kamp.lag2Poeng : kamp.lag1Poeng;
          if ((erLag1 && lag1Vant) || (!erLag1 && lag2Vant)) sluttTotaler[spiller.id].seire += 1;
          sluttTotaler[spiller.id].kamper += 1;
          sluttTotaler[spiller.id].for    += mine;
          sluttTotaler[spiller.id].imot   += deres;
          sluttTotaler[spiller.id].diff   += mine - deres;
        });
        // Hvilende spiller på sluttfasekamp — gir snittpoeng, ingen seir
        if (kamp.hviler_id) {
          if (!sluttTotaler[kamp.hviler_id]) {
            sluttTotaler[kamp.hviler_id] = { spillerId: kamp.hviler_id, navn: kamp.hviler_navn ?? 'Ukjent', seire: 0, kamper: 0, for: 0, imot: 0, diff: 0 };
          }
          const hvp = kamp.hvilerPoeng ?? Math.ceil((kamp.lag1Poeng + kamp.lag2Poeng) / 2);
          sluttTotaler[kamp.hviler_id].for  += hvp;
          sluttTotaler[kamp.hviler_id].diff += hvp;
        }
      });

      // ── FIX: Tildel gruppe til spillere lagt til etter sluttfasestart ──
      // Spillere som ble lagt til etter at sluttfasen ble trigget er ikke i
      // toppIds/bunnIds, men har kampdata i sluttTotaler. Uten tildelingen
      // faller de ut av sorterGruppe() og vises ikke i sluttabellen.
      Object.keys(sluttTotaler).forEach(id => {
        if (!toppIds.has(id) && !bunnIds.has(id)) {
          if (toppIds.size <= bunnIds.size) toppIds.add(id);
          else bunnIds.add(id);
        }
      });

      // ── FIX: Inkluder spillere i toppIds/bunnIds som aldri spilte en kamp ──
      // Dette gjelder f.eks. spillere som hviler gjennom hele sluttfasen.
      // De skal vises med 0 kamper i riktig gruppe, ikke utelates.
      [...toppIds, ...bunnIds].forEach(id => {
        if (!sluttTotaler[id]) {
          const funnet =
            (app.baneOversikt ?? []).flatMap(b => b.spillere ?? []).find(s => s.id === id)
            ?? (app.venteliste ?? []).find(s => s.id === id)
            ?? (app.spillere   ?? []).find(s => s.id === id);
          sluttTotaler[id] = {
            spillerId: id,
            navn:      funnet?.navn ?? 'Ukjent',
            seire: 0, kamper: 0, for: 0, imot: 0, diff: 0,
          };
        }
      });

      const sorterGruppe = ids => Object.values(sluttTotaler)
        .filter(s => ids.has(s.spillerId))
        .sort((a, b) => b.for - a.for || b.seire - a.seire || b.diff - a.diff);

      const toppRangert = sorterGruppe(toppIds);
      const bunnRangert = sorterGruppe(bunnIds);

      // To virtuelle «baner» — én for toppgruppe, én for bunngruppe
      rangerteBaner = [
        { baneNr: 1, erSingel: false, kvalGruppe: 'topp', rangert: toppRangert.map((s, i) => ({ ...s, baneRang: i + 1 })) },
        { baneNr: 2, erSingel: false, kvalGruppe: 'bunn', rangert: bunnRangert.map((s, i) => ({ ...s, baneRang: i + 1 })) },
      ];

    } else {
      // Konkurranse: bruk siste runde der ALLE kampene har poeng.
      // (Tidligere holdt det med én kamp — da falt spillere på baner uten
      //  poeng ut av sluttrangeringen og fikk ingen rating/resultat.)
      // Finnes ingen komplett runde, brukes siste runde med poeng som før.
      const komplettRunder = fullforteRunder.filter(rNr =>
        alleKamper.filter(k => k.rundeNr === rNr).every(harPoeng)
      );
      const sisteFullforteRunde = komplettRunder.length
        ? komplettRunder[komplettRunder.length - 1]
        : fullforteRunder[fullforteRunder.length - 1];
      const kamperSisteRunde = alleKamper.filter(k => k.rundeNr === sisteFullforteRunde && harPoeng(k));

      const sisteRundeTotaler = {};
      kamperSisteRunde.forEach(kamp => {
        const lag1 = [
          kamp.lag1_s1 ? { id: kamp.lag1_s1, navn: kamp.lag1_s1_navn ?? 'Ukjent', lag: 1 } : null,
          kamp.lag1_s2 ? { id: kamp.lag1_s2, navn: kamp.lag1_s2_navn ?? 'Ukjent', lag: 1 } : null,
        ].filter(Boolean);
        const lag2 = [
          kamp.lag2_s1 ? { id: kamp.lag2_s1, navn: kamp.lag2_s1_navn ?? 'Ukjent', lag: 2 } : null,
          kamp.lag2_s2 ? { id: kamp.lag2_s2, navn: kamp.lag2_s2_navn ?? 'Ukjent', lag: 2 } : null,
        ].filter(Boolean);
        const lag1Vant = kamp.lag1Poeng > kamp.lag2Poeng;
        const lag2Vant = kamp.lag2Poeng > kamp.lag1Poeng;
        [...lag1, ...lag2].forEach(spiller => {
          if (!spiller?.id) return;
          if (!sisteRundeTotaler[spiller.id]) {
            sisteRundeTotaler[spiller.id] = { spillerId: spiller.id, navn: spiller.navn, seire: 0, kamper: 0, for: 0, imot: 0, diff: 0 };
          }
          const erLag1 = spiller.lag === 1;
          const mine   = erLag1 ? kamp.lag1Poeng : kamp.lag2Poeng;
          const deres  = erLag1 ? kamp.lag2Poeng : kamp.lag1Poeng;
          if ((erLag1 && lag1Vant) || (!erLag1 && lag2Vant)) sisteRundeTotaler[spiller.id].seire += 1;
          sisteRundeTotaler[spiller.id].kamper += 1;
          sisteRundeTotaler[spiller.id].for    += mine;
          sisteRundeTotaler[spiller.id].imot   += deres;
          sisteRundeTotaler[spiller.id].diff   += mine - deres;
        });
        // Hvilende spiller på 5-spillerbane får snittpoeng — samme regel som
        // rundeskjermen (resultat.js), slik at lagret rekkefølge = vist rekkefølge
        if (kamp.hviler_id) {
          if (!sisteRundeTotaler[kamp.hviler_id]) {
            sisteRundeTotaler[kamp.hviler_id] = { spillerId: kamp.hviler_id, navn: kamp.hviler_navn ?? 'Ukjent', seire: 0, kamper: 0, for: 0, imot: 0, diff: 0 };
          }
          const hvp = kamp.hvilerPoeng ?? Math.ceil((kamp.lag1Poeng + kamp.lag2Poeng) / 2);
          sisteRundeTotaler[kamp.hviler_id].for  += hvp;
          sisteRundeTotaler[kamp.hviler_id].diff += hvp;
        }
      });

      const spillerTilBane = {};
      kamperSisteRunde.forEach(k => {
        const baneNrInt = parseInt((k.baneNr ?? '').replace('bane', '')) || 0;
        if (k.lag1_s1) spillerTilBane[k.lag1_s1] = baneNrInt;
        if (k.lag1_s2) spillerTilBane[k.lag1_s2] = baneNrInt;
        if (k.lag2_s1) spillerTilBane[k.lag2_s1] = baneNrInt;
        if (k.lag2_s2) spillerTilBane[k.lag2_s2] = baneNrInt;
      });

      const baneGrupper = {};
      Object.values(sisteRundeTotaler).forEach(s => {
        const baneNr = spillerTilBane[s.spillerId] ?? 1;
        if (!baneGrupper[baneNr]) baneGrupper[baneNr] = [];
        baneGrupper[baneNr].push(s);
      });

      rangerteBaner = Object.keys(baneGrupper)
        .map(Number)
        .sort((a, b) => a - b)
        .map(baneNr => {
          const baneInfo = (app.baneOversikt ?? []).find(b => b.baneNr === baneNr);
          return {
            baneNr,
            erSingel: baneInfo?.erSingel ?? false,
            rangert: baneGrupper[baneNr]
              .sort((a, b) => b.seire - a.seire || b.diff - a.diff || b.for - a.for)
              .map((s, i) => ({ ...s, baneRang: i + 1 })),
          };
        });

      // Spillere som har spilt i økten, men ikke var med i rangeringsrunden
      // (venteliste, tatt ut, eller bane uten poeng): plasseres etter alle
      // banene, rangert på hele øktens statistikk. Uten dette fikk de verken
      // sluttplassering, resultat eller ratingendring.
      const iRangering = new Set(Object.keys(sisteRundeTotaler));
      const utenforRunden = Object.values(spillerTotaler)
        .filter(s => !iRangering.has(s.spillerId))
        .sort((a, b) => b.seire - a.seire || b.diff - a.diff || b.for - a.for);
      if (utenforRunden.length) {
        rangerteBaner.push({
          baneNr:   Number.MAX_SAFE_INTEGER,   // sorteres sist
          erSingel: false,
          rangert:  utenforRunden.map((s, i) => ({ ...s, baneRang: i + 1 })),
        });
      }
    }

    const tsSnap = await getDocs(
      query(collection(db, SAM.TS), where('treningId', '==', app.treningId))
    );
    const tsMap = {};
    (tsSnap?.docs ?? []).forEach(d => {
      const data = d.data() ?? {};
      if (data.spillerId) {
        tsMap[data.spillerId] = { docId: d.id, ratingVedStart: data.ratingVedStart ?? STARTRATING };
      }
    });

    const sluttrangering = (() => {
      // 6-spiller-format: ranger alle 6 spillere samlet på tvers av baner
      if (app.er6SpillerFormat) {
        const alle = rangerteBaner.flatMap(bane =>
          (bane.rangert ?? []).map(s => ({
            ...s,
            ratingVedStart: tsMap[s.spillerId]?.ratingVedStart ?? STARTRATING,
          }))
        ).sort((a, b) => b.seire - a.seire || b.diff - a.diff || b.for - a.for);
        return alle.map((s, i) => ({ ...s, sluttPlassering: i + 1 }));
      }

      // Kval: to separate lister — toppgruppe plassering 1..N, bunngruppe 1..N
      if (erKval()) {
        return rangerteBaner.flatMap(bane => {
          let plassering = 1;
          return [...(bane.rangert ?? [])].map(s => ({
            ...s,
            sluttPlassering: plassering++,
            ratingVedStart:  tsMap[s.spillerId]?.ratingVedStart ?? STARTRATING,
            kvalGruppe:      bane.kvalGruppe,
          }));
        });
      }

      // Standard: bane-for-bane rangering
      let plassering = 1;
      return rangerteBaner
        .sort((a, b) => a.baneNr - b.baneNr)
        .flatMap(bane => {
          const resortert = [...(bane.rangert ?? [])].sort((a, b) =>
            b.seire - a.seire || b.diff - a.diff || b.for - a.for ||
            (tsMap[b.spillerId]?.ratingVedStart ?? STARTRATING) - (tsMap[a.spillerId]?.ratingVedStart ?? STARTRATING)
          );
          return resortert.map(s => {
            const rad = {
              ...s,
              sluttPlassering: plassering,
              ratingVedStart:  tsMap[s.spillerId]?.ratingVedStart ?? STARTRATING,
            };
            plassering++;
            return rad;
          });
        });
    })();

    if (sluttrangering.length === 0) {
      visMelding('Ingen sluttrangering tilgjengelig. Sjekk at alle poeng er registrert.', 'advarsel');
      await lossTrening();
      return;
    }

    // ── Elo-ratingberegning ───────────────────────────────────────────────
    // KONKURRANSE : Elo beregnes per kamp og skrives tilbake til spillerprofil
    // MIX         : Ingen ratingendring — spillerens rating forblir uendret

    const spillereListe = sluttrangering.map(s => ({
      id:     s.spillerId,
      rating: tsMap[s.spillerId]?.ratingVedStart ?? STARTRATING,
    }));

    const eloResultat = ingenRating ? {} : beregnEloForOkt(alleKamper, spillereListe);

    app.ratingEndringer = sluttrangering.map(s => {
      if (ingenRating) {
        const startRating  = tsMap[s.spillerId]?.ratingVedStart ?? STARTRATING;
        const antallKamper = s.kamper ?? 0;
        return { ...s, ratingVedStart: startRating, endring: 0, nyRating: startRating, antallKamper, ratingAktiv: false };
      }
      const elo = eloResultat[s.spillerId] ?? { startRating: STARTRATING, nyRating: STARTRATING, endring: 0 };
      return { ...s, ratingVedStart: elo.startRating, endring: elo.endring, nyRating: elo.nyRating, antallKamper: 0, ratingAktiv: true };
    });

    // ── Skriv alt til Firestore atomisk ──────────────────────────────────
    // KONKURRANSE : oppdaterer rating, lagrer historikk og resultater
    // MIX         : lagrer kun plassering — ingen rating- eller historikkskriving
    const batch = writeBatch(db);
    app.ratingEndringer.forEach(r => {
      if (!r.spillerId) return;

      // Konkurranse med rating: oppdater spillerens rating i databasen
      if (!ingenRating) {
        batch.update(doc(db, SAM.SPILLERE, r.spillerId), { rating: r.nyRating });
      }

      // Begge moduser: lagre sluttresultat (plassering og poeng)
      batch.set(doc(collection(db, SAM.RESULTATER)), {
        treningId:     app.treningId,
        klubbId:       _getAktivKlubbId(),
        spillerId:     r.spillerId,
        spillerNavn:   r.navn ?? 'Ukjent',
        sluttPlassering: r.sluttPlassering,
        ratingFor:     r.ratingVedStart,
        ratingEtter:   r.nyRating,
        ratingEndring: r.endring,
        dato:          serverTimestamp(),
        spillModus:    app.spillModus,
        ratingAktiv:   !ingenRating,
        totalPoeng:    r.for          ?? 0,
        antallKamper:  r.antallKamper ?? 0,
        seire:         r.seire        ?? 0,
        imot:          r.imot         ?? 0,
        ...(erKval() && r.kvalGruppe ? { kvalGruppe: r.kvalGruppe } : {}),
      });

      // Konkurranse med rating: lagre i ratinghistorikk (brukes i profilgraf)
      if (!ingenRating) {
        batch.set(doc(collection(db, SAM.HISTORIKK)), {
          spillerId:   r.spillerId,
          treningId:   app.treningId,
          klubbId:     _getAktivKlubbId(),
          ratingFor:   r.ratingVedStart,
          ratingEtter: r.nyRating,
          endring:     r.endring,
          plassering:  r.sluttPlassering,
          dato:        serverTimestamp(),
        });
      }

      const tsDocId = tsMap[r.spillerId]?.docId;
      if (tsDocId) batch.update(doc(db, SAM.TS, tsDocId), { sluttPlassering: r.sluttPlassering });
    });
    // Status settes i SAMME batch som rating/historikk/resultater. En batch er
    // atomisk: enten blir alt skrevet, eller ingenting. Tidligere var status et
    // eget kall etterpå — feilet det (nettbrudd), sto økten som aktiv, og et
    // nytt forsøk skrev resultater og ratinghistorikk én gang til (duplikater).
    // Lytterne ser statusendringen og resultatene samtidig, siden de committes sammen.
    batch.update(doc(db, SAM.TRENINGER, app.treningId), {
      laast:         false,
      status:        'avsluttet',
      avsluttetDato: serverTimestamp(),
    });
    await batch.commit();

    sessionStorage.removeItem('aktivTreningId'); sessionStorage.removeItem('aktivTreningKlubbId'); localStorage.removeItem('aktivTreningId'); localStorage.removeItem('aktivTreningKlubbId');
    try { history.replaceState(null, '', location.pathname); } catch (_) {}
    _stoppLyttere();
    // Nullstill treningId slik at baner-skjermen viser tom tilstand
    // om bruker navigerer dit etter avslutning
    app.treningId    = null;
    app.baneOversikt = [];
    app.venteliste   = [];
    _setKampStatusCache({});
    _naviger('slutt');
  } catch (e) {
    console.error('[avsluttTreningUI]', e);
    visMelding(e?.message ?? 'Feil ved avslutning.', 'feil');
    if (!e?.message?.includes('jobber akkurat nå')) {
      await lossTrening();
    }
  } finally {
    stoppFailSafe();
    frigiUI();
  }
}
window.avsluttTreningUI = avsluttTreningUI;
// NY ØKT
// ════════════════════════════════════════════════════════
export function nyTrening() {
  _stoppLyttere();
  app.valgtIds.clear();
  app.baneOversikt    = [];
  app.venteliste      = [];
  app.rangerteBaner   = [];
  app.ratingEndringer = [];
  app.runde           = 1;
  app.treningId       = null;
  app.aktivBane       = null;
  // Nullstill modus via settSpillModus() slik at UI-knappene også oppdateres
  if (typeof settSpillModus === 'function') settSpillModus('konkurranse');
  else app.spillModus = 'konkurranse';
  app.scoringsFormat   = 'americano';
  if (typeof window.settRatingAktiv === 'function') window.settRatingAktiv(true);
  else app.ratingAktiv = true;
  app.ekskluderteIds.clear();
  _setKampStatusCache({});
  // erAdmin nullstilles IKKE her — PIN gjelder fra opprettelse til avslutning av økt
  sessionStorage.removeItem('aktivTreningId'); sessionStorage.removeItem('aktivTreningKlubbId'); localStorage.removeItem('aktivTreningId'); localStorage.removeItem('aktivTreningKlubbId');
  const sokEl = document.getElementById('sok-inndata');
  if (sokEl) sokEl.value = '';
  _naviger('oppsett');
}
window.nyTrening = nyTrening;
// ════════════════════════════════════════════════════════
// AUTOMATISK AVSLUTNING — økter eldre enn 5 timer
// ════════════════════════════════════════════════════════
const AUTO_AVSLUTT_TIMER_MS = 5 * 60 * 60 * 1000; // 5 timer i millisekunder

/**
 * Sjekker alle aktive økter og avslutter de som er eldre enn 5 timer.
 * Kalles stille ved oppstart — brukeren ser ingenting med mindre noe faktisk avsluttes.
 * Ratingendringer beregnes IKKE (økten ble ikke offisielt avsluttet av admin).
 */
export async function autoAvsluttGamleTreninger() {
  try {
    const snap = await getDocs(
      query(collection(db, SAM.TRENINGER), where('status', '==', 'aktiv'), where('klubbId', '==', _getAktivKlubbId()))
    );
    if (snap.empty) return;

    const naaNaa = Date.now();

    for (const d of snap.docs) {
      const data          = d.data();
      const referanseDato = data.sisteAktivitetDato ?? data.opprettetDato;
      const referanseMs   = referanseDato?.toDate?.()?.getTime?.() ?? null;
      if (!referanseMs) continue;

      const alderMs = naaNaa - referanseMs;
      if (alderMs < AUTO_AVSLUTT_TIMER_MS) continue;

      // Økten er eldre enn 5 timer — avslutt automatisk
      console.info(`[AutoAvslutt] Avslutter økt ${d.id} (${Math.round(alderMs / 3600000)} timer gammel)`);

      try {
        await updateDoc(d.ref, {
          status:            'avsluttet',
          avsluttetDato:     serverTimestamp(),
          laast:             false,
          autoAvsluttet:     true,  // markerer at dette ikke var manuell avslutning
        });

        // Rydd opp sessionStorage om dette var vår egen økt
        if (sessionStorage.getItem('aktivTreningId') === d.id) {
          sessionStorage.removeItem('aktivTreningId'); sessionStorage.removeItem('aktivTreningKlubbId'); localStorage.removeItem('aktivTreningId'); localStorage.removeItem('aktivTreningKlubbId');
        }
      } catch (e) {
        console.warn(`[AutoAvslutt] Kunne ikke avslutte ${d.id}:`, e?.message ?? e);
      }
    }
  } catch (e) {
    console.warn('[AutoAvslutt] Sjekk feilet:', e?.message ?? e);
  }
}// ════════════════════════════════════════════════════════
// INIT — gjenoppretter aktiv økt fra Firestore ved oppstart
// ════════════════════════════════════════════════════════
export async function gjenopprettTrening(treningId) {
  const snap = await getDoc(doc(db, SAM.TRENINGER, treningId));
  if (!snap.exists() || snap.data()?.status !== 'aktiv') return false;
  const data = snap.data();

  // Ikke gjenopprett økt som tilhører en annen klubb
  if (data.klubbId && data.klubbId !== _getAktivKlubbId()) {
    console.debug(`[Init] Økt ${treningId} tilhører ${data.klubbId} — hopper over (aktiv klubb: ${_getAktivKlubbId()}).`);
    return false;
  }

  // Sjekk om økten er eldre enn 5 timer basert på sist registrerte aktivitet
  // (sisteAktivitetDato oppdateres ved hvert poengoppslag — eldre felt: opprettetDato)
  const referanseDato = data.sisteAktivitetDato ?? data.opprettetDato;
  const referanseMs   = referanseDato?.toDate?.()?.getTime?.() ?? null;
  if (referanseMs && (Date.now() - referanseMs) >= AUTO_AVSLUTT_TIMER_MS) {
    console.info(`[Init] Økt ${treningId} er for gammel — gjenoppretter ikke.`);
    visMelding('Økten er eldre enn 5 timer og ble ikke gjenopprettet.', 'advarsel');
    return false;
  }

  app.treningId         = treningId;
  app.runde             = data.gjeldendRunde    ?? 1;
  app.baneOversikt      = data.baneOversikt     ?? [];
  app.venteliste        = data.venteliste       ?? [];
  app.antallBaner       = data.antallBaner      ?? 3;
  app.poengPerKamp      = data.poengPerKamp     ?? 15;
  app.maksRunder        = UBEGRENSET_RUNDER; // ingen fast grense
  app.er6SpillerFormat  = data.er6SpillerFormat ?? false;
  app.spillModus        = data.spillModus       ?? 'konkurranse';
  app.scoringsFormat    = data.scoringsFormat   ?? 'americano';
  app.ratingAktiv       = data.ratingAktiv !== false;   // eldre økter: med rating
  app.ekskluderteIds    = new Set(data.ekskluderteIds ?? []);
  // Mix A/B — gjenopprett gruppefordeling og bane-split
  if (app.spillModus === 'mix-ab') {
    app.mixAbGruppeA = data.mixAbGruppeA ?? [];
    app.mixAbGruppeB = data.mixAbGruppeB ?? [];
    app.mixAbBanerA  = data.mixAbBanerA  ?? 1;
  }
  // Kveldsturnering — gjenopprett fase og gruppefordeling
  if (app.spillModus === 'kvalifisering') {
    app.kvalFase              = data.kvalFase              ?? 'innledning';
    app.kvalGruppeA           = data.kvalGruppeA           ?? [];
    app.kvalGruppeB           = data.kvalGruppeB           ?? [];
    app.kvalToppgruppe        = data.kvalToppgruppe        ?? [];
    app.kvalBunngruppe        = data.kvalBunngruppe        ?? [];
    app.kvalSluttfaseStartRunde = data.kvalSluttfaseStartRunde ?? null;
  }
  sessionStorage.setItem('aktivTreningId',      treningId);
  sessionStorage.setItem('aktivTreningKlubbId', data.klubbId ?? _getAktivKlubbId());
  localStorage.setItem('aktivTreningId',        treningId);
  localStorage.setItem('aktivTreningKlubbId',   data.klubbId ?? _getAktivKlubbId());
  try { history.replaceState(null, '', '?okt=' + treningId); } catch (_) {}
  _oppdaterRundeUI();
  // Vis lastindikator mens kamp-lytteren henter data fra Firestore
  const baneLaster = document.getElementById('bane-laster');
  if (baneLaster) baneLaster.style.display = 'flex';
  _startLyttere();
  _naviger('baner');
  return true;
}// ════════════════════════════════════════════════════════
// DEMO-DATA — seeder fiktive spillere og én avsluttet økt
// Kalles kun om demo-klubben ikke har spillere fra før
// ════════════════════════════════════════════════════════
const DEMO_SPILLERE = [
  { navn: 'Anna Larsen',    rating: 1120 },
  { navn: 'Bjørn Eriksen',  rating: 1085 },
  { navn: 'Camilla Dahl',   rating: 1043 },
  { navn: 'David Hansen',   rating: 1018 },
  { navn: 'Eva Nilsen',     rating:  982 },
  { navn: 'Fredrik Berg',   rating:  961 },
  { navn: 'Guro Andersen',  rating:  934 },
  { navn: 'Henrik Holm',    rating:  907 },
];

export async function seedDemoDataOmNødvendig() {
  if (!db || _getAktivKlubbId() !== 'demo') return;
  try {
    const snap = await getDocs(
      query(collection(db, SAM.SPILLERE), where('klubbId', '==', 'demo'), limit(1))
    );
    if (!snap.empty) return; // Demo-data finnes allerede

    console.info('[Demo] Seeder demo-data…');
    const batch = writeBatch(db);

    // Opprett spillere
    const spillerRefs = DEMO_SPILLERE.map(s => {
      const ref = doc(collection(db, SAM.SPILLERE));
      batch.set(ref, { navn: s.navn, rating: s.rating, klubbId: 'demo', opprettetDato: serverTimestamp() });
      return { ref, ...s };
    });

    // Opprett én avsluttet økt
    const treningRef = doc(collection(db, SAM.TRENINGER));
    batch.set(treningRef, {
      klubbId:       'demo',
      antallBaner:   2,
      poengPerKamp:  15,
      maksRunder:    3,
      gjeldendRunde: 3,
      status:        'avsluttet',
      laast:         false,
      spillModus:    'konkurranse',
      er6SpillerFormat: false,
      opprettetDato: serverTimestamp(),
      avsluttetDato: serverTimestamp(),
      baneOversikt:  [],
      venteliste:    [],
    });

    // Resultater per spiller
    const plasSorted = [...spillerRefs].sort((a, b) => b.rating - a.rating);
    plasSorted.forEach((s, i) => {
      const endring = [18, 12, 7, 3, -3, -7, -12, -18][i] ?? 0;
      batch.set(doc(collection(db, SAM.RESULTATER)), {
        treningId:       treningRef.id,
        klubbId:         'demo',
        spillerId:       s.ref.id,
        spillerNavn:     s.navn,
        sluttPlassering: i + 1,
        ratingFor:       s.rating - endring,
        ratingEtter:     s.rating,
        ratingEndring:   endring,
        spillModus:      'konkurranse',
        dato:            serverTimestamp(),
      });
      batch.set(doc(collection(db, SAM.HISTORIKK)), {
        spillerId:   s.ref.id,
        klubbId:     'demo',
        treningId:   treningRef.id,
        ratingFor:   s.rating - endring,
        ratingEtter: s.rating,
        endring,
        plassering:  i + 1,
        dato:        serverTimestamp(),
      });
    });

    await batch.commit();
    console.info('[Demo] Demo-data seeded OK');
  } catch (e) {
    console.warn('[Demo] Seeding feilet:', e?.message ?? e);
  }
}// ════════════════════════════════════════════════════════
// AVBRYT ØKT — kun tilgjengelig i runde 1 uten registrerte poeng
// Sletter økten og sender tilbake til oppsett med spillerlisten intakt
// ════════════════════════════════════════════════════════

export function oppdaterAvbrytKnapp() {
  const knapp = document.getElementById('avbryt-runde1-knapp');
  if (!knapp) return;
  // Vis kun i runde 1 og ingen poeng er registrert ennå
  const ingenPoeng = Object.values(_getKampStatusCache()).every(k => !k.ferdig);
  knapp.style.display = (app.runde === 1 && ingenPoeng) ? 'inline-flex' : 'none';
}

export function visAvbrytOktModal() {
  _krevAdmin('Avbryt økt', 'Kun administrator kan avbryte økten.', () => {
    document.getElementById('modal-avbryt-okt').style.display = 'flex';
  });
}
window.visAvbrytOktModal = visAvbrytOktModal;

export async function utforAvbrytOkt() {
  document.getElementById('modal-avbryt-okt').style.display = 'none';
  if (!db || !app.treningId) return;

  try {
    // Lås treningsdokumentet først — forhindrer at andre skriver til økten
    // mens vi sletter den. lassTrening kaster om økten allerede er låst.
    await lassTrening(null);

    // Hent alle relaterte dokumenter parallelt for å spare tid
    const [kampSnap, tsSnap] = await Promise.all([
      getDocs(query(collection(db, SAM.KAMPER), where('treningId', '==', app.treningId))),
      getDocs(query(collection(db, SAM.TS),     where('treningId', '==', app.treningId))),
    ]);

    // Bygg og commit én enkelt batch.
    // writeBatch er atomær — enten slettes alt, eller ingenting.
    // Treningsdokumentet slettes sist som naturlig barriere:
    // om batch feiler halvveis vil treningsdokumentet fortsatt eksistere
    // og neste forsøk vil finne og rydde opp de gjenværende dokumentene.
    const batch = writeBatch(db);
    kampSnap.docs.forEach(d => batch.delete(d.ref));
    tsSnap.docs.forEach(d => batch.delete(d.ref));
    batch.delete(doc(db, SAM.TRENINGER, app.treningId));
    await batch.commit();

    // Nullstill app-tilstand men behold spillerlisten og valgte spillere
    const bevarteValgte = new Set(app.valgtIds);
    _stoppLyttere();
    sessionStorage.removeItem('aktivTreningId'); sessionStorage.removeItem('aktivTreningKlubbId'); localStorage.removeItem('aktivTreningId'); localStorage.removeItem('aktivTreningKlubbId');
    try { history.replaceState(null, '', location.pathname); } catch (_) {}

    app.treningId    = null;
    app.baneOversikt = [];
    app.venteliste   = [];
    app.runde        = 1;
    _setKampStatusCache({});

    // Gjenopprett valgte spillere
    app.valgtIds = bevarteValgte;

    visMelding('Økt avbrutt — du er tilbake på oppsett.');
    _naviger('oppsett');
    _visSpillere();

    // Bygg cache fra valgte spillere
    _setSisteDeltakereCache({ spillerIds: [...bevarteValgte], hentetMs: Date.now() });

  } catch (e) {
    visFBFeil('Kunne ikke avbryte økt: ' + (e?.message ?? e));
  }
}
window.utforAvbrytOkt = utforAvbrytOkt;
export function visAvsluttEllerAvbryt() {
  if (app.runde === 1 && Object.values(_getKampStatusCache()).every(k => !k.ferdig)) {
    visAvbrytOktModal();
  } else {
    visAvsluttModal();
  }
}
window.visAvsluttEllerAvbryt = visAvsluttEllerAvbryt;

// ════════════════════════════════════════════════════════
// ADMINISTRER DELTAKERE — legg til / fjern spillere midt i økt
// ════════════════════════════════════════════════════════

/**
 * Lagrer ekskluderteIds og venteliste til Firestore.
 * Kalles etter endringer i administrer-deltakere-modalen.
 */
async function _lagreDeltakerEndring() {
  if (!db || !app.treningId) return;
  await updateDoc(doc(db, SAM.TRENINGER, app.treningId), {
    ekskluderteIds: [...(app.ekskluderteIds ?? new Set())],
    venteliste:     app.venteliste ?? [],
  });
}

// ════════════════════════════════════════════════════════
// KVELDSTURNERING — TRIGGER SLUTTFASE
// ════════════════════════════════════════════════════════
export async function triggerSluttfase(ekstraSpillerGruppe = 'topp') {
  if (!db || !app.treningId) { visMelding('Ingen aktiv økt.', 'feil'); return; }
  lasUI('Forbereder sluttfase…');
  startFailSafe(async () => {
    await updateDoc(doc(db, SAM.TRENINGER, app.treningId), { laast: false });
  });
  try {
    const kampSnap = await getDocs(
      query(collection(db, SAM.KAMPER), where('treningId', '==', app.treningId))
    );
    const alleKamper = kampSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const poengMap = {};
    const kampTeller = {};
    alleKamper.filter(k => k.ferdig && k.lag1Poeng != null).forEach(k => {
      const leggTil = (id, p) => { poengMap[id] = (poengMap[id] ?? 0) + p; kampTeller[id] = (kampTeller[id] ?? 0) + 1; };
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

    // Sorter per gruppe basert på poeng — ikke på tvers
    const { data: treningData } = await hentTrening();
    const gruppeAIds = new Set(treningData?.kvalGruppeA ?? []);
    const gruppeBIds = new Set(treningData?.kvalGruppeB ?? []);

    // Nye spillere lagt til etter oppstart tildeles gruppen med færrest spillere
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

    // Ta øverste halvdel fra hver gruppe
    // Ved oddetall i én gruppe: admin bestemmer om den midterste går til topp eller bunn
    const halvA = Math.floor(sortertA.length / 2);
    const halvB = Math.floor(sortertB.length / 2);
    const oddeA = sortertA.length % 2 !== 0;
    const oddeB = sortertB.length % 2 !== 0;

    const toppFraA = sortertA.slice(0, halvA + (oddeA && ekstraSpillerGruppe === 'topp' ? 1 : 0));
    const bunnFraA = sortertA.slice(toppFraA.length);
    const toppFraB = sortertB.slice(0, halvB + (oddeB && ekstraSpillerGruppe === 'topp' ? 1 : 0));
    const bunnFraB = sortertB.slice(toppFraB.length);

    const toppSpillere = [...toppFraA, ...toppFraB];
    const bunnSpillere = [...bunnFraA, ...bunnFraB];
    const totalt   = toppSpillere.length + bunnSpillere.length;
    const mp       = app.poengPerKamp ?? 15;
    const nyRunde  = app.runde + 1;
    const banerA   = Math.max(1, Math.round((app.baneOversikt ?? []).length * toppSpillere.length / totalt));
    const banerB   = Math.max(1, (app.baneOversikt ?? []).length - banerA);
    const res = lagMixABKampoppsett(
      toppSpillere.map(lagSpillerMiniobjekt), bunnSpillere.map(lagSpillerMiniobjekt),
      {}, {}, banerA, banerB, nyRunde, mp,
    );
    const nyBaneOversikt = res.baneOversikt;
    const nyVenteliste   = [
      ...(res.hvilerA ?? []).map(s => ({ ...s, kvalSluttGruppe: 'topp' })),
      ...(res.hvilerB ?? []).map(s => ({ ...s, kvalSluttGruppe: 'bunn' })),
    ];
    const batch = writeBatch(db);
    batch.update(doc(db, SAM.TRENINGER, app.treningId), {
      gjeldendRunde: nyRunde, baneOversikt: nyBaneOversikt, venteliste: nyVenteliste, laast: false,
      kvalFase: 'sluttfase',
      kvalSluttfaseStartRunde: nyRunde,
      sisteAktivitetDato: serverTimestamp(),
      kvalToppgruppe: toppSpillere.map(s => s.id),
      kvalBunngruppe: bunnSpillere.map(s => s.id),
      kvalPlayedWithA: {}, kvalPlayedAgainstA: {}, kvalGamesPlayedA: {}, kvalSitOutCountA: {}, kvalLastSitOutRundeA: {},
      kvalPlayedWithB: {}, kvalPlayedAgainstB: {}, kvalGamesPlayedB: {}, kvalSitOutCountB: {}, kvalLastSitOutRundeB: {},
    });
    skrivMixKamper(batch, app.treningId, nyRunde, nyBaneOversikt, nyVenteliste, _getAktivKlubbId());
    await batch.commit();
    app.runde = nyRunde; app.baneOversikt = nyBaneOversikt; app.venteliste = nyVenteliste;
    app.kvalFase = 'sluttfase';
    app.kvalSluttfaseStartRunde = nyRunde;
    app.kvalToppgruppe = toppSpillere.map(s => s.id);
    app.kvalBunngruppe = bunnSpillere.map(s => s.id);
    _setKampStatusCache({}); _oppdaterRundeUI(); _startKampLytter(); _naviger('baner');
    visMelding('🏅 Opprykksrunde startet!');
    stoppFailSafe(); frigiUI();
  } catch (e) {
    console.error('[triggerSluttfase]', e);
    visMelding('Feil ved omgruppering: ' + (e?.message ?? e), 'feil');
    await updateDoc(doc(db, SAM.TRENINGER, app.treningId), { laast: false }).catch(() => {});
    stoppFailSafe(); frigiUI();
  }
}
window.triggerSluttfase = triggerSluttfase;

/**
 * Legger en spiller til ventelisten for inneværende økt.
 * Spilleren kommer inn fra neste runde.
 */
export async function leggTilSpillerIOkt(spillerId) {
  const spiller = (app.spillere ?? []).find(s => s.id === spillerId);
  if (!spiller) return;

  // Fjern fra ekskluderte om de var der
  app.ekskluderteIds?.delete(spillerId);

  // Ikke legg til om de allerede er på en bane eller venteliste
  const paBane = (app.baneOversikt ?? []).some(b =>
    (b.spillere ?? []).some(s => s.id === spillerId)
  );
  const paVenteliste = (app.venteliste ?? []).some(s => s.id === spillerId);

  if (!paBane && !paVenteliste) {
    app.venteliste = [...(app.venteliste ?? []), {
      id:     spiller.id,
      navn:   spiller.navn   ?? 'Ukjent',
      rating: spiller.rating ?? STARTRATING,
    }];

    // ── Opprett TS-dokument slik at spilleren vises i sluttabellen ──
    // startTrening() oppretter TS-poster kun for de opprinnelige spillerne.
    // Spillere lagt til midt i økten mangler derfor TS-oppføring og forsvinner
    // fra sluttabellen ved avslutning. Vi sjekker først om dokumentet finnes
    // (f.eks. om spilleren ble fjernet og lagt til igjen).
    if (db && app.treningId) {
      try {
        const tsEksisterer = await getDocs(query(
          collection(db, SAM.TS),
          where('treningId', '==', app.treningId),
          where('spillerId',  '==', spiller.id),
          limit(1),
        ));
        if (tsEksisterer.empty) {
          const tsBatch = writeBatch(db);
          tsBatch.set(doc(collection(db, SAM.TS)), {
            treningId:       app.treningId,
            spillerId:       spiller.id,
            spillerNavn:     spiller.navn   ?? 'Ukjent',
            ratingVedStart:  spiller.rating ?? STARTRATING,
            sluttPlassering: null,
            paVenteliste:    true,
          });
          await tsBatch.commit();
        }
      } catch (tsFeil) {
        console.warn('[leggTilSpillerIOkt] Kunne ikke opprette TS-dokument:', tsFeil?.message ?? tsFeil);
      }
    }
  }

  await _lagreDeltakerEndring();
  visMelding(`${spiller.navn} lagt til på venteliste — kommer inn neste runde.`);
}
window.leggTilSpillerIOkt = leggTilSpillerIOkt;

/**
 * Markerer en spiller som ekskludert — de tas ikke med fra neste runde.
 * Inneværende kamp fullføres normalt.
 */
export async function fjernSpillerFraOkt(spillerId) {
  const spiller = (app.spillere ?? []).find(s => s.id === spillerId)
    ?? (app.baneOversikt ?? []).flatMap(b => b.spillere ?? []).find(s => s.id === spillerId)
    ?? (app.venteliste   ?? []).find(s => s.id === spillerId);
  const navn = spiller?.navn ?? 'Spiller';

  if (!app.ekskluderteIds) app.ekskluderteIds = new Set();
  app.ekskluderteIds.add(spillerId);

  // Fjern umiddelbart fra venteliste
  app.venteliste = (app.venteliste ?? []).filter(s => s.id !== spillerId);

  await _lagreDeltakerEndring();
  visMelding(`${navn} tas ut etter denne runden.`);
}
window.fjernSpillerFraOkt = fjernSpillerFraOkt;
