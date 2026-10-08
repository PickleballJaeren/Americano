// ════════════════════════════════════════════════════════
// lyttere.js — alle onSnapshot-abonnementer
// ════════════════════════════════════════════════════════
import {
  db, SAM,
  collection, doc,
  query, where, orderBy, onSnapshot,
} from './firebase.js';
import { app, erMix, erKval } from './state.js';
import { visFBFeil } from './ui.js';

// ── Interne referanser til avmeldingsfunksjoner ──────────
let spillerLytterAvmeld = null;
let kampLytterAvmeld    = null;

// Tilstand for kamp-lytteren — gjør det mulig å gjenbruke data som
// allerede er mottatt i stedet for å hente de samme kampene på nytt med getDocs.
let _kampLytterModus     = null;  // 'runde' | 'okt'
let _kampLytterTreningId = null;
let _kampLytterRunde     = null;
let _kampLytterCallbacks = {};
let _sisteKampDocs       = null;  // siste mottatte dokumenter (hele økten i 'okt'-modus)
let _kampDataBekreftet   = false; // true når minst ett snapshot er bekreftet av serveren
let _kampLytterGen       = 0;     // økes ved hver ny lytter — ignorerer utdaterte snapshots

/** Filtrerer mottatte kamper til gjeldende runde og sender dem videre. */
function _emitRundeKamper() {
  if (!_sisteKampDocs) return;
  const kamper = _kampLytterModus === 'okt'
    ? _sisteKampDocs.filter(k => k.rundeNr === app.runde)
    : _sisteKampDocs;
  _kampLytterCallbacks.onKamper?.(kamper);
}

/**
 * Returnerer ALLE kamper i aktiv økt fra den levende lytteren (mix/kval),
 * eller null hvis lytteren ikke har ferske, server-bekreftede data.
 * Brukes i stedet for getDocs(treningId) — sparer én full lesing av
 * øktens kamper per enhet per runde.
 */
export function getAlleOktKamper() {
  if (_kampLytterModus !== 'okt' || !_kampDataBekreftet || !kampLytterAvmeld) return null;
  if (_kampLytterTreningId !== app.treningId) return null;
  return _sisteKampDocs.map(k => ({ ...k }));
}

/**
 * Returnerer kampene i GJELDENDE runde fra den levende lytteren, eller null
 * hvis lytteren ikke har ferske, server-bekreftede data for denne runden.
 */
export function getRundeKamperFraLytter() {
  if (!_kampDataBekreftet || !kampLytterAvmeld) return null;
  if (_kampLytterTreningId !== app.treningId) return null;
  if (_kampLytterModus === 'okt') {
    return _sisteKampDocs.filter(k => k.rundeNr === app.runde).map(k => ({ ...k }));
  }
  if (_kampLytterRunde !== app.runde) return null;
  return _sisteKampDocs.map(k => ({ ...k }));
}

function _stoppKampLytter() {
  _kampLytterGen++;
  if (kampLytterAvmeld) { try { kampLytterAvmeld(); } catch (_) {} kampLytterAvmeld = null; }
  _kampLytterModus     = null;
  _kampLytterTreningId = null;
  _kampLytterRunde     = null;
  _sisteKampDocs       = null;
  _kampDataBekreftet   = false;
}

/** true når spiller-lytteren er aktiv. */
export function harSpillerLytter() { return !!spillerLytterAvmeld; }

/** Stopper spiller-lytteren (f.eks. ved klubbytte). */
export function stoppSpillerLytter() {
  if (spillerLytterAvmeld) { try { spillerLytterAvmeld(); } catch (_) {} spillerLytterAvmeld = null; }
}

