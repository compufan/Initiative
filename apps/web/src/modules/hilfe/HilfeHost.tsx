import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { dialogeBeobachten, dialogeOffen } from '../../lib/dialogVerlauf.js';
import { useSession } from '../../state/session.js';
import { ErsteSchritteSheet } from './ErsteSchritteSheet.js';
import { gemerkt, merken, ruhigerMoment, vonAlleinZeigen } from './ersteSchritte.js';
import { FehlerMeldenSheet, MeineFehlerSheet } from './FehlerMeldenSheet.js';
import { useHilfe } from './hilfeStore.js';
import { NeuigkeitenSheet } from './NeuigkeitenSheet.js';
import {
  alleNeuigkeiten,
  alsGesehenMerken,
  bandAusblenden,
  beimStart,
  type Neuigkeit,
} from './neuigkeiten.js';

/**
 * Die Hilfe-Blätter, einmal für die ganze App – und was beim Start von allein
 * aufgeht:
 *
 * * Nach einem Update „Neu in dieser Version“ mit dem, was dieses Gerät noch
 *   nicht gesehen hat.
 * * Für ein neues Konto (jünger als zwei Wochen) einmal „Erste Schritte“ –
 *   nicht, solange die App gerade nach der E-Mail-Adresse fragt.
 *
 * Beides nur in einem ruhigen Moment ({@link ruhigerMoment}): auf der
 * Chatliste, ohne einen anderen offenen Dialog. Vorher ging es beim Start auf
 * jeder Seite auf – über dem Chat aus einer Mitteilung, über der Verwaltung,
 * über dem Profil, in dem man gerade „Abmelden“ tippen wollte. Wer mitten in
 * etwas ist, bekommt es, sobald er auf der Chatliste ankommt.
 */
export function HilfeHost() {
  const blatt = useHilfe((state) => state.blatt);
  const oeffnen = useHilfe((state) => state.oeffnen);
  const schliessen = useHilfe((state) => state.schliessen);
  const user = useSession((state) => state.user);
  const userId = user?.id ?? null;
  const [neue, setNeue] = useState<Neuigkeit[] | null>(null);
  const pfad = useLocation().pathname;
  const offeneDialoge = useSyncExternalStore(dialogeBeobachten, dialogeOffen);
  // Für wen schon etwas von allein aufging: höchstens eins je Start, und nicht
  // gleich das nächste, sobald das erste zu ist.
  const schonGezeigt = useRef<string | null>(null);

  // Einmal je angemeldeter Person – im ersten ruhigen Moment.
  useEffect(() => {
    const jetzt = useSession.getState().user;
    if (!jetzt || schonGezeigt.current === jetzt.id) return;
    if (useHilfe.getState().blatt) return;
    if (!ruhigerMoment({ pfad, dialogeOffen: offeneDialoge })) return;
    const seitUpdate = beimStart();
    if (seitUpdate.length > 0) {
      schonGezeigt.current = jetzt.id;
      setNeue(seitUpdate);
      oeffnen('neuigkeiten');
      return;
    }
    if (
      vonAlleinZeigen({
        createdAt: jetzt.createdAt,
        erledigtGemerkt: gemerkt(jetzt.id),
        andererDialog: jetzt.emailNachfragen === true,
      })
    ) {
      schonGezeigt.current = jetzt.id;
      oeffnen('ersteSchritte');
    }
  }, [userId, pfad, offeneDialoge, oeffnen]);

  function neuigkeitenZu() {
    alsGesehenMerken();
    bandAusblenden();
    setNeue(null);
    schliessen();
  }

  function ersteSchritteZu() {
    if (userId) merken(userId);
    schliessen();
  }

  return (
    <>
      <FehlerMeldenSheet open={blatt === 'fehler'} onClose={schliessen} />
      <MeineFehlerSheet open={blatt === 'meineFehler'} onClose={schliessen} />
      <NeuigkeitenSheet
        open={blatt === 'neuigkeiten'}
        onClose={neuigkeitenZu}
        eintraege={neue ?? alleNeuigkeiten()}
        nurNeue={neue != null}
      />
      <ErsteSchritteSheet open={blatt === 'ersteSchritte'} onClose={ersteSchritteZu} />
    </>
  );
}
