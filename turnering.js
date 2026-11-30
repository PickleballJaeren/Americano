// ════════════════════════════════════════════════════════
// turnering.js — Firestore-operasjoner for turneringer
// All beregningslogikk ligger i turnering-logikk.js.
// ════════════════════════════════════════════════════════

import {
  db,
  collection, doc, addDoc, updateDoc, getDoc, getDocs,
  query, where, orderBy, serverTimestamp, writeBatch, runTransaction,
} from './firebase.js';
import { app } from './state.js';
import { visMelding, visFBFeil } from './ui.js';
import {
  T_STATUS,
  SEEDING_MODUS,
  STANDARD_KAMPFORMAT,
  lagKampformat,
  validerResultat,
  hentFormatForRunde,
  genererPuljer,
  genererRoundRobin,
  genererKamperMed4Puljer6Baner,
  genererKamperMed3Puljer6Baner,
  genererKamperMed2Puljer6Baner,
  beregnPuljetabell,
  kvalifiserTilSluttspill,
  startnivaa,
  genererABracket,
  genererBCBracket,
  seedALag,
  beregnEndeligRangering,
  beregnFremgang,
  beregnBestOf3,
  validerGame,
  LAGSPILL_POENGSYSTEM,
  LAGSPILL_DREAMBREAKER_FORMAT,
  lagLagspillKampformat,
  genererLagspillDelspill,
  beregnLagspill,
  validerLagspillDelspill,
  genererLagspillPulje,
  erMixedByttet,
} from './turnering-logikk.js';

// Re-eksporter logikk-funksjoner slik at eksisterende import-setninger
// i turnering-ui.js og arkiv.js ikke trenger å endres.
export {
  T_STATUS,
  SEEDING_MODUS,
  STANDARD_KAMPFORMAT,
  lagKampformat,
  validerResultat,
  hentFormatForRunde,
  genererPuljer,
  genererRoundRobin,
  genererKamperMed4Puljer6Baner,
  genererKamperMed3Puljer6Baner,
  genererKamperMed2Puljer6Baner,
  beregnPuljetabell,
  kvalifiserTilSluttspill,
  startnivaa,
  genererABracket,
  genererBCBracket,
  seedALag,
  beregnEndeligRangering,
  beregnFremgang,
  beregnBestOf3,
  validerGame,
  LAGSPILL_POENGSYSTEM,
  LAGSPILL_DREAMBREAKER_FORMAT,
  lagLagspillKampformat,
  genererLagspillDelspill,
  beregnLagspill,
  validerLagspillDelspill,
  genererLagspillPulje,
  erMixedByttet,
};

// ── Avhengigheter injisert fra app.js ────────────────────
let _naviger         = () => {};
let _krevAdmin       = () => {};
let _getAktivKlubbId = () => null;

export function turneringInit(deps) {
  _naviger         = deps.naviger;
  _krevAdmin       = deps.krevAdmin;
  _getAktivKlubbId = deps.getAktivKlubbId;
}

// ════════════════════════════════════════════════════════
// FIRESTORE — SAMLINGER
// ════════════════════════════════════════════════════════
const TS = {
  TURNERINGER: 'turneringer',
  T_KAMPER:    'turneringKamper',
};

// ════════════════════════════════════════════════════════
// OPPRETTING
// ════════════════════════════════════════════════════════
export async function opprettTurnering(konfig) {
  const klubbId = _getAktivKlubbId();
  if (!klubbId) throw new Error('Ingen aktiv klubb.');

  const {
    navn                  = 'Ny turnering',
    spillformat           = 'standard',       // 'standard' | 'lagspill'
    antallPuljer          = 2,
    antallBaner           = 6,
    seedingModus          = SEEDING_MODUS.STANDARD,
    plasseringskamperA    = true,
    plasseringskamperBC   = false,
    kampformatPulje       = { ...STANDARD_KAMPFORMAT },
    kampformatKvartfinale = { ...STANDARD_KAMPFORMAT },
    kampformatSemifinale  = { ...STANDARD_KAMPFORMAT },
    kampformatFinale      = lagKampformat('single', 15),
    lagspillPoengsystem   = 'rally',           // 'rally' | 'sideout' — kun for spillformat 'lagspill'
  } = konfig;

  const erLagspill = spillformat === 'lagspill';

  const konfigData = erLagspill
    ? {
        spillformat: 'lagspill',
        // Lagspill spilles alltid som én serieturnering (round-robin) mellom lagene.
        antallPuljer: 1,
        antallBaner,
        kampformatLagspill: lagLagspillKampformat(lagspillPoengsystem),
      }
    : {
        spillformat: 'standard',
        antallPuljer,
        antallBaner,
        seedingModus,
        plasseringskamperA,
        plasseringskamperBC,
        kampformatPulje,
        kampformatKvartfinale,
        kampformatSemifinale,
        kampformatFinale,
      };

  const doc_ = await addDoc(collection(db, TS.TURNERINGER), {
    klubbId,
    navn,
    antallBaner,
    status:     T_STATUS.SETUP,
    opprettet:  serverTimestamp(),
    lag:        [],
    puljer:     [],
    sluttspill: { A: null, B: null, C: null },
    konfig: konfigData,
  });

  app.turnering = {
    id: doc_.id, status: T_STATUS.SETUP,
    lag: [], puljer: [], sluttspill: { A: null, B: null, C: null }, konfig: konfigData,
  };
  return doc_.id;
}

