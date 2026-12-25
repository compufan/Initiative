import { useEffect, useMemo, useState } from 'react';
import type { EinladungErgebnisDto } from '@initiative/shared';
import { PersonenWahl } from '../../components/PersonenWahl.js';
import { Sheet } from '../../components/Sheet.js';
import { useMitglieder } from '../../components/useMitglieder.js';
import { ApiError } from '../../lib/api.js';
import { tr } from '../../lib/sprache.js';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';

/** So viele auf einmal (Server: `EINLADEN_MAX`). */
const HOECHSTENS = 20;

/**
 * „Person hinzufügen“ – im Anruf zu zweit wie im Gruppenanruf. Liegt über der
 * Anruf-Oberfläche (`data-ueber-anruf` hebt die Ebene der Blätter an).
 */
export function DazuholenBlatt({
  offen,
  onClose,
  schonDabei,
  holen,
  hinweis,
}: {
  offen: boolean;
  onClose: () => void;
  /** Wer nicht zur Wahl steht, weil er schon im Gespräch ist. */
  schonDabei: string[];
  holen: (personen: string[]) => Promise<EinladungErgebnisDto>;
  hinweis?: string;
}) {
  const myId = useMyId();
  const mitglieder = useMitglieder(offen);
  const [gewaehlt, setGewaehlt] = useState<string[]>([]);
  const [laeuft, setLaeuft] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const draussen = useMemo(() => [...schonDabei, ...(myId ? [myId] : [])], [schonDabei, myId]);

  useEffect(() => {
    if (!offen) return undefined;
    setGewaehlt([]);
    setFehler(null);
    document.documentElement.dataset.ueberAnruf = '';
    return () => {
      delete document.documentElement.dataset.ueberAnruf;
    };
  }, [offen]);

  async function losHolen() {
    if (gewaehlt.length === 0 || laeuft) return;
    if (gewaehlt.length > HOECHSTENS) {
      setFehler(tr('Höchstens {anzahl} Personen auf einmal.', { anzahl: HOECHSTENS }));
      return;
    }
    setLaeuft(true);
    setFehler(null);
    try {
      const { besetzt } = await holen(gewaehlt);
      if (besetzt.length > 0) {
        toast(tr('Besetzt: {namen}', { namen: besetzt.join(', ') }), 'info');
      }
      onClose();
    } catch (grund) {
      setFehler(
        grund instanceof ApiError || (grund instanceof Error && grund.message)
          ? (grund as Error).message
          : tr('Das hat nicht geklappt.'),
      );
    } finally {
      setLaeuft(false);
    }
  }

  return (
    <Sheet open={offen} onClose={onClose} title={tr('Person hinzufügen')}>
      <div className="stack" data-testid="dazuholen">
        <p className="ganruf-dazu-hinweis">
          {tr('Es klingelt bei ihnen. Sie kommen nur in diesen Anruf, nicht in den Chat.')}
          {hinweis ? ` ${hinweis}` : ''}
        </p>
        {fehler && (
          <p className="ganruf-dazu-fehler" role="alert">
            {fehler}
          </p>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={gewaehlt.length === 0 || laeuft}
          onClick={() => void losHolen()}
        >
          {laeuft
            ? tr('Wird angerufen …')
            : gewaehlt.length > 1
              ? tr('{anzahl} Personen anrufen', { anzahl: gewaehlt.length })
              : tr('Anrufen')}
        </button>
        <PersonenWahl
          vorschlaege={mitglieder}
          gewaehlt={gewaehlt}
          onChange={setGewaehlt}
          ausschluss={draussen}
          label={tr('Person hinzufügen')}
          suchePlatzhalter={tr('Jemanden suchen …')}
          filtern
        />
      </div>
    </Sheet>
  );
}