// ════════════════════════════════════════════════════════
// SPILLER-LYTTER
// Kalles fra app.js etter klubbvalg.
// callbacks: { onSpillere(spillere) }
// ════════════════════════════════════════════════════════
export function lyttPaaSpillere(aktivKlubbId, callbacks = {}) {
  if (!db) return;
  if (!aktivKlubbId) {
    app.spillere = [];
    callbacks.onSpillere?.([]);
    return;
  }
  if (spillerLytterAvmeld) { try { spillerLytterAvmeld(); } catch (_) {} }
  document.getElementById('spiller-laster').style.display = 'flex';

  spillerLytterAvmeld = onSnapshot(
    query(collection(db, SAM.SPILLERE), where('klubbId', '==', aktivKlubbId), orderBy('rating', 'desc')),
    (snap) => {
      document.getElementById('spiller-laster').style.display = 'none';
      app.spillere = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      callbacks.onSpillere?.(app.spillere);
    },
    (feil) => {
      document.getElementById('spiller-laster').style.display = 'none';
      visFBFeil('Feil ved lasting av spillere: ' + (feil?.message ?? feil));
    }
  );

  return spillerLytterAvmeld;
}

// ════════════════════════════════════════════════════════
// KAMP-LYTTER
// Separat slik at den kan restartes ved ny runde.
// callbacks: { onKamper(kamper), onKampStatusReset() }
// ════════════════════════════════════════════════════════
export function startKampLytter(callbacks = {}) {
  if (!db || !app.treningId) return;

  // Mix/kvalifisering: lytt på ALLE kamper i økten med én lytter som
  // beholdes hele økten. Ved ny runde filtreres de mottatte dataene lokalt
  // i stedet for å starte en ny lytter + lese hele økten med getDocs
  // i resultat-/live-tabellene. Firestore fakturerer da kun endrede
  // dokumenter etter første lesing.
  const modus = (erMix() || erKval()) ? 'okt' : 'runde';

  if (modus === 'okt' && kampLytterAvmeld &&
      _kampLytterModus === 'okt' && _kampLytterTreningId === app.treningId) {
    _kampLytterCallbacks = callbacks;
    callbacks.onKampStatusReset?.();
    _emitRundeKamper();
    return kampLytterAvmeld;
  }

  _stoppKampLytter();
  callbacks.onKampStatusReset?.();

  _kampLytterModus     = modus;
  _kampLytterTreningId = app.treningId;
  _kampLytterRunde     = app.runde;
  _kampLytterCallbacks = callbacks;

  const spørring = modus === 'okt'
    ? query(collection(db, SAM.KAMPER), where('treningId', '==', app.treningId))
    : query(
        collection(db, SAM.KAMPER),
        where('treningId', '==', app.treningId),
        where('rundeNr',   '==', app.runde),
      );

  const gen = ++_kampLytterGen;
  kampLytterAvmeld = onSnapshot(
    spørring,
    snap => {
      if (gen !== _kampLytterGen) return; // utdatert lytter
      _sisteKampDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      if (!snap.metadata.fromCache) _kampDataBekreftet = true;
      _emitRundeKamper();
    },
    feil => visFBFeil('Lyttefeil (kamper): ' + (feil?.message ?? feil))
  );

  return kampLytterAvmeld;
}