// ════════════════════════════════════════════════════════
// HENT
// ════════════════════════════════════════════════════════
export async function hentTurnering(turneringId) {
  const snap = await getDoc(doc(db, TS.TURNERINGER, turneringId));
  if (!snap.exists()) throw new Error('Turnering ikke funnet.');
  return { id: snap.id, ...snap.data() };
}

export async function hentAktiveTurneringer() {
  const klubbId = _getAktivKlubbId();
  if (!klubbId || !db) return [];
  try {
    const snap = await getDocs(
      query(collection(db, TS.TURNERINGER),
        where('klubbId', '==', klubbId),
        where('status', '!=', T_STATUS.FINISHED),
        orderBy('status'),
        orderBy('opprettet', 'desc')
      )
    );
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    console.warn('[Turnering] hentAktiveTurneringer:', e?.message);
    return [];
  }
}

export async function hentAlleTurneringer() {
  const klubbId = _getAktivKlubbId();
  if (!klubbId || !db) return [];
  try {
    const snap = await getDocs(
      query(collection(db, TS.TURNERINGER),
        where('klubbId', '==', klubbId),
        where('status', '!=', 'slettet'),
        orderBy('status'),
        orderBy('opprettet', 'desc')
      )
    );
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    console.warn('[Turnering] hentAlleTurneringer:', e?.message);
    return [];
  }
}

// ════════════════════════════════════════════════════════
// KJENTE SPILLERE — til turneringsregistrering
// Henter spillere fra ratinglisten og fra alle tidligere
// turneringer (spiller1/spiller2 på lag), slår sammen og
// dedupliserer på navn (case-insensitiv).
// ════════════════════════════════════════════════════════
// Navn fra tidligere turneringer endres sjelden — cache i 5 min per klubb,
// slik at hver «legg til lag» ikke leser alle klubbens turneringer på nytt.
// Den aktive turneringens lag flettes alltid inn ferskt fra minnet.
const KJENTE_TURNERINGSNAVN_TTL_MS = 5 * 60 * 1000;
let _kjenteTurneringsnavnCache = null; // { klubbId, tid, navn: string[] }

function _navnFraLag(lag, leggTil) {
  (lag ?? []).forEach(l => {
    if (l.spiller1) leggTil(l.spiller1);
    if (l.spiller2) leggTil(l.spiller2);
    // Lagspill — 4 spillere (A1/A2/B1/B2) i stedet for par
    if (l.spillere) {
      ['A1', 'A2', 'B1', 'B2'].forEach(pos => { if (l.spillere[pos]) leggTil(l.spillere[pos]); });
    }
    // Fallback: split navn på ' / ' for eldre data
    if (!l.spiller1 && !l.spillere && l.navn?.includes(' / ')) {
      const [s1, s2] = l.navn.split(' / ');
      leggTil(s1); leggTil(s2);
    }
  });
}

export async function hentKjenteSpillere() {
  const klubbId = _getAktivKlubbId();
  if (!klubbId || !db) return [];

  const navnSet  = new Set();
  const spillere = [];

  const leggTil = (navn) => {
    const key = navn?.trim().toLowerCase();
    if (!key || navnSet.has(key)) return;
    navnSet.add(key);
    spillere.push(navn.trim());
  };

  try {
    // 1. Ratingliste (players-samlingen) — spiller-lytteren holder
    //    app.spillere oppdatert, så Firestore spørres kun som reserve.
    const lokale = (app.spillere ?? []).filter(s => s.klubbId === klubbId);
    if (lokale.length) {
      lokale.forEach(s => { if (s.navn) leggTil(s.navn); });
    } else {
      const ratSnap = await getDocs(
        query(collection(db, 'players'),
          where('klubbId', '==', klubbId)
        )
      );
      ratSnap.docs.forEach(d => {
        const data = d.data();
        if (data.navn) leggTil(data.navn);
      });
    }
  } catch (e) {
    console.warn('[hentKjenteSpillere] ratingliste:', e?.message);
  }

  try {
    // 2. Alle turneringer — hent spiller1/spiller2 fra lag
    const c = _kjenteTurneringsnavnCache;
    let navnFraTurneringer;
    if (c && c.klubbId === klubbId && Date.now() - c.tid < KJENTE_TURNERINGSNAVN_TTL_MS) {
      navnFraTurneringer = c.navn;
    } else {
      const tSnap = await getDocs(
        query(collection(db, TS.TURNERINGER),
          where('klubbId', '==', klubbId),
          where('status', '!=', 'slettet'),
          orderBy('status'),
          orderBy('opprettet', 'desc')
        )
      );
      navnFraTurneringer = [];
      tSnap.docs.forEach(d => _navnFraLag(d.data().lag, n => { if (n) navnFraTurneringer.push(n); }));
      _kjenteTurneringsnavnCache = { klubbId, tid: Date.now(), navn: navnFraTurneringer };
    }
    navnFraTurneringer.forEach(leggTil);
    // Aktiv turnering kan ha fått nye lag siden cachen ble bygget
    if (app.aktivTurnering?.klubbId === klubbId || app.aktivTurnering?.klubbId == null) {
      _navnFraLag(app.aktivTurnering?.lag, leggTil);
    }
  } catch (e) {
    console.warn('[hentKjenteSpillere] turneringer:', e?.message);
  }

  return spillere.sort((a, b) => a.localeCompare(b, 'no'));
}

