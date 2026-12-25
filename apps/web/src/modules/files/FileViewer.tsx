import { lazy, Suspense, useEffect, useRef, useState, type TouchEvent } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { formatBytes, formatDuration, type AttachmentDto } from '@initiative/shared';
import { BearbeitungsZeile } from './BearbeitungsZeile.js';
import { FotoWerkstatt } from '../media/FotoWerkstatt.js';
import { VideoWerkstatt } from '../video/VideoWerkstatt.js';
import { useDialogAnmeldung } from '../../lib/dialogAnmeldung.js';
import { dialogeOffen } from '../../lib/dialogVerlauf.js';
import { useDialogFokus } from '../../lib/dialogFokus.js';
import { mediaSrc, standbildHolen } from '../media/helpers.js';
import { FernsehKnopf } from '../fernseher/FernsehKnopf.js';
import { CastKnopf } from '../fernseher/CastKnopf.js';
import { PersonenBlatt } from './PersonenBlatt.js';
import { FundLeiste, FundRahmen } from './FundAnzeige.js';
import { trefferWoerter, useFund, type Fund, type FundFrage, type Stelle } from './fundstellen.js';
import { DateiAktionen } from '../media/DateiAktionen.js';
import { useOeffenbar } from '../office/office.js';
import { tr } from '../../lib/sprache.js';
import { stoppen, tonFreigeben, useVorlesen, vorlesen } from '../../lib/vorlesen/vorlesen.js';
import { toast } from '../../state/ui.js';

const PdfSeite = lazy(() => import('./PdfSeite.js'));

interface FileViewerProps {
  items: AttachmentDto[];
  index: number;
  onClose: () => void;
  /** Videos: ab hier zeigen (ms) – die Stelle, die zur Suche passt. */
  startMs?: (datei: AttachmentDto) => number | undefined;
  /** Aus der Suche nach Inhalt geöffnet: Dann zeigt er, wo der Treffer steckt. */
  fundFrage?: (datei: AttachmentDto) => FundFrage | undefined;
  /**
   * Wohin eine bearbeitete Fassung gehört – bei einer Sammlung: in dieselbe.
   * Ohne das erscheinen Bearbeiten und Sticker gar nicht erst.
   */
  ablegen?: (blob: Blob, name: string, quelle: AttachmentDto) => Promise<void | boolean>;
  zielName?: string;
  /**
   * Was mit der gerade gezeigten Datei geschehen darf.
   *
   * Ohne diese Angabe erscheint der Knopf gar nicht – im Betrachter einer
   * Sammlung, die man nur ansehen darf, wäre er eine Einladung zu einer
   * Absage des Servers.
   */
  aktionen?: {
    /** Diese eine Datei hier wegräumen. Fehlt der Rückruf, gibt es kein Löschen. */
    loeschen?: (datei: AttachmentDto) => Promise<void>;
    loeschText?: (datei: AttachmentDto) => string;
    onGeaendert?: () => void;
  };
}

/**
 * Der eingebaute Betrachter für alles, was in einer Sammlung liegen kann.
 *
 * Bild, Video, Ton und PDF werden hier gezeigt, ohne die App zu verlassen.
 * Alles Übrige bekommt eine ehrliche Karte mit Namen, Größe und einem Knopf
 * zum Öffnen – ein leerer schwarzer Kasten wäre schlechter als die Auskunft,
 * dass dieser Dateityp sich hier nicht anzeigen lässt.
 */
