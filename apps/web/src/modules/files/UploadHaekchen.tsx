import { useEffect, useState, type ReactNode } from 'react';
import { istTresor } from '../../lib/e2e/tresorSpeicher.js';
import { useChatE2e } from '../messenger/VerschluesselungInfo.js';
import { sucheAus } from './dateiSuche.js';
import { tr } from '../../lib/sprache.js';

/** Was beim Hochladen angehakt ist. */
export interface UploadWahl {
  verschluesseln: boolean;
  /** „Von der Kontextsuche ausnehmen“ (Inhalte erschliessen, spätere Stufen). */
  kontextAus: boolean;
  /** „Von der normalen Suche ausnehmen“ (`/dateien/suche`). */
  sucheAus: boolean;
}

/**
 * Drei Häkchen für jedes direkte Hochladen (eine oder mehrere Dateien):
 * Verschlüsseln, von der Kontextsuche ausnehmen, von der normalen Suche
 * ausnehmen.
 *
 *  * Verschlüsseln ist in verschlüsselten Chats und Sammlungen an und
 *    gesperrt, sonst aus (in Sammlungen frei wählbar).
 *  * Die beiden Such-Häkchen sind vorab gesetzt, wenn die Ziel-Sammlung „meine
 *    Dateien … ausnehmen“ eingestellt hat.
 *
 * Die Such-Häkchen gelten der Datei-Familie (`complete`: `sucheAus`,
 * `kontextAus`, bzw. `PUT /dateien/suche/aus`).
 */
export function useUploadHaekchen(ziel: {
  collectionId?: string | null;
  conversationId?: string | null;
}): { wahl: UploadWahl; gesperrt: boolean; steuerung: ReactNode } {
  const chatE2e = useChatE2e(ziel.conversationId ?? undefined)?.an === true;
  const [sammlungE2e, setSammlungE2e] = useState(false);
  const [wahl, setWahl] = useState<UploadWahl>({
    verschluesseln: false,
    kontextAus: false,
    sucheAus: false,
  });

  useEffect(() => {
    const id = ziel.collectionId;
    if (!id) return undefined;
    let aktiv = true;
    void sucheAus
      .sammlung(id)
      .then((stand) => {
        if (aktiv) setWahl((w) => ({ ...w, sucheAus: stand.aus, kontextAus: stand.kontext }));
      })
      .catch(() => undefined);
    void import('../../lib/e2e/sammlungen.js')
      .then((m) => m.standLaden(id))
      .then((stand) => {
        if (aktiv) setSammlungE2e(stand.an);
      })
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [ziel.collectionId]);

  // Tresor (0116): immer verschlüsselt, nie durchsuchbar – nichts zu wählen.
  if (ziel.collectionId && istTresor(ziel.collectionId)) {
    return {
      // Die Suche lässt den Tresor ohnehin aus (Server) – kein eigener Schalter nötig.
      wahl: { verschluesseln: true, kontextAus: false, sucheAus: false },
      gesperrt: true,
      steuerung: (
        <p className="fil-meta">
          {tr('🔐 Im Tresor: immer verschlüsselt, in keiner Suche, nicht teilbar.')}
        </p>
      ),
    };
  }
  const erzwungen = chatE2e || sammlungE2e;
  // Im Chat folgt die Verschlüsselung dem Chat (einzelne Dateien danach im Menü).
  const gesperrt = erzwungen || !ziel.collectionId;
  const effektiv: UploadWahl = { ...wahl, verschluesseln: erzwungen || wahl.verschluesseln };

  const haken = (
    schluessel: keyof UploadWahl,
    text: string,
    tipp: string,
    aus = false,
  ): ReactNode => (
    <label className="fil-meta" data-tipp={tipp}>
      <input
        type="checkbox"
        checked={effektiv[schluessel]}
        disabled={aus}
        data-testid={`upload-${schluessel}`}
        onChange={(e) => setWahl((w) => ({ ...w, [schluessel]: e.target.checked }))}
      />{' '}
      {text}
    </label>
  );

  const steuerung = (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 4 }}>
      {haken(
        'verschluesseln',
        tr('Verschlüsseln'),
        erzwungen
          ? tr('Hier wird immer Ende-zu-Ende verschlüsselt.')
          : ziel.collectionId
            ? tr('Auf dem Gerät verschlüsseln – der Server bekommt nur Geheimtext.')
            : tr(
                'Im Chat folgt das der Chat-Verschlüsselung; eine einzelne Datei lässt sich danach im Menü verschlüsseln.',
              ),
        gesperrt,
      )}
      {haken(
        'kontextAus',
        tr('Von der Kontextsuche ausnehmen'),
        tr(
          'Der Inhalt wird nicht erschlossen (Bild, Text, Ton) und nie über seine Bedeutung gefunden.',
        ),
      )}
      {haken(
        'sucheAus',
        tr('Von der normalen Suche ausnehmen'),
        tr('Name, Titel und Datum führen in keiner Suche zu dieser Datei – auch nicht für dich.'),
      )}
    </fieldset>
  );

  return { wahl: effektiv, gesperrt, steuerung };
}