// ════════════════════════════════════════════════════════
// TRANSAKSJONSHJELPER
// Alle endringer som leser turneringen, endrer den og skriver
// den tilbake går gjennom denne. Firestore kjører da lesing og
// skriving atomisk: skriver en annen enhet til samme turnering
// i mellomtiden, kjøres endringen automatisk på nytt mot de
// ferske dataene i stedet for å overskrive dem stille.
//
// `endre(t)` MÅ være uten sideeffekter (den kan kjøres flere ganger)
// og returnerer { felt, retur } — eller null for «ingen endring».
// ════════════════════════════════════════════════════════
async function _endreTurnering(turneringId, endre) {
  const ref = doc(db, TS.TURNERINGER, turneringId);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Turnering ikke funnet.');
    const t = { id: snap.id, ...snap.data() };
    const res = endre(t);
    if (res?.felt && Object.keys(res.felt).length) tx.update(ref, res.felt);
    return res?.retur;
  });
}

/** Bytter ut én kamp i én pulje — returnerer nye puljer. */
function _byttPuljeKamp(puljer, puljeId, kampId, lagNy) {
  return (puljer ?? []).map(p => p.id !== puljeId ? p : ({
    ...p,
    kamper: (p.kamper ?? []).map(k => k.id !== kampId ? k : lagNy(k)),
  }));
}

function _finnPuljeKamp(t, puljeId, kampId) {
  const pulje = (t.puljer ?? []).find(p => p.id === puljeId);
  const kamp  = pulje?.kamper?.find(k => k.id === kampId);
  if (!kamp) throw new Error('Kamp ikke funnet.');
  return kamp;
}

export async function leggTilLag(turneringId, spiller1, spiller2) {
  const s1 = spiller1?.trim();
  const s2 = spiller2?.trim();
  if (!s1) throw new Error('Spiller 1 kan ikke være tomt.');
  if (!s2) throw new Error('Spiller 2 kan ikke være tomt.');
  return _endreTurnering(turneringId, t => {
    const lag = t.lag ?? [];
    if (t.status !== T_STATUS.SETUP) throw new Error('Kan kun endre lag i oppsettfasen.');
    if (lag.length >= 32) throw new Error('Maks 32 lag per turnering.');
    const nyttLag = {
      id:       `lag_${Date.now()}_${Math.random().toString(36).slice(2,7)}`,
      navn:     `${s1} / ${s2}`,
      spiller1: s1,
      spiller2: s2,
      seed:     lag.length + 1,
    };
    return { felt: { lag: [...lag, nyttLag] }, retur: nyttLag };
  });
}

export async function fjernLag(turneringId, lagId) {
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.SETUP) throw new Error('Kan kun endre lag i oppsettfasen.');
    const nyeLag = (t.lag ?? []).filter(l => l.id !== lagId)
      .map((l, i) => ({ ...l, seed: i + 1 }));
    return { felt: { lag: nyeLag } };
  });
}

export async function oppdaterLagNavn(turneringId, lagId, spiller1, spiller2) {
  const s1 = spiller1?.trim();
  const s2 = spiller2?.trim();
  if (!s1) throw new Error('Spiller 1 kan ikke være tomt.');
  if (!s2) throw new Error('Spiller 2 kan ikke være tomt.');
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.SETUP) throw new Error('Kan kun endre lag i oppsettfasen.');
    const nyeLag = (t.lag ?? []).map(l => l.id === lagId
      ? { ...l, navn: `${s1} / ${s2}`, spiller1: s1, spiller2: s2 }
      : l
    );
    return { felt: { lag: nyeLag } };
  });
}

// ════════════════════════════════════════════════════════
// LAGSPILL — lag med 4 spillere (A1/A2/B1/B2)
// ════════════════════════════════════════════════════════

function _validerLagspillSpillere(spillere) {
  ['A1', 'A2', 'B1', 'B2'].forEach(pos => {
    if (!spillere?.[pos]?.trim()) throw new Error(`Spiller ${pos} kan ikke være tomt.`);
  });
  return {
    A1: spillere.A1.trim(), A2: spillere.A2.trim(),
    B1: spillere.B1.trim(), B2: spillere.B2.trim(),
  };
}

