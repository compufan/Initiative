import { useEffect, useState } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import { useMyId } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { sucheAus, type AusStand } from './dateiSuche.js';
import { tr } from '../../lib/sprache.js';

type Schalter = 'normal' | 'kontext';

const TEXT: Record<Schalter, { aus: string; an: string; sammlung: string }> = {
  normal: {
    aus: tr('🙈 Von der normalen Suche ausnehmen'),
    an: tr('🔎 Wieder durchsuchbar machen'),
    sammlung: tr('über eine Sammlung von der normalen Suche ausgenommen'),
  },
  kontext: {
    aus: tr('🧠 Von der Kontextsuche ausnehmen'),
    an: tr('🧠 Wieder für die Kontextsuche freigeben'),
    sammlung: tr('über eine Sammlung von der Kontextsuche ausgenommen'),
  },
};

/**
 * Im Datei-Menü (eine oder mehrere): die eigenen Dateien darunter von der
 * normalen Suche bzw. der Kontextsuche ausnehmen – für alle, auch für einen
 * selbst. Ansehen und Blättern ändert das nicht. Fremde Dateien bleiben, wie
 * sie sind.
 */
export function DateienSucheAus({ anhaenge }: { anhaenge: AttachmentDto[] }) {
  const myId = useMyId();
  const eigene = anhaenge.filter((a) => a.besitzerId && a.besitzerId === myId).map((a) => a.id);
  const schluessel = eigene.join(',');
  const [stand, setStand] = useState<AusStand | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!schluessel) return undefined;
    let aktiv = true;
    void sucheAus
      .stand(schluessel.split(','))
      .then((s) => aktiv && setStand(s))
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [schluessel]);

  if (eigene.length === 0 || !stand) return null;
  const fremd = anhaenge.length - eigene.length;

  async function umschalten(welcher: Schalter, aus: boolean) {
    setBusy(true);
    try {
      await sucheAus.setzen(eigene, { [welcher]: aus });
      setStand(await sucheAus.stand(eigene));
      toast(aus ? tr('Von der Suche ausgenommen.') : tr('Wieder durchsuchbar.'), 'success');
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('Das hat nicht geklappt.'));
    } finally {
      setBusy(false);
    }
  }

  const knopf = (welcher: Schalter) => {
    const liste = welcher === 'normal' ? stand.ausgenommen : stand.kontextAus;
    const ueber = welcher === 'normal' ? stand.ueberSammlung : stand.kontextUeberSammlung;
    const alleAus = eigene.every((id) => liste.includes(id));
    return (
      <div className="stack" key={welcher}>
        <button
          type="button"
          className="btn btn-block"
          disabled={busy}
          data-testid={`datei-suche-${welcher}-${alleAus ? 'an' : 'aus'}`}
          onClick={() => void umschalten(welcher, !alleAus)}
        >
          {alleAus ? TEXT[welcher].an : TEXT[welcher].aus}
        </button>
        {ueber.length > 0 && (
          <p className="fil-hint">
            {ueber.length === 1 && eigene.length === 1
              ? tr('Diese Datei ist {sammlung}.', { sammlung: TEXT[welcher].sammlung })
              : tr('{anzahl} davon sind {sammlung}.', {
                  anzahl: ueber.length,
                  sammlung: TEXT[welcher].sammlung,
                })}
          </p>
        )}
      </div>
    );
  };

  return (
    <section className="stack" aria-label={tr('Suche')}>
      {knopf('normal')}
      {knopf('kontext')}
      {fremd > 0 && (
        <p className="fil-hint">
          {tr('Gilt nur für deine eigenen Dateien ({anzahl} von {anzahl2}).', {
            anzahl: eigene.length,
            anzahl2: anhaenge.length,
          })}
        </p>
      )}
    </section>
  );
}

/**
 * In den Einstellungen einer Sammlung (nur wem sie gehört): „Meine Dateien in
 * dieser Sammlung …“ – gilt NUR für die eigenen Dateien darin.
 */
export function SammlungSucheAus({ collectionId }: { collectionId: string }) {
  const [stand, setStand] = useState<{ aus: boolean; kontext: boolean; darf: boolean } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let aktiv = true;
    void sucheAus
      .sammlung(collectionId)
      .then((s) => aktiv && setStand(s))
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [collectionId]);

  if (!stand?.darf) return null;

  async function setzen(feld: 'aus' | 'kontext', wert: boolean) {
    setBusy(true);
    try {
      setStand(await sucheAus.sammlungSetzen(collectionId, { [feld]: wert }));
    } catch (e) {
      toast(e instanceof Error ? e.message : tr('Das hat nicht geklappt.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <label className="fil-meta">
        <input
          type="checkbox"
          checked={stand.aus}
          disabled={busy}
          data-testid="sammlung-suche-aus"
          onChange={(e) => void setzen('aus', e.target.checked)}
        />{' '}
        {tr('Meine Dateien in dieser Sammlung von der normalen Suche ausnehmen')}
      </label>
      <label className="fil-meta">
        <input
          type="checkbox"
          checked={stand.kontext}
          disabled={busy}
          data-testid="sammlung-kontext-aus"
          onChange={(e) => void setzen('kontext', e.target.checked)}
        />{' '}
        {tr('Meine Dateien in dieser Sammlung von der Kontextsuche ausnehmen')}
      </label>
      <p className="fil-hint">
        {tr('Gilt nur für Dateien, die dir gehören – nicht für die anderer in dieser Sammlung.')}
      </p>
    </fieldset>
  );
}