// ════════════════════════════════════════════════════════
// ØKT-LYTTER + KAMP-LYTTER
// callbacks: {
//   onOktOppdatert(data),
//   onNyRunde(),
//   onOktAvsluttet(),
//   onKamper(kamper),
//   onKampStatusReset(),
// }
// ════════════════════════════════════════════════════════
export function startLyttere(callbacks = {}) {
  if (!db || !app.treningId) return;

  // Nullstill lokal skjerm-tilstand ved oppstart
  app._adminSkjerm = 'baner';

  const l1 = onSnapshot(
    doc(db, SAM.TRENINGER, app.treningId),
    snap => {
      if (!snap.exists()) {
        // Treningsdokumentet er slettet (avbryt økt) — naviger alle enheter bort til hjem
        callbacks.onOktAvbrutt?.();
        return;
      }
      const data = snap.data() ?? {};

      // Les forrige runde FRA FIRESTORE — ikke fra app.runde som kan være utdatert
      const forrigeRunde   = app._forrigeFirestoreRunde ?? data.gjeldendRunde ?? 1;
      const nyRunde        = data.gjeldendRunde ?? forrigeRunde;


      app._forrigeFirestoreRunde = nyRunde;

      app.runde        = nyRunde;
      app.baneOversikt = data.baneOversikt  ?? [];
      app.venteliste   = data.venteliste    ?? [];

      // Synkroniser gruppe-lister fra Firestore — disse kan endres av
      // _lagreRedigerBaner() og bekreftNesteRunde() på andre enheter
      // eller etter gjenoppretting. Uten dette leser resultat.js og
      // trening.js utdaterte grupper fra minnet.
      if (data.kvalGruppeA  !== undefined) app.kvalGruppeA  = data.kvalGruppeA;
      if (data.kvalGruppeB  !== undefined) app.kvalGruppeB  = data.kvalGruppeB;
      if (data.mixAbGruppeA !== undefined) app.mixAbGruppeA = data.mixAbGruppeA;
      if (data.mixAbGruppeB !== undefined) app.mixAbGruppeB = data.mixAbGruppeB;

      callbacks.onOktOppdatert?.(data);

      // Økt avsluttet av admin — naviger alle til sluttresultat
      if (data.status === 'avsluttet') {
        if (app.treningId) sessionStorage.setItem('aktivTreningId', app.treningId);
        stoppLyttere();
        callbacks.onOktAvsluttet?.();
        return;
      }

      // Ny runde startet av admin — restart kamp-lytter og naviger til baneoversikten.
      // Kall også onAdminSkjermEndret('baner') eksplisitt slik at tilskuere som sitter
      // på resultatskjermen navigeres tilbake til baneoversikten.
      if (nyRunde > forrigeRunde && forrigeRunde !== 0) {
        app._adminSkjerm = 'baner';  // nullstill slik at neste resultatvisning trigges
        startKampLytter(callbacks);
        callbacks.onNyRunde?.();
        callbacks.onAdminSkjermEndret?.('baner');
        return;
      }

      // Synkroniser deltakere til admin sin skjerm via adminSkjerm-feltet.
      // Tilstandsfelt — alltid konsistent, ingen race condition.
      const adminSkjerm   = data.adminSkjerm ?? 'baner';
      const forrigeSkjerm = app._adminSkjerm ?? 'baner';
      app._adminSkjerm    = adminSkjerm;

      if (adminSkjerm !== forrigeSkjerm) {
        callbacks.onAdminSkjermEndret?.(adminSkjerm);
      }
    },
    feil => visFBFeil('Lyttefeil (økt): ' + (feil?.message ?? feil))
  );

  app.lyttere.push(l1);
  startKampLytter(callbacks);  // start kamp-lytter for gjeldende runde
}

// ════════════════════════════════════════════════════════
// ØKT-OPPSTARTSLYTTER
// Lytter på aktive treninger for klubben mens tilskuer
// er i appen uten aktiv økt. Når admin oppretter en økt,
// kalles onNyOktFunnet(treningId) automatisk.
// Stoppes så snart en økt er funnet (eller ved klubbbytte).
// ════════════════════════════════════════════════════════
let oktOppstartsLytterAvmeld = null;

export function startOktOppstartsLytter(aktivKlubbId, callbacks = {}) {
  if (!db || !aktivKlubbId) return;
  stoppOktOppstartsLytter();

  oktOppstartsLytterAvmeld = onSnapshot(
    query(
      collection(db, 'treninger'),
      where('status', '==', 'aktiv'),
      where('klubbId', '==', aktivKlubbId)
    ),
    (snap) => {
      if (snap.empty) return;
      const treningDoc = snap.docs[0];
      // Stopp lytteren — vi har funnet en økt, gjenoppretting tar over
      stoppOktOppstartsLytter();
      callbacks.onNyOktFunnet?.(treningDoc.id);
    },
    (feil) => {
      console.warn('[OktOppstartsLytter]', feil?.message ?? feil);
    }
  );
}

export function stoppOktOppstartsLytter() {
  if (oktOppstartsLytterAvmeld) {
    try { oktOppstartsLytterAvmeld(); } catch (_) {}
    oktOppstartsLytterAvmeld = null;
  }
}

export function stoppLyttere() {
  app.lyttere.forEach(l => { try { l(); } catch (_) {} });
  app.lyttere = [];
  _stoppKampLytter();
  // Spiller-lytteren beholdes: den er klubb-bred (ikke økt-spesifikk) og
  // leverer ny rating automatisk når økten avsluttes. Å stoppe og starte
  // den på nytt ville lest ALLE spillerdokumentene på nytt på hver enhet.
  // Den stoppes eksplisitt ved klubbytte (stoppSpillerLytter).
}