/** Oppretter et Lagspill-lag med navn og 4 navngitte spillere. */
export async function leggTilLagspillLag(turneringId, navn, spillere) {
  const lagnavn = navn?.trim();
  if (!lagnavn) throw new Error('Lagnavn kan ikke være tomt.');
  const sp = _validerLagspillSpillere(spillere);

  return _endreTurnering(turneringId, t => {
    const lag = t.lag ?? [];
    if (t.status !== T_STATUS.SETUP) throw new Error('Kan kun endre lag i oppsettfasen.');
    if (lag.length >= 32) throw new Error('Maks 32 lag per turnering.');
    const nyttLag = {
      id:       `lag_${Date.now()}_${Math.random().toString(36).slice(2,7)}`,
      navn:     lagnavn,
      spillere: sp,
      seed:     lag.length + 1,
    };
    return { felt: { lag: [...lag, nyttLag] }, retur: nyttLag };
  });
}

/** Oppdaterer navn og/eller spillere for et Lagspill-lag (kun i oppsettfasen). */
export async function oppdaterLagspillLag(turneringId, lagId, navn, spillere) {
  const lagnavn = navn?.trim();
  if (!lagnavn) throw new Error('Lagnavn kan ikke være tomt.');
  const sp = _validerLagspillSpillere(spillere);

  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.SETUP) throw new Error('Kan kun endre lag i oppsettfasen.');
    const nyeLag = (t.lag ?? []).map(l => l.id === lagId ? { ...l, navn: lagnavn, spillere: sp } : l);
    return { felt: { lag: nyeLag } };
  });
}

/**
 * Endrer hvem som er A1/A2/B1/B2 på et Lagspill-lag MELLOM runder
 * (i motsetning til oppdaterLagspillLag, som kun virker i oppsettfasen).
 * Endrer ikke navn eller antall spillere — kun posisjonene.
 */
export async function endreLagspillOppstilling(turneringId, lagId, spillere) {
  const sp = _validerLagspillSpillere(spillere);
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.GROUP_PLAY) throw new Error('Oppstilling kan kun endres mens puljespill pågår.');
    const nyeLag = (t.lag ?? []).map(l => l.id === lagId ? { ...l, spillere: sp } : l);
    return { felt: { lag: nyeLag } };
  });
}

/**
 * Flytter et lag til en annen pulje.
 * Under puljespill beholdes alle kamper (og resultater) mellom lag som
 * fortsatt er i samme pulje. Kun manglende oppgjør legges til, og kun
 * kamper som involverer det flyttede laget i den gamle puljen fjernes.
 * Returnerer { slettedeResultater } — antall ferdigspilte kamper som
 * måtte fjernes (det flyttede lagets kamper i gammel pulje).
 */
export async function flyttLag(turneringId, lagId, tilPuljeId) {
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.SETUP && t.status !== T_STATUS.GROUP_PLAY) {
      throw new Error('Kan kun flytte lag før eller under puljespill.');
    }
    const fraPulje = (t.puljer ?? []).find(p => (p.lagIds ?? []).includes(lagId));
    if (fraPulje?.id === tilPuljeId) return { retur: { slettedeResultater: 0 } };

    let nyePuljer = (t.puljer ?? [])
      .map(p => ({ ...p, lagIds: (p.lagIds ?? []).filter(id => id !== lagId) }))
      .map(p => p.id === tilPuljeId ? { ...p, lagIds: [...p.lagIds, lagId] } : p);

    let slettedeResultater = 0;
    if (t.status === T_STATUS.GROUP_PLAY) {
      nyePuljer = nyePuljer.map(p => {
        const opprinnelig = t.puljer.find(op => op.id === p.id);
        const endret = JSON.stringify([...(opprinnelig?.lagIds ?? [])].sort()) !== JSON.stringify([...p.lagIds].sort());
        if (!endret) return p;
        const { kamper, slettet } = _tilpassKamperEtterFlytting(opprinnelig?.kamper ?? [], p.lagIds);
        slettedeResultater += slettet;
        return { ...p, kamper };
      });
    }

    return { felt: { puljer: nyePuljer }, retur: { slettedeResultater } };
  });
}

/**
 * Beholder kamper der begge lag fortsatt er i puljen, og legger til
 * de oppgjørene som mangler (round-robin) i nye runder etter de eksisterende.
 */
function _tilpassKamperEtterFlytting(gamleKamper, lagIds) {
  const iPulje    = new Set(lagIds);
  const parNokkel = (a, b) => [a, b].sort().join('|');

  const beholdt = gamleKamper.filter(k => iPulje.has(k.lag1Id) && iPulje.has(k.lag2Id));
  const slettet = gamleKamper.filter(k => k.ferdig && !(iPulje.has(k.lag1Id) && iPulje.has(k.lag2Id))).length;
  const finnes  = new Set(beholdt.map(k => parNokkel(k.lag1Id, k.lag2Id)));

  const maksRunde = beholdt.reduce((m, k) => Math.max(m, Number(k.runde) || 0), 0);
  let   nr        = beholdt.reduce((m, k) => Math.max(m, Number(k.kampNr) || 0), 0);
  const stempel   = Date.now().toString(36);

  const mangler = genererRoundRobin(lagIds).filter(k => !finnes.has(parNokkel(k.lag1Id, k.lag2Id)));
  // Komprimer rundenumrene (1, 3, 4 → 1, 2, 3) og legg dem etter eksisterende runder
  const rrRunder = [...new Set(mangler.map(k => k.runde))].sort((a, b) => a - b);
  const nye = mangler.map(k => {
    nr++;
    return {
      ...k,
      id:     `rr_${stempel}_${nr}`,
      kampNr: nr,
      runde:  maksRunde + rrRunder.indexOf(k.runde) + 1,
    };
  });

  return { kamper: [...beholdt, ...nye], slettet };
}

