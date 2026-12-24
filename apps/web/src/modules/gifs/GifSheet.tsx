import { useEffect, useMemo, useRef, useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { Spinner } from '../../components/Feedback.js';
import { useChat } from '../../state/chat.js';
import { toast } from '../../state/ui.js';
import type { ComposerActionProps } from '../types.js';
import {
  anhaengen,
  gifEinstellungenLaden,
  giphySeite,
  spaltenVerteilen,
  useGifs,
  type GifTreffer,
} from './giphy.js';
import { bewegungReduziert } from './bewegung.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/** So lange nach dem letzten Tastendruck, bevor gesucht wird – schont das Kontingent. */
const TIPP_PAUSE_MS = 400;

/** Pflichthinweis nach den GIPHY-Bedingungen – gut sichtbar, wo gesucht wird. */
export function PoweredByGiphy() {
  return (
    <p className="gif-powered" lang="en">
      {trx('Powered by <b>GIPHY</b>', { b: (x) => <strong>{x}</strong> })}
    </p>
  );
}

/**
 * Die GIF-Auswahl: Trends, Suche, Mauerwerk in zwei Spalten, Nachladen am Ende.
 */
export function GifSheet({ conversationId, onClose }: ComposerActionProps) {
  const einstellungen = useGifs((s) => s.einstellungen);
  const [eingabe, setEingabe] = useState('');
  const [begriff, setBegriff] = useState('');
  const [treffer, setTreffer] = useState<GifTreffer[]>([]);
  const [weiter, setWeiter] = useState<number | null>(0);
  const [laedt, setLaedt] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const [sendet, setSendet] = useState<string | null>(null);
  const ende = useRef<HTMLDivElement>(null);
  const lauf = useRef<AbortController | null>(null);
  const reduziert = useMemo(bewegungReduziert, []);

  useEffect(() => {
    void gifEinstellungenLaden();
  }, []);

  // Tippen beruhigen: erst nach einer Pause suchen.
  useEffect(() => {
    const wecker = window.setTimeout(() => setBegriff(eingabe.trim()), TIPP_PAUSE_MS);
    return () => window.clearTimeout(wecker);
  }, [eingabe]);

  async function laden(neu: boolean) {
    if (!einstellungen?.an) return;
    const offset = neu ? 0 : weiter;
    if (offset === null) return;
    lauf.current?.abort();
    const steuerung = new AbortController();
    lauf.current = steuerung;
    setLaedt(true);
    setFehler(null);
    try {
      const seite = await giphySeite(einstellungen, begriff, offset, steuerung.signal);
      if (steuerung.signal.aborted) return;
      setTreffer((bisher) => (neu ? seite.treffer : anhaengen(bisher, seite.treffer)));
      setWeiter(seite.weiter);
    } catch (error) {
      if (steuerung.signal.aborted) return;
      setFehler(
        error instanceof Error && error.message === 'zu-viele'
          ? tr('GIPHY hat gerade zu viele Anfragen von dieser App. Versuch es gleich noch einmal.')
          : tr('GIPHY ist gerade nicht erreichbar.'),
      );
    } finally {
      if (lauf.current === steuerung) setLaedt(false);
    }
  }

  // Neuer Begriff (oder Einstellungen da): von vorn.
  useEffect(() => {
    void laden(true);
    return () => lauf.current?.abort();
  }, [begriff, einstellungen]);

  // Endlos nachladen, sobald das Ende des Rasters in Sicht kommt.
  useEffect(() => {
    const ziel = ende.current;
    if (!ziel || typeof IntersectionObserver === 'undefined') return;
    const beobachter = new IntersectionObserver((eintraege) => {
      if (eintraege.some((e) => e.isIntersecting) && !laedt && weiter !== null && weiter > 0) {
        void laden(false);
      }
    });
    beobachter.observe(ziel);
    return () => beobachter.disconnect();
  }, [laedt, weiter, treffer.length]);

  async function senden(t: GifTreffer) {
    if (sendet) return;
    setSendet(t.gif.id);
    try {
      await useChat
        .getState()
        .sendMessage(conversationId, { type: 'gif', metadata: { gif: t.gif } });
      onClose();
    } catch {
      toast(tr('GIF konnte nicht gesendet werden'), 'error');
    } finally {
      setSendet(null);
    }
  }

  const spalten = spaltenVerteilen(treffer, 2);

  return (
    <Sheet open onClose={onClose} title={tr('GIF senden')}>
      <div className="gif-auswahl">
        <div className="gif-kopf">
          <label className="visually-hidden" htmlFor="gif-suche">
            {tr('GIFs suchen')}
          </label>
          <input
            id="gif-suche"
            className="input"
            type="search"
            enterKeyHint="search"
            placeholder={tr('GIPHY durchsuchen')}
            maxLength={50}
            autoComplete="off"
            value={eingabe}
            onChange={(event) => setEingabe(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') setBegriff(eingabe.trim());
            }}
          />
          <PoweredByGiphy />
        </div>
        {einstellungen && !einstellungen.an && (
          <p className="muted">{tr('Die GIF-Suche ist auf diesem Server nicht eingerichtet.')}</p>
        )}
        {fehler && (
          <p className="muted" role="alert">
            {fehler}
          </p>
        )}
        <p className="visually-hidden" aria-live="polite">
          {laedt ? tr('Lädt …') : tr('{anzahl} GIFs', { anzahl: treffer.length })}
        </p>
        <div
          className="gif-raster"
          role="group"
          aria-label={begriff ? tr('GIFs zu „{begriff}“', { begriff }) : tr('Beliebte GIFs')}
        >
          {spalten.map((spalte, i) => (
            <div key={i} className="gif-spalte">
              {spalte.map((t) => (
                <button
                  key={t.gif.id}
                  type="button"
                  className="gif-kachel"
                  style={{ aspectRatio: `${t.gif.breite} / ${t.gif.hoehe}` }}
                  aria-label={tr('GIF senden: {titel}', { titel: t.gif.titel ?? tr('ohne Titel') })}
                  disabled={sendet !== null}
                  onClick={() => void senden(t)}
                >
                  <img
                    src={reduziert && t.gif.standbild ? t.gif.standbild : t.vorschau}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    width={t.gif.breite}
                    height={t.gif.hoehe}
                  />
                  {sendet === t.gif.id && (
                    <span className="gif-kachel-laeuft spinner" aria-hidden="true" />
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>
        <div ref={ende} className="gif-ende">
          {laedt && <Spinner />}
          {!laedt && weiter !== null && weiter > 0 && (
            <button type="button" className="btn btn-sm" onClick={() => void laden(false)}>
              {tr('Mehr laden')}
            </button>
          )}
          {!laedt && !fehler && treffer.length === 0 && einstellungen?.an && (
            <p className="muted">{tr('Keine GIFs gefunden.')}</p>
          )}
        </div>
      </div>
    </Sheet>
  );
}
