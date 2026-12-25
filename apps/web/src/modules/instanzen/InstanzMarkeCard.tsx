import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import type { AttachmentDto } from '@initiative/shared';
import { ApiError } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { AusSammlungSheet } from '../files/AusSammlungSheet.js';
import { mediaBytes } from '../media/helpers.js';
import { BildEditor } from '../werkstaetten.js';
import { instanzApi, instanzLaden, useInstanz, type BildArt } from './stand.js';
import './instanzen.css';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/** Die Akzentfarbe der App ohne eigene (`tokens.css`, dunkles Thema). */
const STANDARD_AKZENT = '#5361f0';

/** Die eingebauten Bilder der ersten Instanz – genau die, die sie schon immer zeigt. */
const EINGEBAUT = {
  hintergrund: '/marke/hintergrund.png',
  symbol: (): string =>
    typeof __SYMBOL_ICON__ === 'string'
      ? __SYMBOL_ICON__
      : (document
          .querySelector<HTMLLinkElement>('link[rel="icon"][sizes="192x192"]')
          ?.getAttribute('href') ?? '/icons/icon-192.png'),
  /** Im Entwicklungsbetrieb gibt es den Namen mit Kennung nicht: dann das Symbol als Silhouette. */
  abzeichen: (): string | null => (typeof __SYMBOL_BADGE__ === 'string' ? __SYMBOL_BADGE__ : null),
};

const TITEL: Record<BildArt, string> = {
  logo: tr('App-Symbol'),
  hintergrund: tr('Hintergrundbild'),
  abzeichen: tr('Symbol für Mitteilungen'),
};

/** Ein neues Bild, noch nicht gespeichert. */
interface Neu {
  blob: Blob;
  url: string;
}

interface Entwurf {
  akzent: string | null;
  bilder: Partial<Record<BildArt, Neu>>;
  /** Eigenes Bild zurück zum Standard. */
  entfernen: Partial<Record<BildArt, true>>;
  fuellen: boolean;
  fokus: string | null;
}

function aufraeumen(entwurf: Entwurf): void {
  for (const neu of Object.values(entwurf.bilder)) if (neu) URL.revokeObjectURL(neu.url);
}

/**
 * Verwaltung → Marke dieser Instanz: Akzentfarbe, App-Symbol, Symbol für
 * Mitteilungen und Hintergrund – erst als Vorschau (Beispielchat,
 * Startbildschirm, Statusleiste), dann mit „Speichern“ für alle.
 *
 * Die erste Instanz zeigt ihre eingebauten Bilder als „Standard“: Logo,
 * Symbole und Hintergrund, die die App schon immer hatte. Ein hochgeladenes
 * Bild ersetzt sie, „Zurück zum Standard“ holt sie wieder.
 */