// ════════════════════════════════════════════════════════
// PULJESPILL
// ════════════════════════════════════════════════════════
export async function lagrePuljer(turneringId, puljer) {
  await updateDoc(doc(db, TS.TURNERINGER, turneringId), { puljer });
}

export async function startPuljespill(turneringId) {
  const puljeMedKamper = await _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.SETUP) throw new Error('Turneringen er allerede startet.');
    if (!t.lag?.length) throw new Error('Ingen lag registrert.');

    let puljer = t.puljer;
    // Lagspill: generer automatisk den ene puljen (alle lag) hvis den ikke finnes ennå.
    if (t.konfig?.spillformat === 'lagspill' && !puljer?.length) {
      puljer = genererLagspillPulje(t.lag);
    }
    if (!puljer?.length) throw new Error('Generer puljer først.');

    const antallPuljer   = puljer.length;
    const antallBaner    = t.antallBaner ?? t.konfig?.antallBaner ?? 6;
    const minLagPerPulje = Math.min(...puljer.map(p => p.lagIds?.length ?? 0));

    let medKamper;
    // Global rotasjon for 4 puljer / 6 baner — krever nøyaktig 4 lag per pulje
    if (antallPuljer === 4 && antallBaner === 6 && minLagPerPulje === 4) {
      medKamper = genererKamperMed4Puljer6Baner(puljer);
    // Global rotasjon for 3 puljer / 6 baner — krever 5 lag per pulje
    } else if (antallPuljer === 3 && antallBaner === 6 && minLagPerPulje >= 5) {
      medKamper = genererKamperMed3Puljer6Baner(puljer);
    // Global rotasjon for 2 puljer / 6 baner — krever 6 lag per pulje
    } else if (antallPuljer === 2 && antallBaner === 6 && minLagPerPulje >= 6) {
      medKamper = genererKamperMed2Puljer6Baner(puljer);
    } else {
      // Standard round-robin for alle andre kombinasjoner
      medKamper = puljer.map(p => ({ ...p, kamper: genererRoundRobin(p.lagIds) }));
    }

    return {
      felt: { puljer: medKamper, status: T_STATUS.GROUP_PLAY, startDato: serverTimestamp() },
      retur: medKamper,
    };
  });

  visMelding('Puljespill startet!');
  return puljeMedKamper;
}

/**
 * Lagrer DELVIS fremgang i en Lagspill-kamp — brukes til autolagring mens
 * admin registrerer delspill etter hvert (de spilles ofte samtidig på ulike
 * baner, og man må kunne forlate kampen og komme tilbake senere).
 *
 * `endringer` er { [delspillIndeks]: {par, l1, l2} } — KUN delspillene denne
 * enheten har endret. De flettes inn i det som allerede ligger lagret, slik
 * at to enheter som registrerer hvert sitt delspill samtidig ikke
 * overskriver hverandre.
 *
 * Setter aldri ferdig:true — det gjør kun registrerPuljeresultat(). Er kampen
 * allerede endelig lagret, gjøres ingenting (hindrer at en forsinket
 * autolagring gjør en ferdig kamp uferdig igjen).
 */
export async function lagreLagspillFremgang(turneringId, puljeId, kampId, endringer) {
  const oppføringer = Object.entries(endringer ?? {});
  if (!oppføringer.length) return;

  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.GROUP_PLAY) return null;
    if (t.konfig?.spillformat !== 'lagspill') return null;

    const kamp = (t.puljer ?? []).find(p => p.id === puljeId)?.kamper?.find(k => k.id === kampId);
    if (!kamp || kamp.ferdig) return null;

    const format = t.konfig?.kampformatLagspill ?? lagLagspillKampformat();
    const games  = [...(kamp.games ?? []), null, null, null, null, null].slice(0, 5);

    for (const [iStr, g] of oppføringer) {
      const i = Number(iStr);
      if (!(i >= 0 && i <= 4) || !g || g.l1 == null || g.l2 == null) continue;
      const val = validerLagspillDelspill(g.l1, g.l2, i === 4, format);
      if (!val.ok) throw new Error(`Delspill ${i + 1}: ${val.feil}`);
      games[i] = { par: g.par ?? null, l1: g.l1, l2: g.l2 };
    }
    // Mixed-parene (delspill 3–4) følger alltid samme oppsett — hold etiketten i sync
    for (const i of [2, 3]) {
      const g = oppføringer.find(([k]) => Number(k) === i)?.[1];
      if (g?.par && games[i]) games[i] = { ...games[i], par: g.par };
    }

    return {
      felt: { puljer: _byttPuljeKamp(t.puljer, puljeId, kampId, k => ({ ...k, games, ferdig: false })) },
    };
  });
}

