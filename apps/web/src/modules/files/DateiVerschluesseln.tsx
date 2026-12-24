import { useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import { toast } from '../../state/ui.js';
import { tr } from '../../lib/sprache.js';

type MitE2e = AttachmentDto & { e2eVerschluesselt?: boolean; e2eSchluesselFehlt?: boolean };

/**
 * Eine einzelne Datei Ende-zu-Ende verschlüsseln (Stufe 3).
 *
 * Das Gerät lädt die Datei, verschlüsselt sie einmal und lässt den Server das
 * Objekt für alle Stellen tauschen, an denen sie liegt (Chats, Sammlungen) –
 * danach liegt sie nur noch verschlüsselt auf dem Server. Wer sie sehen darf,
 * bekommt den Schlüssel; wer neu dazukommt, sobald ein Gerät mit dem
 * Schlüssel online ist. Nur die Person, der die Datei gehört (oder bei
 * erlaubtem Ablegen jemand aus einer verschlüsselten Sammlung).
 */
export function DateiVerschluesseln({
  anhang,
  onFertig,
}: {
  anhang: AttachmentDto;
  onFertig?: () => void;
}) {
  const a = anhang as MitE2e;
  const [busy, setBusy] = useState(false);
  const [fertig, setFertig] = useState(false);
  if (a.e2eVerschluesselt || fertig) {
    return (
      <p className="fil-hint" data-testid="datei-e2e-an">
        {tr('🔒 Ende-zu-Ende-verschlüsselt – der Server hat nur Geheimtext.')}
      </p>
    );
  }
  if (a.e2eSchluesselFehlt) {
    return <p className="fil-hint">{tr('🔐 Schlüssel wird noch übertragen')}</p>;
  }
  return (
    <button
      type="button"
      className="btn btn-block"
      disabled={busy}
      data-testid="datei-e2e-einschalten"
      onClick={() => {
        setBusy(true);
        void import('../../lib/e2e/dateiTausch.js')
          .then((m) => m.dateiSichern(anhang.id))
          .then(() => {
            setFertig(true);
            toast(tr('Datei ist jetzt Ende-zu-Ende-verschlüsselt'));
            onFertig?.();
          })
          .catch((fehler: unknown) =>
            toast(fehler instanceof Error ? fehler.message : tr('Verschlüsseln fehlgeschlagen')),
          )
          .finally(() => setBusy(false));
      }}
    >
      {tr('🔒 Ende-zu-Ende verschlüsseln')}
    </button>
  );
}