export function InstanzMarkeCard() {
  const stand = useInstanz((zustand) => zustand.stand);
  const anfang = useMemo<Entwurf>(
    () => ({
      akzent: stand?.akzent ?? null,
      bilder: {},
      entfernen: {},
      fuellen: stand?.hintergrundFuellen ?? false,
      fokus: stand?.hintergrundFokus ?? null,
    }),
    [stand],
  );
  const [entwurf, setEntwurf] = useState<Entwurf>(anfang);
  const [editor, setEditor] = useState<{ art: BildArt; quelle: Blob; name: string } | null>(null);
  const [sammlungFuer, setSammlungFuer] = useState<BildArt | null>(null);
  const [geraet, setGeraet] = useState<'telefon' | 'rechner'>('telefon');
  const [zone, setZone] = useState(true);
  const [busy, setBusy] = useState(false);
  const dateien = useRef<Partial<Record<BildArt, HTMLInputElement | null>>>({});

  // Nach dem Speichern (neuer Stand): der Entwurf beginnt beim neuen Stand.
  useEffect(() => {
    setEntwurf((alt) => {
      aufraeumen(alt);
      return anfang;
    });
  }, [anfang]);

  if (!stand?.an) return null;
  const erste = stand.erste === true;

  const geaendert =
    entwurf.akzent !== (stand.akzent ?? null) ||
    Object.keys(entwurf.bilder).length > 0 ||
    Object.keys(entwurf.entfernen).length > 0 ||
    entwurf.fuellen !== (stand.hintergrundFuellen ?? false) ||
    entwurf.fokus !== (stand.hintergrundFokus ?? null);

  /** Was gälte, wenn jetzt gespeichert würde. */
  const gespeichert: Record<BildArt, string | null> = {
    logo: stand.logo ? `${stand.logo}&kante=192` : null,
    hintergrund: stand.hintergrund ?? null,
    abzeichen: stand.abzeichen ?? null,
  };
  const eigenes = (art: BildArt): string | null =>
    entwurf.bilder[art]?.url ?? (entwurf.entfernen[art] ? null : gespeichert[art]);
  /** Ohne eigenes Bild: das eingebaute (erste) bzw. das erzeugte Buchstaben-Symbol. */
  const symbolStandard = erste ? EINGEBAUT.symbol() : (stand.symbol ?? null);
  const symbol = eigenes('logo') ?? (entwurf.entfernen.logo && !erste ? null : symbolStandard);
  const abzeichenEigen = eigenes('abzeichen');
  const abzeichen =
    abzeichenEigen ??
    (erste && !entwurf.bilder.logo && !gespeichert.logo
      ? EINGEBAUT.abzeichen()
      : (stand.symbolAbzeichen ?? null));
  const hintergrund = eigenes('hintergrund') ?? (erste ? EINGEBAUT.hintergrund : null);
  const akzent = entwurf.akzent ?? STANDARD_AKZENT;

  function bildGewaehlt(art: BildArt, datei: File | undefined) {
    if (!datei) return;
    // Erst anpassen: Symbole quadratisch, der Hintergrund frei.
    setEditor({ art, quelle: datei, name: datei.name });
  }

  async function ausSammlung(art: BildArt, anhang: AttachmentDto) {
    setSammlungFuer(null);
    setBusy(true);
    try {
      const quelle = await mediaBytes(anhang);
      setEditor({ art, quelle, name: anhang.fileName ?? TITEL[art] });
    } catch (error) {
      toast(
        error instanceof Error ? error.message : tr('Das Foto konnte nicht geladen werden'),
        'error',
      );
    } finally {
      setBusy(false);
    }
  }

  function bildUebernehmen(art: BildArt, blob: Blob) {
    setEntwurf((alt) => {
      const vorher = alt.bilder[art];
      if (vorher) URL.revokeObjectURL(vorher.url);
      const entfernen = { ...alt.entfernen };
      delete entfernen[art];
      return {
        ...alt,
        bilder: { ...alt.bilder, [art]: { blob, url: URL.createObjectURL(blob) } },
        entfernen,
      };
    });
  }

  function zumStandard(art: BildArt) {
    setEntwurf((alt) => {
      const bilder = { ...alt.bilder };
      if (bilder[art]) URL.revokeObjectURL(bilder[art]!.url);
      delete bilder[art];
      const entfernen = gespeichert[art]
        ? { ...alt.entfernen, [art]: true as const }
        : alt.entfernen;
      return { ...alt, bilder, entfernen };
    });
  }

  function abbrechen() {
    aufraeumen(entwurf);
    setEntwurf(anfang);
  }

  async function speichern() {
    setBusy(true);
    try {
      for (const art of ['logo', 'abzeichen', 'hintergrund'] as const) {
        const neu = entwurf.bilder[art];
        if (neu) await instanzApi.bildSetzen(art, neu.blob);
        else if (entwurf.entfernen[art]) await instanzApi.bildLoeschen(art);
      }
      const marke: Parameters<typeof instanzApi.markeSetzen>[0] = {};
      if (entwurf.akzent !== (stand?.akzent ?? null)) marke.akzent = entwurf.akzent;
      if (entwurf.fuellen !== (stand?.hintergrundFuellen ?? false)) {
        marke.hintergrundFuellen = entwurf.fuellen;
      }
      if (entwurf.fokus !== (stand?.hintergrundFokus ?? null))
        marke.hintergrundFokus = entwurf.fokus;
      if (Object.keys(marke).length > 0) await instanzApi.markeSetzen(marke);
      // Neuer Stand für die ganze App – die Karte zeigt ihn sofort.
      await instanzLaden();
      toast(tr('Marke gespeichert'), 'success');
    } catch (error) {
      toast(error instanceof ApiError ? error.message : tr('Das hat nicht geklappt'), 'error');
    } finally {
      setBusy(false);
    }
  }

  function fokusSetzen(event: MouseEvent<HTMLButtonElement>) {
    const flaeche = event.currentTarget.getBoundingClientRect();
    const x = Math.round(((event.clientX - flaeche.left) / flaeche.width) * 100);
    const y = Math.round(((event.clientY - flaeche.top) / flaeche.height) * 100);
    const klemmen = (n: number) => Math.min(100, Math.max(0, n));
    setEntwurf((alt) => ({ ...alt, fokus: `${klemmen(x)}% ${klemmen(y)}%`, fuellen: true }));
  }

  const geraetStil: CSSProperties = {
    ['--accent' as string]: akzent,
    backgroundImage: hintergrund ? `url(${JSON.stringify(hintergrund)})` : undefined,
    backgroundSize: hintergrund && (entwurf.fuellen || !erste) ? 'cover' : '58%',
    backgroundPosition: entwurf.fuellen ? (entwurf.fokus ?? 'center') : 'center',
    ['--marke-schleier' as string]: entwurf.fuellen ? '35%' : '60%',
  };

  const bildZeile = (art: BildArt, hinweis: string, standard: string) => {
    const eigen = eigenes(art);
    const neu = Boolean(entwurf.bilder[art]);
    return (
      <div className="mrk-bild-zeile">
        <span>
          <strong>{TITEL[art]}</strong>
          <br />
          <span className="prf-hint">
            {neu
              ? tr('Neu gewählt – noch nicht gespeichert.')
              : eigen
                ? tr('Eigenes Bild.')
                : standard}{' '}
            {hinweis}
          </span>
        </span>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => dateien.current[art]?.click()}
        >
          {eigen ? tr('Anderes Bild') : tr('Bild wählen')}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          aria-label={tr('{TITEL} aus einer Sammlung wählen', { TITEL: TITEL[art] })}
          onClick={() => setSammlungFuer(art)}
        >
          {tr('Aus einer Sammlung')}
        </button>
        <input
          ref={(element) => {
            dateien.current[art] = element;
          }}
          id={`instanz-${art}`}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          aria-label={tr('{TITEL} wählen', { TITEL: TITEL[art] })}
          onChange={(event) => {
            const datei = event.target.files?.[0];
            event.target.value = '';
            bildGewaehlt(art, datei);
          }}
        />
        {entwurf.bilder[art] && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => setEditor({ art, quelle: entwurf.bilder[art]!.blob, name: TITEL[art] })}
          >
            {tr('Bild anpassen')}
          </button>
        )}
        {eigen && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => zumStandard(art)}
          >
            {tr('Zurück zum Standard')}
          </button>
        )}
      </div>
    );
  };

  return (
    <section className="card stack" aria-labelledby="adm-marke-title" id="instanz-marke">
      <h2 className="prf-block-title" id="adm-marke-title">
        {tr('Marke von „{name}“', { name: stand.name })}
      </h2>
      <p className="prf-hint">
        {tr(
          'Farbe, Symbole und Hintergrund gelten nur in dieser Instanz. Erst „Speichern“ übernimmt sie für alle – vorher siehst du sie hier in der Vorschau.',
        )}
      </p>
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <label htmlFor="instanz-akzent" style={{ flex: 1 }}>
          {entwurf.akzent ? tr('Akzentfarbe') : tr('Akzentfarbe (Standard)')}
        </label>
        <input
          id="instanz-akzent"
          type="color"
          value={akzent}
          onChange={(event) => setEntwurf((alt) => ({ ...alt, akzent: event.target.value }))}
        />
        {entwurf.akzent && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => setEntwurf((alt) => ({ ...alt, akzent: null }))}
          >
            {tr('Standardfarbe')}
          </button>
        )}
      </div>
      {bildZeile(
        'logo',
        tr('Auf dem Startbildschirm, beim Installieren und gross in Mitteilungen.'),
        erste
          ? tr('Standard: das eingebaute Symbol der App.')
          : tr('Standard: Anfangsbuchstaben in der Akzentfarbe.'),
      )}
      {bildZeile(
        'abzeichen',
        tr('Klein und einfarbig in der Statusleiste – aus dem Bild wird eine weisse Silhouette.'),
        erste ? tr('Standard: das eingebaute Zeichen.') : tr('Standard: aus dem App-Symbol.'),
      )}
      {bildZeile(
        'hintergrund',
        tr('Hinter jedem Chat und der Anmeldung.'),
        erste
          ? tr('Standard: das eingebaute Zeichen der App.')
          : tr('Standard: schlicht, ohne Bild.'),
      )}
      {hintergrund && (
        <div className="stack" style={{ gap: 8 }}>
          <label className="row" style={{ gap: 8, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={entwurf.fuellen}
              onChange={(event) => setEntwurf((alt) => ({ ...alt, fuellen: event.target.checked }))}
            />
            {tr('Bild füllt den ganzen Bildschirm (für Fotos)')}
          </label>
          {entwurf.fuellen && (
            <>
              <span className="prf-hint" id="mrk-fokus-hinweis">
                {tr(
                  'Tippe ins Bild auf die Stelle, die auf jedem Bildschirm sichtbar bleiben soll – auf schmalen Handys wird links und rechts abgeschnitten, auf breiten oben und unten.',
                )}
              </span>
              <button
                type="button"
                className="mrk-fokus"
                aria-describedby="mrk-fokus-hinweis"
                aria-label={tr('Bildpunkt wählen, jetzt {fokus}', {
                  fokus: entwurf.fokus ?? tr('Mitte'),
                })}
                onClick={fokusSetzen}
              >
                <img src={hintergrund} alt="" />
                <span
                  className="mrk-fokus-punkt"
                  style={{
                    left: (entwurf.fokus ?? '50% 50%').split(' ')[0],
                    top: (entwurf.fokus ?? '50% 50%').split(' ')[1],
                  }}
                />
              </button>
            </>
          )}
        </div>
      )}
      <h3 className="prf-block-title" id="mrk-vorschau-titel">
        {tr('Vorschau')}
      </h3>
      <div className="prf-segment" role="group" aria-label={tr('Vorschau auf')}>
        {(
          [
            ['telefon', tr('Handy')],
            ['rechner', tr('Computer')],
          ] as const
        ).map(([wert, name]) => (
          <button
            key={wert}
            type="button"
            className={`prf-segment-btn${geraet === wert ? ' is-active' : ''}`}
            aria-pressed={geraet === wert}
            onClick={() => setGeraet(wert)}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="mrk-vorschau" aria-labelledby="mrk-vorschau-titel">
        <figure
          className={`mrk-geraet${geraet === 'rechner' ? ' is-rechner' : ''}`}
          style={geraetStil}
          data-testid="marke-vorschau-chat"
          aria-label={tr('Beispielchat in „{name}“', { name: stand.name })}
          role="img"
        >
          <div className="mrk-kopf">
            {symbol && <img src={symbol} alt="" />}
            <span>{stand.name}</span>
          </div>
          <div className="mrk-verlauf" aria-hidden="true">
            <div className="mrk-blase">
              <small>{tr('Anna')}</small>
              {tr('Treffen wir uns morgen um 18 Uhr?')}
            </div>
            <div className="mrk-blase is-ich">{tr('Gern – ich bringe Kuchen mit 🎂')}</div>
            <div className="mrk-blase">
              <small>{tr('Ben')}</small>
              {tr('Super, bis dann!')}
            </div>
          </div>
          <div className="mrk-eingabe" aria-hidden="true">
            <span>{tr('Nachricht')}</span>
            <b />
          </div>
        </figure>
        <div className="stack" style={{ gap: 10 }}>
          <figure
            className="mrk-start"
            data-testid="marke-vorschau-symbol"
            aria-label={tr('App-Symbol „{name}“ auf dem Startbildschirm', { name: stand.name })}
            role="img"
          >
            {[
              ['is-rund', tr('Android')],
              ['is-ios', 'iPhone'],
            ].map(([form, system]) => (
              <span key={form}>
                <span
                  className={`mrk-kachel ${form}${zone && form === 'is-rund' ? ' is-zone' : ''}`}
                >
                  {symbol ? <img src={symbol} alt="" /> : null}
                </span>
                <span className="mrk-start-name">{stand.name}</span>
                <span style={{ opacity: 0.6 }}>{system}</span>
              </span>
            ))}
          </figure>
          <label className="row" style={{ gap: 8, alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={zone}
              onChange={(event) => setZone(event.target.checked)}
            />
            {tr('Sichere Zone zeigen (Android schneidet ausserhalb des Kreises ab)')}
          </label>
          <figure
            className="mrk-leiste"
            data-testid="marke-vorschau-mitteilung"
            aria-label={tr('Mitteilung in der Statusleiste')}
            role="img"
          >
            <div className="mrk-leiste-oben">
              <span>9:41</span>
              {abzeichen ? (
                <img
                  src={abzeichen}
                  alt=""
                  className={abzeichenEigen ? undefined : 'is-silhouette'}
                />
              ) : symbol ? (
                <img src={symbol} alt="" className="is-silhouette" />
              ) : null}
            </div>
            <div className="mrk-mitteilung">
              {symbol && <img src={symbol} alt="" />}
              <span>
                {trx('{name}{br}Anna: Treffen wir uns morgen um 18 Uhr?', {
                  name: <strong>{stand.name}</strong>,
                  br: <br />,
                })}
              </span>
            </div>
          </figure>
        </div>
      </div>
      <div className="row" style={{ gap: 10, justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy || !geaendert}
          onClick={abbrechen}
        >
          {tr('Abbrechen')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !geaendert}
          onClick={() => void speichern()}
        >
          {busy ? tr('Speichert …') : tr('Speichern')}
        </button>
      </div>
      {sammlungFuer && (
        <AusSammlungSheet
          onClose={() => setSammlungFuer(null)}
          onWaehlen={(anhang) => void ausSammlung(sammlungFuer, anhang)}
          hinweis={tr(
            'Das Foto wird angepasst und als Kopie für alle in dieser Instanz sichtbar – das Original bleibt, wie es ist.',
          )}
        />
      )}
      {editor && (
        <BildEditor
          quelle={editor.quelle}
          name={editor.name}
          titel={
            editor.art === 'hintergrund'
              ? tr('Hintergrund anpassen')
              : tr('{TITEL} anpassen', { TITEL: TITEL[editor.art] })
          }
          startVerhaeltnis={editor.art === 'hintergrund' ? undefined : 1}
          zielName={tr('Übernehmen##anwenden')}
          ohneEntwurf
          onClose={() => {
            // Ohne Anpassen übernommen: das Bild, wie es gewählt wurde.
            if (!entwurf.bilder[editor.art]) bildUebernehmen(editor.art, editor.quelle);
            setEditor(null);
          }}
          onFertig={(blob) => {
            bildUebernehmen(editor.art, blob);
            setEditor(null);
          }}
        />
      )}
    </section>
  );
}