export async function registrerPuljeresultat(turneringId, puljeId, kampId, lag1Poeng, lag2Poeng, games = null) {
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.GROUP_PLAY) throw new Error('Puljespill er ikke aktivt.');
    _finnPuljeKamp(t, puljeId, kampId);

    const erLagspill = t.konfig?.spillformat === 'lagspill';
    const format = erLagspill
      ? (t.konfig?.kampformatLagspill ?? lagLagspillKampformat())
      : (t.konfig?.kampformatPulje ?? STANDARD_KAMPFORMAT);

    let p1 = lag1Poeng, p2 = lag2Poeng;

    if (erLagspill) {
      if (!games?.length || games.length < 4) throw new Error('Alle 4 delspill må registreres.');
      for (let i = 0; i < 4; i++) {
        const val = validerLagspillDelspill(games[i]?.l1, games[i]?.l2, false, format);
        if (!val.ok) throw new Error(`Delspill ${i + 1}: ${val.feil}`);
      }
      if (games[4]) {
        const valDb = validerLagspillDelspill(games[4].l1, games[4].l2, true, format);
        if (!valDb.ok) throw new Error(`Dreambreaker: ${valDb.feil}`);
      }
      const stilling = beregnLagspill(games);
      if (!stilling.ferdig) throw new Error('Kampen er ikke avgjort ennå — sjekk om dreambreaker mangler.');
      p1 = stilling.lag1Seire;
      p2 = stilling.lag2Seire;
    } else if (format.type === 'best_of_3') {
      if (!games?.length) throw new Error('Registrer resultatet game for game.');
      for (let i = 0; i < games.length; i++) {
        const val = validerResultat(games[i].l1, games[i].l2, format);
        if (!val.ok) throw new Error(`Game ${i + 1}: ${val.feil}`);
      }
      const stilling = beregnBestOf3(games);
      if (!stilling.ferdig) throw new Error('Kampen er ikke ferdig ennå.');
      p1 = stilling.lag1Seire;
      p2 = stilling.lag2Seire;
    } else {
      const valider = validerResultat(p1, p2, format);
      if (!valider.ok) throw new Error(valider.feil);
    }

    const nyePuljer = _byttPuljeKamp(t.puljer, puljeId, kampId, k => ({
      ...k,
      lag1Poeng: p1,
      lag2Poeng: p2,
      ferdig:    true,
      walkover:  false,
      ...(games ? { games } : {}),
    }));
    return { felt: { puljer: nyePuljer } };
  });
}

/**
 * Bygger et walkover-resultat som er gyldig i kampens format.
 * Ingen poeng fra delspill/games lagres, slik at poeng%-statistikken
 * ikke påvirkes av kamper som ikke ble spilt.
 */
function _walkoverResultat(format, lag1Vinner) {
  let vinner, taper = 0;
  if (format?.type === 'lagspill') vinner = 3;
  else if (format?.type === 'best_of_3') vinner = 2;
  else vinner = format?.points_to_win ?? STANDARD_KAMPFORMAT.points_to_win;
  return {
    lag1Poeng: lag1Vinner ? vinner : taper,
    lag2Poeng: lag1Vinner ? taper  : vinner,
    games:     [],
  };
}

/** Walkover i puljespill. `vinnerId` = laget som tildeles seieren. */
export async function registrerWalkover(turneringId, puljeId, kampId, vinnerId) {
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.GROUP_PLAY) throw new Error('Puljespill er ikke aktivt.');
    const kamp = _finnPuljeKamp(t, puljeId, kampId);
    if (vinnerId !== kamp.lag1Id && vinnerId !== kamp.lag2Id) throw new Error('Ukjent vinner.');

    const erLagspill = t.konfig?.spillformat === 'lagspill';
    const format = erLagspill
      ? (t.konfig?.kampformatLagspill ?? lagLagspillKampformat())
      : (t.konfig?.kampformatPulje ?? STANDARD_KAMPFORMAT);
    const lag1Vinner = kamp.lag1Id === vinnerId;

    const nyePuljer = _byttPuljeKamp(t.puljer, puljeId, kampId, k => ({
      ...k,
      ..._walkoverResultat(format, lag1Vinner),
      ferdig:   true,
      walkover: true,
      taperId:  lag1Vinner ? k.lag2Id : k.lag1Id,
    }));
    return { felt: { puljer: nyePuljer } };
  });
}

