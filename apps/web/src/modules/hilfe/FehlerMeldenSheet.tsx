import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { prepareImage, uploadBlob } from '../../lib/upload.js';
import { toast } from '../../state/ui.js';
import { errorMessage } from '../profile/helpers.js';
import { DIAGNOSE_TEXT, diagnoseSammeln, wertText, type Diagnose } from './diagnose.js';
import { fehlerApi, type FehlermeldungDto } from './fehlerApi.js';
import { hilfeOeffnen } from './hilfeStore.js';
import './hilfe.css';
import { gebiet, tr } from '../../lib/sprache.js';

const BESCHREIBUNG_MAX = 4000;

/**
 * „Fehler melden“: Beschreibung, auf Wunsch ein Bildschirmfoto, und die
 * Gerätedaten – die man vor dem Absenden vollständig sieht.
 *
 * Das Bildschirmfoto wählt man selbst aus der Galerie (vorher mit den Tasten
 * des Telefons aufgenommen). Ein automatisches Abfotografieren der Seite
 * bräuchte eine grosse Bibliothek und fotografierte genau das mit, was man
 * vielleicht nicht schicken will: den offenen Chat.
 */
export function FehlerMeldenSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [beschreibung, setBeschreibung] = useState('');
  const [foto, setFoto] = useState<File | null>(null);
  const [fotoUrl, setFotoUrl] = useState<string | null>(null);
  const [diagnose, setDiagnose] = useState<Diagnose | null>(null);
  const [busy, setBusy] = useState(false);
  const dateiRef = useRef<HTMLInputElement>(null);
  const textId = useId();
  const hinweisId = useId();

  // Beim Öffnen einmal einsammeln: Was man sieht, ist was gesendet wird.
  useEffect(() => {
    if (!open) return undefined;
    let weg = false;
    setDiagnose(null);
    void diagnoseSammeln().then((daten) => {
      if (!weg) setDiagnose(daten);
    });
    return () => {
      weg = true;
    };
  }, [open]);

  useEffect(() => {
    if (!foto) {
      setFotoUrl(null);
      return undefined;
    }
    const url = URL.createObjectURL(foto);
    setFotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [foto]);

  function zuruecksetzen() {
    setBeschreibung('');
    setFoto(null);
    if (dateiRef.current) dateiRef.current.value = '';
  }

  async function senden(event: FormEvent) {
    event.preventDefault();
    if (!diagnose || beschreibung.trim().length < 3) return;
    setBusy(true);
    try {
      let bildschirmfotoId: string | undefined;
      if (foto) {
        const bild = await prepareImage(foto, 2048);
        const anhang = await uploadBlob({
          kind: 'image',
          mime: bild.mime,
          fileName: 'bildschirmfoto',
          blob: bild.blob,
          width: bild.width,
          height: bild.height,
          previewDataUrl: bild.previewDataUrl,
        });
        bildschirmfotoId = anhang.id;
      }
      await fehlerApi.melden({ beschreibung: beschreibung.trim(), diagnose, bildschirmfotoId });
      toast(tr('Danke! Deine Meldung ist bei den Admins.'), 'success');
      zuruecksetzen();
      onClose();
    } catch (error) {
      toast(errorMessage(error, tr('Die Meldung konnte nicht gesendet werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  const fehlerAnzahl = diagnose?.fehler.length ?? 0;

  return (
    <Sheet open={open} onClose={onClose} title={tr('Fehler melden')}>
      <form className="stack" onSubmit={senden} aria-describedby={hinweisId}>
        <p className="prf-hint" id={hinweisId}>
          {tr(
            'Was hat nicht geklappt? Je genauer, desto schneller finden wir es: Was wolltest du tun, was ist stattdessen passiert?',
          )}
        </p>
        <div className="field">
          <label htmlFor={textId}>{tr('Beschreibung')}</label>
          <textarea
            id={textId}
            className="input"
            rows={5}
            required
            minLength={3}
            maxLength={BESCHREIBUNG_MAX}
            value={beschreibung}
            onChange={(event) => setBeschreibung(event.target.value)}
            placeholder={tr(
              'Zum Beispiel: Ich tippe auf „Senden“, aber die Nachricht bleibt grau.',
            )}
          />
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <span className="prf-field-label">{tr('Bildschirmfoto (freiwillig)')}</span>
          {fotoUrl ? (
            <div className="hlf-foto">
              <img src={fotoUrl} alt={tr('Ausgewähltes Bildschirmfoto')} />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setFoto(null);
                  if (dateiRef.current) dateiRef.current.value = '';
                }}
              >
                {tr('Entfernen')}
              </button>
            </div>
          ) : (
            <label className="btn btn-block hlf-datei">
              {tr('🖼️ Bildschirmfoto aus der Galerie wählen')}
              <input
                ref={dateiRef}
                type="file"
                accept="image/*"
                className="visually-hidden"
                data-testid="fehler-foto"
                onChange={(event) => setFoto(event.target.files?.[0] ?? null)}
              />
            </label>
          )}
          <p className="prf-hint">
            {tr(
              'Mach vorher mit den Tasten deines Geräts ein Bildschirmfoto. Prüfe, ob darauf etwas Privates zu sehen ist – es sehen nur die Admins.',
            )}
          </p>
        </div>
        <details className="hlf-details" data-testid="fehler-diagnose">
          <summary>
            {tr('Das wird mitgesendet')}{' '}
            <span className="prf-hint">
              {fehlerAnzahl > 0
                ? tr('(Gerätedaten, {fehlerAnzahl} Browserfehler)', { fehlerAnzahl })
                : tr('(Gerätedaten)')}
            </span>
          </summary>
          {diagnose ? (
            <div className="stack" style={{ gap: 8 }}>
              <dl className="hlf-liste">
                {(Object.keys(DIAGNOSE_TEXT) as (keyof typeof DIAGNOSE_TEXT)[]).map((key) => (
                  <div key={key}>
                    <dt>{DIAGNOSE_TEXT[key]}</dt>
                    <dd>{wertText(diagnose[key])}</dd>
                  </div>
                ))}
              </dl>
              <span className="prf-field-label">
                {tr('Letzte Browserfehler ({wert})', {
                  wert: fehlerAnzahl === 0 ? tr('keine') : fehlerAnzahl,
                })}
              </span>
              {fehlerAnzahl > 0 && (
                <ol className="hlf-fehler">
                  {diagnose.fehler.map((eintrag, index) => (
                    <li key={`${eintrag.zeit}-${index}`}>
                      <code>
                        {eintrag.zeit.slice(11, 19)}
                        {eintrag.name}: {eintrag.text}
                        {eintrag.ort ? ` (${eintrag.ort})` : ''}· {eintrag.route}
                      </code>
                    </li>
                  ))}
                </ol>
              )}
              <p className="prf-hint">
                {tr(
                  'Keine Nachrichten, keine Passwörter, keine Anmeldedaten. Adressen und lange Kennungen werden vorher gekürzt.',
                )}
              </p>
            </div>
          ) : (
            <Spinner label={tr('Gerätedaten werden gesammelt …')} />
          )}
        </details>
        <button
          type="submit"
          className="btn btn-primary btn-block"
          disabled={busy || !diagnose || beschreibung.trim().length < 3}
        >
          {busy ? tr('Wird gesendet …') : tr('Meldung senden')}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-block"
          onClick={() => hilfeOeffnen('meineFehler')}
        >
          {tr('Meine bisherigen Meldungen')}
        </button>
      </form>
    </Sheet>
  );
}

const STATUS_TEXT: Record<FehlermeldungDto['status'], string> = {
  offen: tr('Offen'),
  erledigt: tr('Erledigt'),
};

export function datumZeit(iso: string): string {
  return new Date(iso).toLocaleString(gebiet(), {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Die eigenen Meldungen – mit Stand und der Antwort der Admins. */
export function MeineFehlerSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [liste, setListe] = useState<FehlermeldungDto[] | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    let weg = false;
    setListe(null);
    fehlerApi
      .meine()
      .then(({ items }) => {
        if (!weg) setListe(items);
      })
      .catch((error) => {
        if (!weg) {
          setListe([]);
          toast(errorMessage(error, tr('Deine Meldungen konnten nicht geladen werden')), 'error');
        }
      });
    return () => {
      weg = true;
    };
  }, [open]);

  return (
    <Sheet open={open} onClose={onClose} title={tr('Meine Fehlermeldungen')}>
      <div className="stack">
        {liste === null ? (
          <Spinner label={tr('Wird geladen …')} />
        ) : liste.length === 0 ? (
          <p className="prf-hint">{tr('Du hast noch nichts gemeldet.')}</p>
        ) : (
          <ul className="hlf-meldungen">
            {liste.map((meldung) => (
              <li key={meldung.id} className="prf-note">
                <div className="row row-between">
                  <span className="prf-hint">{datumZeit(meldung.createdAt)}</span>
                  <span className={meldung.status === 'erledigt' ? 'badge hlf-ok' : 'badge'}>
                    {STATUS_TEXT[meldung.status]}
                  </span>
                </div>
                <p className="hlf-text">{meldung.beschreibung}</p>
                {meldung.antwort && (
                  <p className="hlf-antwort">
                    <strong>{tr('Antwort:')}</strong>
                    {meldung.antwort}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="btn btn-block" onClick={() => hilfeOeffnen('fehler')}>
          {tr('Neuen Fehler melden')}
        </button>
      </div>
    </Sheet>
  );
}