export function FileViewer({
  items,
  index,
  onClose,
  ablegen,
  zielName,
  aktionen,
  startMs,
  fundFrage,
}: FileViewerProps) {
  const [aktuell, setAktuell] = useState(index);
  /** Solange Editor oder Studio offen sind, deutet der Betrachter keine Tasten. */
  const [werkstattOffen, setWerkstattOffen] = useState(false);
  const [aktionenOffen, setAktionenOffen] = useState(false);
  const [personenOffen, setPersonenOffen] = useState(false);
  // Schrumpft die Liste unter dem Betrachter (neu geladen, etwas entfernt),
  // bleibt er auf der letzten Datei stehen – statt unsichtbar offen zu
  // bleiben und die Seite dahinter weiter zu sperren.
  const stelle = Math.min(aktuell, items.length - 1);
  const datei = items[stelle];
  const start = datei && startMs?.(datei);
  const frage = datei && fundFrage?.(datei);
  const fund = useFund(datei, frage, start);
  const [fundAn, setFundAn] = useState(true);
  const [gewaehlt, setGewaehlt] = useState<Stelle | null>(null);
  useEffect(() => setGewaehlt(null), [datei?.id]);
  const fokusRef = useRef<HTMLDivElement>(null);
  useDialogFokus(fokusRef, datei != null);
  // Zurück (und Esc) schliesst den Betrachter – nicht die Seite dahinter. Ohne
  // Anmeldung verliess die Zurück-Taste die Dateien samt Suche und Treffern.
  useDialogAnmeldung(datei != null, onClose);

  // Die Seite dahinter bleibt gesperrt, solange der Betrachter offen ist –
  // auch waehrend Editor oder Studio darueber liegen.
  useEffect(() => {
    const vorher = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = vorher;
    };
  }, []);

  useEffect(() => {
    if (werkstattOffen || aktionenOffen || personenOffen) return undefined;
    const beiTaste = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      /*
       * Die Pfeile nur, wenn über dem Betrachter (er selbst zählt als einer)
       * nichts mehr liegt. Ein Blatt über dem
       * Betrachter (etwa „Auf den Fernseher") oder die Fernsehansicht hören
       * nicht auf sie – blätterte der Betrachter dahinter trotzdem, hängte er
       * mit der Datei das Blatt samt Ansicht aus, mitten im Spiegeln.
       */
      if (dialogeOffen() > 1) return;
      /*
       * Die Pfeile gehören dem Abspieler, wenn er den Fokus hat.
       *
       * Ein `<video controls>` spult mit den Pfeiltasten um fünf Sekunden –
       * und derselbe Druck blätterte hier zur Nachbardatei und räumte das
       * Element gleich mit ab. Mit der Tastatur liess sich im Betrachter
       * also nicht spulen. Dasselbe gilt für Ton und PDF.
       */
      const ziel = event.target;
      if (ziel instanceof HTMLMediaElement || ziel instanceof HTMLObjectElement) return;
      if (event.key === 'ArrowRight')
        setAktuell((wert) => (Math.min(wert, items.length - 1) + 1) % items.length);
      if (event.key === 'ArrowLeft')
        setAktuell((wert) => (Math.min(wert, items.length - 1) - 1 + items.length) % items.length);
    };
    window.addEventListener('keydown', beiTaste);
    return () => window.removeEventListener('keydown', beiTaste);
  }, [items.length, werkstattOffen, aktionenOffen, personenOffen]);

  const blaettern = (um: 1 | -1) =>
    setAktuell((wert) => (Math.min(wert, items.length - 1) + um + items.length) % items.length);

  /*
   * Wischen zum Blättern. Die Datei folgt dem Finger; geblättert wird erst
   * nach einem deutlichen, waagrechten Zug. Nicht, wenn die Seite
   * herangezoomt ist (dann verschiebt der Finger das Bild), mit zwei Fingern
   * oder auf der Bedienleiste eines Films (dort wird gespult).
   */
  const zug = useRef<{ x: number; y: number; quer: boolean } | null>(null);
  const rumpf = useRef<HTMLDivElement>(null);
  const schieben = (dx: number, sanft: boolean) => {
    const inhalt = rumpf.current?.firstElementChild as HTMLElement | null | undefined;
    if (!inhalt) return;
    inhalt.style.transition = sanft ? 'transform 0.15s ease-out' : '';
    inhalt.style.transform = dx ? `translateX(${dx}px)` : '';
  };
  const zugBeginnt = (event: TouchEvent<HTMLDivElement>) => {
    zug.current = null;
    if (items.length < 2 || event.touches.length !== 1) return;
    if ((window.visualViewport?.scale ?? 1) > 1.01) return;
    const finger = event.touches[0]!;
    const ziel = event.target as Element;
    if (ziel.closest('button, a, input, audio, object, iframe')) return;
    const film = ziel.closest('video')?.getBoundingClientRect();
    if (film && finger.clientY > film.bottom - Math.max(64, film.height * 0.25)) return;
    zug.current = { x: finger.clientX, y: finger.clientY, quer: false };
  };
  const zugGeht = (event: TouchEvent<HTMLDivElement>) => {
    const von = zug.current;
    if (!von) return;
    if (event.touches.length !== 1) {
      zug.current = null;
      schieben(0, true);
      return;
    }
    const dx = event.touches[0]!.clientX - von.x;
    const dy = event.touches[0]!.clientY - von.y;
    if (!von.quer) {
      if (Math.hypot(dx, dy) < 10) return;
      if (Math.abs(dx) < Math.abs(dy) * 1.2) {
        zug.current = null;
        return;
      }
      von.quer = true;
    }
    schieben(dx, false);
  };
  const zugEndet = (event: TouchEvent<HTMLDivElement>) => {
    const von = zug.current;
    zug.current = null;
    if (!von?.quer) return;
    const dx = event.changedTouches[0]!.clientX - von.x;
    const weit = event.type === 'touchend' && Math.abs(dx) > Math.min(80, window.innerWidth * 0.2);
    schieben(0, !weit);
    if (weit) blaettern(dx < 0 ? 1 : -1);
  };

  if (!datei) return null;

  return createPortal(
    <div
      ref={fokusRef}
      className="fv-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={datei.fileName ?? tr('Datei')}
    >
      <header className="fv-bar">
        <button type="button" className="icon-btn" aria-label={tr('Schließen')} onClick={onClose}>
          ✕
        </button>
        <div className="fv-title">
          <strong className="truncate">{datei.fileName ?? tr('Datei')}</strong>
          <span className="fv-meta">{formatBytes(datei.size)}</span>
        </div>
        {(datei.kind === 'image' || datei.kind === 'video') && (
          <CastKnopf stuecke={[datei.id]} was={datei.fileName ?? tr('Diese Datei')} />
        )}
        {(datei.kind === 'image' || datei.kind === 'video') && (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Personen')}
            data-tipp={tr('Wer ist hier zu sehen?')}
            onClick={() => setPersonenOffen(true)}
          >
            👤
          </button>
        )}
        {istPdf(datei) && <PdfVorlesen datei={datei} />}
        {datei.kind === 'image' && (
          <FotoWerkstatt
            foto={datei}
            ablegen={ablegen}
            zielName={zielName}
            onOffen={setWerkstattOffen}
          />
        )}
        {datei.kind === 'video' && (
          <VideoWerkstatt
            video={datei}
            ablegen={
              ablegen
                ? async (blob, name, quelle) => {
                    await ablegen(blob, name, quelle);
                  }
                : undefined
            }
            zielName={zielName}
            onOffen={setWerkstattOffen}
          />
        )}
        <a
          className="icon-btn"
          href={mediaSrc(datei)}
          target="_blank"
          rel="noreferrer"
          aria-label={tr('In neuem Tab öffnen')}
          data-tipp={tr('In neuem Tab öffnen')}
        >
          ↗
        </a>
        {aktionen && (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Mehr')}
            data-tipp={tr('Mehr')}
            title={tr('Löschen, teilen, Priorität')}
            onClick={() => setAktionenOffen(true)}
          >
            ⋯
          </button>
        )}
      </header>
      <BearbeitungsZeile datei={datei} onOffen={setWerkstattOffen} />
      <div
        ref={rumpf}
        className="fv-body"
        data-testid="betrachter-inhalt"
        onTouchStart={zugBeginnt}
        onTouchMove={zugGeht}
        onTouchEnd={zugEndet}
        onTouchCancel={zugEndet}
      >
        <Inhalt
          datei={datei}
          startMs={start}
          fund={frage ? fund : undefined}
          fundAn={fundAn}
          stelle={gewaehlt}
          onStelleZu={() => setGewaehlt(null)}
        />
      </div>
      {frage && (
        <FundLeiste
          fund={fund}
          an={fundAn}
          onAn={setFundAn}
          istBild={istBild(datei)}
          seiten={istPdf(datei)}
          gewaehlt={gewaehlt}
          onStelle={(s) => {
            setGewaehlt(s);
            if (s.art === 'seite') return;
            const film = rumpf.current?.querySelector<HTMLMediaElement>('video, audio');
            if (!film) return;
            film.currentTime = s.von / 1000;
            if (s.art === 'bild') {
              film.pause();
              fund.bildZeigen(s.von);
            } else {
              void film.play().catch(() => undefined);
            }
          }}
        />
      )}
      {items.length > 1 && (
        <footer className="fv-bar fv-bar-bottom">
          <button type="button" className="btn btn-sm" onClick={() => blaettern(-1)}>
            {tr('‹ Zurück')}
          </button>
          <span className="fv-meta">
            {tr('{stelle} von {anzahl}', { stelle: stelle + 1, anzahl: items.length })}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => blaettern(1)}>
            {tr('Weiter ›')}
          </button>
        </footer>
      )}
      <PersonenBlatt datei={datei} open={personenOffen} onClose={() => setPersonenOffen(false)} />
      {aktionen && (
        <DateiAktionen
          open={aktionenOffen}
          onClose={() => setAktionenOffen(false)}
          anhaenge={[datei]}
          loeschen={
            aktionen.loeschen
              ? async () => {
                  await aktionen.loeschen!(datei);
                  // Die Datei, die man gerade ansieht, gibt es nicht mehr.
                  // Ohne das bliebe ein Betrachter ohne Inhalt stehen.
                  onClose();
                }
              : undefined
          }
          loeschText={aktionen.loeschText?.(datei)}
          onGeaendert={aktionen.onGeaendert}
        />
      )}
    </div>,
    document.body,
  );
}