// ════════════════════════════════════════════════════════
// SLUTTSPILL
// ════════════════════════════════════════════════════════
export async function startSluttspill(turneringId) {
  const sluttspill = await _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.PLAYOFF_SEEDING && t.status !== T_STATUS.GROUP_PLAY) {
      throw new Error('Turneringen er ikke klar for sluttspill.');
    }

    const kval  = kvalifiserTilSluttspill(t);
    const modus = t.konfig?.seedingModus ?? SEEDING_MODUS.STANDARD;
    // seedALag gir ferdig seed-rekkefølge for alle tre moduser (standard/trekning/kryss)
    const seedetA = seedALag(kval.A, t.puljer, modus, kval);

    const aBracket = genererABracket(seedetA, t.konfig);
    const bBracket = kval.B.length >= 2 ? genererBCBracket(kval.B, 'B', 9,  t.konfig) : [];
    const cBracket = kval.C.length >= 2 ? genererBCBracket(kval.C, 'C', 17, t.konfig) : [];

    const ss = {
      A: { lagIds: kval.A, seeding: seedetA, kamper: aBracket },
      B: { lagIds: kval.B, kamper: bBracket },
      C: { lagIds: kval.C, kamper: cBracket },
    };

    return {
      felt: {
        sluttspill:  ss,
        status:      T_STATUS.PLAYOFFS,
        kvalifisert: { A: kval.A, B: kval.B, C: kval.C },
      },
      retur: ss,
    };
  });

  visMelding('Sluttspill startet!');
  return sluttspill;
}

/**
 * Setter resultat på én sluttspillkamp og flytter vinner/taper videre.
 * Ren funksjon — brukes både av vanlig registrering og walkover.
 */
function _settSluttspillResultat(t, nivaa, kampId, lag1Poeng, lag2Poeng, games, ekstra = {}) {
  const bracket = [...(t.sluttspill?.[nivaa]?.kamper ?? [])];
  const kampIdx = bracket.findIndex(k => k.id === kampId);
  if (kampIdx < 0) throw new Error('Kamp ikke funnet.');

  const kamp = bracket[kampIdx];
  if (!kamp.lag1Id || !kamp.lag2Id) throw new Error('Begge lag må være kjent før kampen kan registreres.');

  const vinnerId = lag1Poeng > lag2Poeng ? kamp.lag1Id : kamp.lag2Id;
  const taperId  = lag1Poeng > lag2Poeng ? kamp.lag2Id : kamp.lag1Id;

  bracket[kampIdx] = {
    ...kamp, lag1Poeng, lag2Poeng, ferdig: true, vinnerId, taperId,
    ...(games ? { games } : {}),
    ...ekstra,
  };

  // Automatisk progresjon — flytt lag til neste kamp
  const plasser = (tilId, lagId) => {
    if (!tilId) return;
    const nIdx = bracket.findIndex(k => k.id === tilId);
    if (nIdx < 0) return;
    const neste = bracket[nIdx];
    bracket[nIdx] = {
      ...neste,
      lag1Id: neste.lag1Id === null ? lagId : neste.lag1Id,
      lag2Id: neste.lag1Id !== null && neste.lag2Id === null ? lagId : neste.lag2Id,
    };
  };
  plasser(kamp.winner_to, vinnerId);
  plasser(kamp.loser_to,  taperId);

  return {
    ...t.sluttspill,
    [nivaa]: { ...t.sluttspill[nivaa], kamper: bracket },
  };
}

export async function registrerSluttspillResultat(turneringId, nivaa, kampId, lag1Poeng, lag2Poeng, games = null) {
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.PLAYOFFS) throw new Error('Sluttspill er ikke aktivt.');

    const kamp = (t.sluttspill?.[nivaa]?.kamper ?? []).find(k => k.id === kampId);
    if (!kamp) throw new Error('Kamp ikke funnet.');
    if (kamp.ferdig) throw new Error('Kampen er allerede registrert — bruk «Rediger» for å endre den.');
    const format = hentFormatForRunde(kamp.runde, t.konfig, kamp.format ?? null);

    if (format.type === 'best_of_3' && games?.length) {
      for (let i = 0; i < games.length; i++) {
        const val = validerResultat(games[i].l1, games[i].l2, format);
        if (!val.ok) throw new Error('Game ' + (i + 1) + ': ' + val.feil);
      }
    } else {
      const val = validerResultat(lag1Poeng, lag2Poeng, format);
      if (!val.ok) throw new Error(val.feil);
    }

    const nytt = _settSluttspillResultat(t, nivaa, kampId, lag1Poeng, lag2Poeng, games, { walkover: false });
    return { felt: { sluttspill: nytt }, retur: nytt };
  });
}

/** Walkover i sluttspillet — vinneren går videre som ved et vanlig resultat. */
export async function registrerSluttspillWalkover(turneringId, nivaa, kampId, vinnerId) {
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.PLAYOFFS) throw new Error('Sluttspill er ikke aktivt.');
    const kamp = (t.sluttspill?.[nivaa]?.kamper ?? []).find(k => k.id === kampId);
    if (!kamp) throw new Error('Kamp ikke funnet.');
    if (kamp.ferdig) throw new Error('Kampen er allerede registrert — bruk «Rediger» for å endre den.');
    if (vinnerId !== kamp.lag1Id && vinnerId !== kamp.lag2Id) throw new Error('Ukjent vinner.');

    const format = hentFormatForRunde(kamp.runde, t.konfig, kamp.format ?? null);
    const res = _walkoverResultat(format, kamp.lag1Id === vinnerId);
    const nytt = _settSluttspillResultat(t, nivaa, kampId, res.lag1Poeng, res.lag2Poeng, res.games, { walkover: true });
    return { felt: { sluttspill: nytt }, retur: nytt };
  });
}

