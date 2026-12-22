import { useEffect, useState } from 'react';
import { useSession } from '../../state/session.js';
import { ErsteSchritteSheet } from './ErsteSchritteSheet.js';
import { gemerkt, merken, vonAlleinZeigen } from './ersteSchritte.js';
import { FehlerMeldenSheet, MeineFehlerSheet } from './FehlerMeldenSheet.js';
import { useHilfe } from './hilfeStore.js';
import { NeuigkeitenSheet } from './NeuigkeitenSheet.js';
import { alleNeuigkeiten, alsGesehenMerken, beimStart, type Neuigkeit } from './neuigkeiten.js';

/**
 * Die Hilfe-Blätter, einmal für die ganze App – und was beim Start von allein
 * aufgeht:
 *
 * * Nach einem Update „Neu in dieser Version“ mit dem, was dieses Gerät noch
 *   nicht gesehen hat.
 * * Für ein neues Konto (jünger als zwei Wochen) einmal „Erste Schritte“ –
 *   nicht, solange die App gerade nach der E-Mail-Adresse fragt.
 */
export function HilfeHost() {
  const blatt = useHilfe((state) => state.blatt);
  const oeffnen = useHilfe((state) => state.oeffnen);
  const schliessen = useHilfe((state) => state.schliessen);
  const user = useSession((state) => state.user);
  const userId = user?.id ?? null;
  const [neue, setNeue] = useState<Neuigkeit[] | null>(null);

  // Einmal je angemeldeter Person.
  useEffect(() => {
    const jetzt = useSession.getState().user;
    if (!jetzt) return;
    const seitUpdate = beimStart();
    if (seitUpdate.length > 0) {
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
      oeffnen('ersteSchritte');
    }
  }, [userId, oeffnen]);

  function neuigkeitenZu() {
    alsGesehenMerken();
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