/**
 * Video im Vollbildbetrachter – mit echtem Standbild und Fernsehknopf.
 *
 * Eine eigene Komponente, weil beides einen Zustand braucht: `FernsehKnopf`
 * will das ELEMENT, nicht nur seine Adresse, und an ein Element kommt man
 * nur über einen Rückruf-`ref`. In `Inhalt` wäre das ein Haken hinter einem
 * `if`, und das darf React nicht.
 *
 * Kein `poster`: Das wäre die eingebettete Vorschau, und die ist ein Klecks
 * von 160 Punkten Kante – im Vollbild besonders deutlich. Statt dessen
 * springt `standbildHolen` auf ein Zehntel und holt ein echtes Bild aus der
 * Datei. Der Untergrund bleibt hier schwarz und nicht unscharf: In einem
 * Vollbildbetrachter ist Schwarz der richtige Rahmen.
 */
function Video({
  datei,
  quelle,
  startMs,
  fund,
}: {
  datei: AttachmentDto;
  quelle: string;
  startMs?: number;
  fund?: Fund;
}) {
  const [element, setElement] = useState<HTMLVideoElement | null>(null);
  const [jetzt, setJetzt] = useState(0);
  const bild = fund?.bild;
  return (
    <div className="fv-videorahmen">
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <video
        ref={setElement}
        className="fv-video"
        src={quelle}
        controls
        playsInline
        preload="metadata"
        onLoadedMetadata={(ereignis) => {
          const video = ereignis.currentTarget;
          // Ein Suchtreffer: gleich an die Stelle – sonst nur ein Standbild.
          if (startMs) video.currentTime = startMs / 1000;
          else standbildHolen(video);
        }}
        onTimeUpdate={fund ? (e) => setJetzt(e.currentTarget.currentTime * 1000) : undefined}
      />
      {/* Der Rahmen gilt nur für dieses eine Bild, nicht für den weiteren Film. */}
      {element && bild?.kasten && Math.abs(jetzt - bild.ms) < 400 && (
        <FundRahmen
          breite={element.videoWidth}
          hoehe={element.videoHeight}
          kaesten={[{ kasten: bild.kasten }]}
        />
      )}
      <FernsehKnopf video={element} anhang={datei} />
    </div>
  );
}