export async function oppdaterKampformat(turneringId, nivaa, kampId, format) {
  return _endreTurnering(turneringId, t => {
    const kamper = [...(t.sluttspill?.[nivaa]?.kamper ?? [])];
    const idx    = kamper.findIndex(k => k.id === kampId);
    if (idx < 0) throw new Error('Kamp ikke funnet.');
    kamper[idx] = { ...kamper[idx], format };
    return { felt: { [`sluttspill.${nivaa}.kamper`]: kamper } };
  });
}

export async function nullstillNedstrømsKamper(turneringId, nivaa, kampId) {
  return _endreTurnering(turneringId, t => {
    const kamper = [...(t.sluttspill?.[nivaa]?.kamper ?? [])];
    const kamp   = kamper.find(k => k.id === kampId);
    if (!kamp) throw new Error('Kamp ikke funnet.');

    const nullstillIds = new Set();
    const samleNedstrøms = (id) => {
      const k = kamper.find(k => k.id === id);
      if (!k) return;
      nullstillIds.add(id);
      if (k.winner_to) samleNedstrøms(k.winner_to);
      if (k.loser_to)  samleNedstrøms(k.loser_to);
    };
    if (kamp.winner_to) samleNedstrøms(kamp.winner_to);
    if (kamp.loser_to)  samleNedstrøms(kamp.loser_to);

    // Behold et lag i en nedstrøms kamp kun hvis det kom dit fra en kamp
    // som IKKE nullstilles, eller hvis det sto der fra start (bye/seed).
    // (Tidligere ble begge plassene beholdt så lenge én kildekamp var ferdig,
    //  slik at gammel vinner ble stående og ny vinner aldri ble flyttet videre.)
    const beholdLag = (k, lagId) => {
      if (!lagId) return null;
      const kilder = kamper.filter(fk => fk.winner_to === k.id || fk.loser_to === k.id);
      const fraKilde = fk => (fk.winner_to === k.id ? fk.vinnerId : fk.taperId) === lagId;
      const kilde = kilder.find(fraKilde);
      if (!kilde) return lagId;                                  // bye / seedet direkte inn
      const nullstilt = kilde.id === kampId || nullstillIds.has(kilde.id);
      return nullstilt ? null : lagId;
    };

    const nyeKamper = kamper.map(k => {
      if (!nullstillIds.has(k.id)) return k;
      return {
        ...k,
        lag1Id:    beholdLag(k, k.lag1Id),
        lag2Id:    beholdLag(k, k.lag2Id),
        lag1Poeng: null,
        lag2Poeng: null,
        ferdig:    false,
        vinnerId:  null,
        taperId:   null,
      };
    });

    const redigertIdx = nyeKamper.findIndex(k => k.id === kampId);
    if (redigertIdx >= 0) {
      nyeKamper[redigertIdx] = {
        ...nyeKamper[redigertIdx],
        lag1Poeng: null, lag2Poeng: null,
        ferdig: false, vinnerId: null, taperId: null, walkover: false,
      };
    }

    return { felt: { [`sluttspill.${nivaa}.kamper`]: nyeKamper } };
  });
}

// ════════════════════════════════════════════════════════
// KONFIG
// ════════════════════════════════════════════════════════
export async function oppdaterTurneringKonfig(turneringId, oppdatering) {
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.SETUP) throw new Error('Kan kun endre konfig i oppsettfasen.');
    const { navn, antallBaner, ...konfig } = oppdatering;
    const felt = { konfig: { ...t.konfig, ...konfig } };
    if (navn)        felt.navn        = navn;
    if (antallBaner) { felt.antallBaner = antallBaner; felt.konfig.antallBaner = antallBaner; }
    return { felt };
  });
}

// ════════════════════════════════════════════════════════
// AVSLUTT / SLETT
// ════════════════════════════════════════════════════════
export async function avsluttTurnering(turneringId) {
  const rangeringRen = await _endreTurnering(turneringId, t => {
    const rangering = beregnEndeligRangering(t)
      .map(r => ({ plass: r.plass, lagId: r.lag?.id ?? r.lag?.lagId ?? null, navn: r.lag?.navn ?? '?' }))
      .filter(r => r.lagId);
    return {
      felt: { status: T_STATUS.FINISHED, avsluttet: serverTimestamp(), rangering },
      retur: rangering,
    };
  });
  visMelding('Turnering avsluttet!');
  return rangeringRen;
}

export async function slettTurnering(turneringId) {
  await updateDoc(doc(db, TS.TURNERINGER, turneringId), {
    status:  'slettet',
    slettet: serverTimestamp(),
  });
}

/**
 * Nullstiller sluttspillet — sletter bracket-data og setter
 * status tilbake til PLAYOFF_SEEDING slik at admin kan
 * justere seeding og starte sluttspillet på nytt.
 */
export async function nullstillSluttspill(turneringId) {
  return _endreTurnering(turneringId, t => {
    if (t.status !== T_STATUS.PLAYOFFS) throw new Error('Kan bare nullstille et aktivt sluttspill.');
    return { felt: { sluttspill: null, status: T_STATUS.PLAYOFF_SEEDING } };
  });
}