const mimeVon = (datei: AttachmentDto) => datei.mime.split(';')[0].trim().toLowerCase();
const istBild = (datei: AttachmentDto) =>
  datei.kind === 'image' || mimeVon(datei).startsWith('image/');
const istPdf = (datei: AttachmentDto) => mimeVon(datei) === 'application/pdf';

/** Ein Foto aus der Suche, mit der Fundstelle darauf. */
function FotoMitFund({
  datei,
  quelle,
  fund,
  an,
}: {
  datei: AttachmentDto;
  quelle: string;
  fund: Fund;
  an: boolean;
}) {
  const [masse, setMasse] = useState<[number, number]>([0, 0]);
  const { kasten, rahmen } = fund.stand ?? { kasten: null, rahmen: [] };
  return (
    <div className="fv-bildrahmen">
      <img
        className="fv-image"
        src={quelle}
        alt={datei.fileName ?? tr('Bild')}
        onLoad={(e) => setMasse([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
      />
      {an && (
        <FundRahmen
          breite={masse[0]}
          hoehe={masse[1]}
          kaesten={[...(kasten ? [{ kasten }] : []), ...rahmen]}
        />
      )}
    </div>
  );
}

function Inhalt({
  datei,
  startMs,
  fund,
  fundAn,
  stelle,
  onStelleZu,
}: {
  datei: AttachmentDto;
  startMs?: number;
  fund?: Fund;
  fundAn: boolean;
  /** Die in der Liste angetippte Fundstelle. */
  stelle: Stelle | null;
  onStelleZu: () => void;
}) {
  const quelle = mediaSrc(datei);
  const mime = mimeVon(datei);

  if (istBild(datei)) {
    if (fund) {
      return <FotoMitFund key={datei.id} datei={datei} quelle={quelle} fund={fund} an={fundAn} />;
    }
    return <img className="fv-image" src={quelle} alt={datei.fileName ?? tr('Bild')} />;
  }

  if (datei.kind === 'video' || mime.startsWith('video/')) {
    /*
     * Der Schlüssel legt je Datei ein neues `<video>` an. Ohne ihn behielt
     * „Weiter ›" dasselbe Element und tauschte nur die Adresse – und alles,
     * was am Element hing (die vorbereitete Fernsehkarte, der Zustand des
     * 📺), gehörte dann noch zur vorigen Datei. Nur beim Video: Ein Bild, das
     * sein Element behält, zeigt beim Blättern das alte, bis das neue da ist.
     */
    return <Video key={datei.id} datei={datei} quelle={quelle} startMs={startMs} fund={fund} />;
  }

  if (datei.kind === 'audio' || mime.startsWith('audio/')) {
    return (
      <div className="fv-card">
        <div className="fv-card-icon" aria-hidden="true">
          🎵
        </div>
        <strong>{datei.fileName ?? tr('Tonaufnahme')}</strong>
        {datei.durationMs != null && datei.durationMs > 0 && (
          <span className="fv-meta">{formatDuration(datei.durationMs)}</span>
        )}
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <audio
          key={datei.id}
          className="fv-audio"
          src={quelle}
          controls
          preload="metadata"
          onLoadedMetadata={(ereignis) => {
            // Ein Suchtreffer: gleich an die Stelle.
            if (startMs) ereignis.currentTarget.currentTime = startMs / 1000;
          }}
        />
      </div>
    );
  }

  if (istPdf(datei)) {
    if (stelle?.art === 'seite') {
      return (
        <Suspense fallback={null}>
          <PdfSeite
            quelle={quelle}
            von={stelle.von}
            bis={stelle.bis}
            woerter={trefferWoerter(stelle.zitat)}
            onZu={onStelleZu}
          />
        </Suspense>
      );
    }
    // Ein <object> statt <iframe>: Safari auf dem iPhone zeigt PDFs in einem
    // iframe nur als leere Fläche, hier greift wenigstens der Rückfall.
    return (
      <object className="fv-pdf" data={quelle} type="application/pdf" aria-label={tr('PDF')}>
        <Unbekannt
          datei={datei}
          hinweis={tr('Dieses Gerät kann PDFs nicht in der App anzeigen.')}
        />
      </object>
    );
  }

  return <Unbekannt datei={datei} />;
}

function Unbekannt({ datei, hinweis }: { datei: AttachmentDto; hinweis?: string }) {
  const navigate = useNavigate();
  const office = useOeffenbar(datei);
  return (
    <div className="fv-card">
      <div className="fv-card-icon" aria-hidden="true">
        📄
      </div>
      <strong className="truncate">{datei.fileName ?? tr('Datei')}</strong>
      <span className="fv-meta">
        {datei.mime} · {formatBytes(datei.size)}
      </span>
      {office && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => navigate(`/office/${datei.id}`)}
        >
          {tr('In der App öffnen')}
        </button>
      )}
      <p className="fv-hint" hidden={office}>
        {tr('{hinweis} Zum Öffnen brauchst du eine passende App auf dem Gerät.', {
          hinweis: hinweis ?? tr('Dieser Dateityp lässt sich hier nicht anzeigen.'),
        })}
      </p>
      <a
        className={office ? 'btn' : 'btn btn-primary'}
        href={mediaSrc(datei)}
        target="_blank"
        rel="noreferrer"
      >
        {office ? tr('Herunterladen') : tr('Öffnen')}
      </a>
    </div>
  );
}

function PdfVorlesen({ datei }: { datei: AttachmentDto }) {
  const [liest, setLiest] = useState(false);
  const spricht = useVorlesen((s) => s.titel !== null);
  const text = spricht ? tr('Vorlesen beenden') : tr('Vorlesen');
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={text}
      data-tipp={text}
      disabled={liest}
      onClick={() => {
        if (spricht) return stoppen();
        tonFreigeben();
        setLiest(true);
        void import('./PdfSeite.js')
          .then((m) => m.pdfText(mediaSrc(datei)))
          .then((seiten) =>
            vorlesen(
              seiten.map((t) => ({ text: t })),
              datei.fileName ?? tr('PDF'),
            ),
          )
          .catch(() => toast(tr('Diese PDF lässt sich nicht vorlesen.'), 'error'))
          .finally(() => setLiest(false));
      }}
    >
      {liest ? '⏳' : spricht ? '🔇' : '🔊'}
    </button>
  );
}
