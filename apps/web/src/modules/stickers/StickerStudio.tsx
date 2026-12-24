import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { LIMITS, formatBytes, type StickerPackDto } from '@initiative/shared';
import { toast, useHideNav } from '../../state/ui.js';
import { clamp, errorMessage, firstEmoji, loadImageFromBlob, supportsWebp } from './helpers.js';
import { SavePackSheet } from './SavePackSheet.js';
import { VideoGifSheet } from '../video/VideoGifSheet.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { useDialogAnmeldung } from '../../lib/dialogAnmeldung.js';
import { bildlage } from './bewegt.js';
import { TEILBILDER_MAX, lesenMoeglich, teilbilderFolge } from './bewegtLesen.js';
import { gifSchreiben, type Teilbild } from './gif.js';
import {
  MAX_SCALE,
  MIN_SCALE,
  motivFuellen,
  quellLage,
  STICKER_SIZE,
  texteMitbewegen,
  cloneDoc,
  createDoc,
  exportSticker,
  isEmptyDoc,
  lupeGrenzen,
  normGrad,
  rasten,
  renderSticker,
  toSourcePoint,
  vereinigeAlpha,
  zweiFingerZug,
  type EditorSource,
  type ShapeKind,
  FORM_FUELLUNG_VORGABE,
  STICKER_SCHRIFTEN,
  hatFreistellung,
  type StickerDoc,
  trifftText,
  type StickerText,
} from './render.js';
import {
  AbbruchError,
  EngineError,
  engineAvailable,
  engineInfo,
  firstUseMb,
  isEngineEnabled,
  runEngine,
  writeEngineSetting,
  type EngineKey,
} from './engines/index.js';
import { alleSchriftenBereit, schriftenBereit } from '../../lib/schriften.js';
import {
  gewaehlterFreisteller,
  readQualitaet,
  writeQualitaet,
  type Qualitaet,
} from './engines/settings.js';
import { kanteWeichzeichnen, maskeTraegt, vorlageAus } from './engines/prepare.js';
import { maskeAus, teilAn, teileFinden } from './engines/teile.js';
import { letzteMessung, messungText, type Messung } from './engines/stockung.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

type Tool = 'move' | 'erase' | 'keep' | 'teile';

/**
 * Die vier Verfahren in der Reihe, in genau dieser Folge.
 *
 * Ausdrücklich hier und nicht aus `ENGINE_INFO` abgeleitet: Dort steht die
 * Datenreihenfolge, und die hatte mit dem, was der Anwender sehen soll, nichts
 * zu tun – zuletzt stand „Antippen mit Netz“ als erster Knopf, obwohl es gar
 * kein eigenes Verfahren mehr ist, sondern ein Zusatz zum Antippen.
 *
 * Von grob nach fein, und „Gesicht“ zuerst, weil es der häufigste Fall ist.
 */
const VERFAHREN: EngineKey[] = ['face', 'person'];
type Tab = 'source' | 'move' | 'shape' | 'cutout' | 'detail' | 'outline' | 'text';

const TABS: { key: Tab; icon: string; label: string }[] = [
  { key: 'source', icon: '🖼️', label: tr('Quelle') },
  { key: 'move', icon: '✋', label: tr('Bewegen') },
  { key: 'shape', icon: '⬜', label: tr('Form') },
  { key: 'cutout', icon: '🪄', label: tr('Freistellen') },
  { key: 'detail', icon: '🔍', label: tr('Detail') },
  { key: 'outline', icon: '✨', label: tr('Kontur') },
  { key: 'text', icon: '🅣', label: tr('Text') },
];

/** Die Farben für den Saum. Weiss bleibt der klassische Sticker-Rand. */
const KONTUR_FARBEN: { wert: string; label: string }[] = [
  { wert: '#ffffff', label: tr('Weiss') },
  { wert: '#111827', label: tr('Schwarz') },
  { wert: '#fde047', label: tr('Gelb') },
  { wert: '#f43f5e', label: tr('Rot') },
  { wert: '#22d3ee', label: tr('Türkis') },
];

/**
 * Der Schatten, wenn man ihn einschaltet.
 *
 * Nach unten und leicht nach rechts, wie Licht von links oben – die
 * Blickgewohnheit, auf die jede Oberfläche baut. Weit genug, um zu wirken,
 * ohne dass es wie ein zweiter Umriss aussieht.
 */
const SCHATTEN_VORGABE = { farbe: '#111827', x: 4, y: 8, weite: 12 };

/** Die Farben für die Fläche hinter der Form – wenige, dafür brauchbare. */
const FORM_FARBEN: { wert: string; label: string }[] = [
  { wert: '#ffffff', label: tr('Weiss') },
  { wert: '#111827', label: tr('Schwarz') },
  { wert: '#fde047', label: tr('Gelb') },
  { wert: '#38bdf8', label: tr('Blau') },
  { wert: '#fb7185', label: tr('Rosa') },
];

const SHAPES: { key: ShapeKind; label: string; icon: string }[] = [
  { key: 'square', label: tr('Quadrat'), icon: '⬜' },
  { key: 'rounded', label: tr('Karte'), icon: '▢' },
  { key: 'circle', label: tr('Kreis'), icon: '⚪' },
  { key: 'bubble', label: tr('Sprechblase'), icon: '💬' },
  { key: 'free', label: tr('Frei##form'), icon: '🧽' },
];

/** Um wieviel Grad zwei Finger sich drehen dürfen, ohne dass etwas passiert. */
const DREH_TOTGANG = 7;

/**
 * Wie weit ein Finger wandern darf, ohne dass aus dem Tipp ein Wischer wird.
 *
 * In Flächenpunkten, also von der Lupe unabhängig. Dreizehn Punkte auf 512
 * sind etwa zweieinhalb Prozent der Kante – auf einem Telefon rund ein
 * Millimeter. Grosszügig gemeint: Ein Finger wackelt beim Tippen immer ein
 * wenig, und ein Tipp, der nur bei ruhiger Hand wirkt, ist kein Werkzeug.
 */
const TIPP_WACKEL = STICKER_SIZE / 40;

const START_EMOJI = ['😀', '😂', '😍', '🥳', '😎', '🤔', '🙈', '🔥', '✨', '💜', '🎉', '🚀'];
const TEXT_COLORS = ['#ffffff', '#111111', '#ff3b30', '#ffcc00', '#34c759', '#0a84ff', '#af52de'];

/**
 * Wie weit die Lupe vergrössert.
 *
 * Acht ist kein willkürlicher Wert: Bei 512 Bildpunkten auf etwa 360 CSS-Pixeln
 * Anzeige ist ein Bildpunkt sonst 0,7 Pixel gross – mit dem Finger nicht zu
 * treffen. Bei 8x sind es gut fünf, und man kommt an eine Kontur heran.
 */
const MAX_LUPE = 8;
const HISTORY_MAX = 30;

interface StickerStudioProps {
  onClose: () => void;
  onSaved?: (pack: StickerPackDto) => void;
  /**
   * Ein Bild, mit dem das Studio gleich beginnt.
   *
   * Damit wird aus „Sticker erstellen“ ein „aus diesem Foto“: Wer ein Bild im
   * Chat oder in einer Sammlung offen hat, muss es nicht erst herunterladen
   * und wieder auswählen.
   */
  startBild?: Blob | null;
}

interface GestureState {
  mode: 'none' | 'pan' | 'pinch' | 'erase' | 'lupe' | 'lupenpinch';
  startX: number;
  startY: number;
  startOffsetX: number;
  startOffsetY: number;
  startDistance: number;
  startScale: number;
  /** Der Winkel zwischen den Fingern beim Aufsetzen, in Grad. */
  startWinkel: number;
  /** Die Drehung des Bildes beim Aufsetzen, in Grad. */
  startDrehung: number;
}

/**
 * Full screen sticker editor: photo, text or emoji as source, pan/pinch, shape
 * masks, an eraser, the simple background removal, the white sticker outline
 * and two text layers. Everything is rendered into a 512×512 canvas.
 */
export function StickerStudio({ onClose, onSaved, startBild }: StickerStudioProps) {
  useHideNav(true);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [source, setSource] = useState<EditorSource | null>(null);
  const [doc, setDoc] = useState<StickerDoc>(createDoc);
  const [tab, setTab] = useState<Tab>('source');
  const [tool, setTool] = useState<Tool>('move');
  /** Welcher Schriftzug gerade bearbeitet wird. */
  const [aktiverText, setAktiverText] = useState<string | null>(null);
  const [brush, setBrush] = useState(56);
  /** Ob der Pinsel wegnimmt oder das Original zurückholt. */
  const [pinsel, setPinsel] = useState<'weg' | 'zurueck'>('weg');
  /**
   * Ob ein Tipp hinzunimmt oder wegnimmt.
   *
   * Nur „Antippen mit Netz“ kann wegnehmen – das Netz nimmt Punkte mit
   * Vorzeichen entgegen. Die Farbflutung kennt nur Hinzunehmen und
   * überspringt Minus-Tipps.
   */
  const [tippModus, setTippModus] = useState<'dazu' | 'weg'>('dazu');
  /**
   * Ob Antippen das Netz benutzt statt der Farbflutung.
   *
   * Steht bewusst NICHT im `doc`: Es ist eine Einstellung des Geräts, keine
   * Eigenschaft dieses Stickers. Läge sie im Dokument, holte ein
   * Rückgängig-Schritt sie mit zurück – der Schalter spränge dem Anwender
   * unter der Hand um.
   */
  const [mitNetz, setMitNetz] = useState(() => isEngineEnabled('tippen'));
  /**
   * Die gewählte Güte des Freistellens.
   *
   * Dieselbe Einstellung wie im Foto-Editor und aus demselben Speicher
   * (`engines/settings.ts`) – wer sie hier umstellt, hat sie dort auch
   * umgestellt. Der Zustand daneben ist nur der Spiegel für das Neuzeichnen.
   */
  const [qualitaet, setQualitaet] = useState<Qualitaet>(() => readQualitaet());
  /** Läuft gerade ein Netzlauf für einen Tipp? Dann kein zweiter daneben. */
  const [tippRechnet, setTippRechnet] = useState(false);
  /**
   * Die Lupe: reine Ansicht, nicht Teil des Stickers.
   *
   * Sie steht bewusst nicht im `doc` – sonst landete jedes Heranzoomen im
   * Rückgängig-Verlauf und, schlimmer, im gespeicherten Sticker. `x`/`y` ist
   * der Punkt, der in der Mitte steht, in Sticker-Koordinaten.
   */
  const [lupe, setLupe] = useState({ zoom: 1, x: STICKER_SIZE / 2, y: STICKER_SIZE / 2 });
  const [emojiInput, setEmojiInput] = useState('');
  const [busy, setBusy] = useState(false);
  /** Welches Modell gerade rechnet – für Spinner und gesperrte Knöpfe. */
  const [rechnet, setRechnet] = useState<EngineKey | null>(null);
  const [modellFehler, setModellFehler] = useState<string | null>(null);
  /** Was das Modell gerade tut – bei knapp 94 MB die halbe Miete. */
  const [modellStand, setModellStand] = useState<string | null>(null);
  /*
   * Die Messung des letzten Modelllaufs – sichtbar, nicht nur im Protokoll.
   *
   * Ob der Umzug von „Hohe Qualität“ in einen eigenen Arbeiter etwas bringt,
   * lässt sich nur auf einem echten Gerät beantworten; hier steht keine
   * Grafikeinheit. Eine Zeile in der Entwicklerkonsole eines Telefons liest
   * niemand – also steht sie hier.
   */
  const [messung, setMessung] = useState<Messung | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  /** Der Vor-Stapel: was ein „Zurück" weggenommen hat. */
  const vorStapel = useRef<StickerDoc[]>([]);
  const [canRedo, setCanRedo] = useState(false);
  /**
   * Das fertige Bild – und seine Masse, falls sie nicht 512 × 512 sind.
   *
   * Gerechnet wird im Studio immer quadratisch. Nur der Durchreichfall macht
   * eine Ausnahme: Dort geht die Originaldatei unverändert weiter, und ein
   * GIF aus einem Video ist 16:9. Die Zahlen landen unverändert in
   * `stickers.width`/`stickers.height` – ohne sie stünde dort eine Lüge.
   */
  const [result, setResult] = useState<{
    blob: Blob;
    mime: string;
    breite?: number;
    hoehe?: number;
  } | null>(null);
  /*
   * Die Originaldatei, wenn sie sich bewegt.
   *
   * Eine Leinwand nimmt genau ein Teilbild auf – wer ein bewegtes GIF in den
   * Editor gab, bekam wortlos ein Standbild und merkte es erst am fertigen
   * Sticker im Gespräch. Bewegt bleibt es nur auf einem Weg: Die Datei
   * unverändert weiterreichen, statt sie zu zeichnen. Das schliesst
   * Bearbeiten aus, und genau das steht dann auch da.
   */
  /*
   * Ein Paket baut man aus vielen Stickern – also nimmt man viele Bilder.
   *
   * Vorher ging genau eins: kein `multiple` an den Dateieingängen, und nach
   * jedem gespeicherten Sticker schloss sich das Studio. Wer zwölf Sticker
   * wollte, durchlief zwölfmal Chat → Sticker → Erstellen → Galerie. Das ist
   * kein Paketbau, das ist eine Strafe.
   */
  const [warteschlange, setWarteschlange] = useState<File[]>([]);
  /** Wohin der vorige Sticker ging – die Vorgabe für den nächsten. */
  const [zuletztPaket, setZuletztPaket] = useState<string | null>(null);

  const [bewegteQuelle, setBewegteQuelle] = useState<{
    datei: Blob;
    format: 'gif' | 'webp';
    bilder: number | null;
  } | null>(null);

  /**
   * Das Video, aus dem gerade ein GIF gewählt wird.
   *
   * Der Weg hierher fehlte ganz: Ein bewegtes GIF liess sich als DATEI
   * einladen und blieb bewegt, aber ein Video war keine Bildquelle – wer
   * einen Sticker aus zwei Sekunden Film wollte, musste die App verlassen
   * und mit einem fremden Werkzeug ein GIF bauen.
   *
   * Das GIF-Blatt kann das längst, samt Ausschnitt und Freistellen. Es wird
   * hier nur aufgerufen und gibt sein Ergebnis zurück wie eine Datei aus der
   * Galerie.
   */
  const [videoQuelle, setVideoQuelle] = useState<Blob | null>(null);

  const docRef = useRef(doc);
  const sourceRef = useRef(source);
  const toolRef = useRef(tool);
  const tabRef = useRef(tab);
  /** Läuft gerade ein Textzug? Dann gehört die Bewegung dem Schriftzug. */
  const textZug = useRef<{
    id: string;
    startX: number;
    startY: number;
    x0: number;
    y0: number;
  } | null>(null);
  /**
   * Eine Fläche nur zum Messen.
   *
   * Die Trefferprüfung braucht `measureText`, und das gibt es nur an einem
   * Zeichenkontext. Die Sticker-Fläche selbst dafür zu benutzen wäre riskant:
   * Jedes `ctx.font = …` bliebe dort stehen und ginge in das nächste Bild ein.
   */
  const messRef = useRef<CanvasRenderingContext2D | null>(null);
  const brushRef = useRef(brush);
  const pinselRef = useRef(pinsel);
  const tippModusRef = useRef(tippModus);
  const mitNetzRef = useRef(mitNetz);
  const tippRechnetRef = useRef(tippRechnet);
  /** Zähler für Tippgruppen – je Plus-Tipp eine neue. */
  const gruppeRef = useRef(0);
  /**
   * Die Vorlage je Quellbild, einmal gerechnet.
   *
   * Vorher entstand bei jedem Lauf ein frisches `ImageData`. Das Netz merkt
   * sich seine Einbettung an der Identität des Bildes – mit einer neuen
   * Vorlage je Tipp konnte der Zwischenspeicher nie greifen, und jeder Tipp
   * rechnete den Encoder von vorn (rund eine Sekunde statt eines Viertels).
   */
  const vorlageRef = useRef<{
    // Auch ein `ImageBitmap`: Die Teilbilder eines bewegten Bildes kommen so
    // herein (siehe `bewegtLesen.ts`).
    bild: HTMLImageElement | ImageBitmap;
    vorlage: ReturnType<typeof vorlageAus>;
  } | null>(null);
  const lupeRef = useRef(lupe);
  const history = useRef<StickerDoc[]>([]);
  const lastCommit = useRef<{ label: string; at: number }>({ label: '', at: 0 });
  const pending = useRef<{ doc: StickerDoc; used: boolean } | null>(null);
  /**
   * Die liegenden Finger – in Sticker- *und* in Bildschirmkoordinaten.
   *
   * Beides wird gebraucht: Die Werkzeuge rechnen im Sticker, die Lupe muss auf
   * dem Bildschirm messen. Rechnete die Lupe im Sticker, veraenderte ihr
   * eigenes Zoomen die Messung, und das Zusammenziehen zweier Finger bliebe
   * ohne Wirkung.
   */
  const pointers = useRef(new Map<number, { x: number; y: number; cx: number; cy: number }>());
  const gesture = useRef<GestureState>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startOffsetX: 0,
    startOffsetY: 0,
    startDistance: 0,
    startScale: 1,
    startWinkel: 0,
    startDrehung: 0,
  });
  /**
   * Der laufende Lupenzug – in Bildschirmpixeln, nicht in Sticker-Koordinaten.
   *
   * Das ist wichtig: Waehrend des Ziehens verschiebt sich die Lupe, und damit
   * auch die Umrechnung Bildschirm -> Sticker. Rechnete man in
   * Sticker-Koordinaten, jagte sich das Bild selbst hinterher.
   */
  const lupenZug = useRef({ clientX: 0, clientY: 0, x: 0, y: 0, faktor: 1, distanz: 1, zoom: 1 });
  const busyGesture = useRef(false);
  const frame = useRef<number | null>(null);

  /**
   * Der vorgemerkte Tipp – und die Sperre, die ihn zurücknimmt.
   *
   * # Warum ein Tipp nicht beim Aufsetzen wirken darf
   *
   * „Antippen" und „Teile antippen" wirkten bisher sofort in `onPointerDown`.
   * Zwei Finger kommen aber nie in EINEM Zeigerereignis an: Der erste löst
   * für sich aus, der zweite kommt eine Handbreit später. Wer also zum
   * Heranzoomen zwei Finger aufsetzt, hatte nach dem ersten schon
   * freigestellt – und sah es erst, als beide Finger lagen. Es sieht aus, als
   * hätte der ZWEITE Finger getippt; ausgelöst hat es der erste.
   *
   * Deshalb wird beim Aufsetzen nur noch vorgemerkt. Gewirkt wird beim
   * Loslassen, und nur, wenn `mehrfinger` nicht dazwischenkam. Genau dieses
   * Muster steht im Foto-Editor (`BildEditor.tsx`, `zugBeenden`) und ist dort
   * aus demselben Grund entstanden.
   *
   * `mehrfinger` hält bis alle Finger weg sind: Von zwei Fingern geht einer
   * zuerst hoch, und der zweite darf danach ebenso wenig tippen wie der
   * erste.
   */
  const tippKandidat = useRef<{ id: number; punkt: { x: number; y: number } } | null>(null);
  const mehrfinger = useRef(false);

  /**
   * Ob „Antippen mit Netz“ bereitsteht.
   *
   * Nur dann gibt es Minus-Tipps: Die Farbflutung kann kein Wegnehmen, und
   * ein Knopf, der nichts tut, ist schlimmer als keiner.
   */
  /**
   * Wieviel der Netz-Zusatz beim ersten Mal kostet – aus derselben Rechnung,
   * die auch in den Einstellungen steht, damit die beiden Zahlen nicht
   * auseinanderlaufen.
   */
  const netzMb = firstUseMb(engineInfo('tippen')).toLocaleString(gebiet());
  /**
   * Ob das Netz schon im Gerät liegt.
   *
   * Bewusst an `doc.tippMaske` abgelesen und nicht an den Modulvariablen von
   * `tippen.ts`: die setzt `releaseEngines()` beim Schliessen des Studios auf
   * null, und dann stünde beim nächsten Öffnen wieder „einmalig 30,3 MB“,
   * obwohl der Service Worker die Datei längst hat.
   */
  const netzBereit = doc.tippGruppen.length > 0;
  const dazuZahl = doc.keep.filter((punkt) => punkt.mode !== 'weg').length;
  const wegZahl = doc.keep.length - dazuZahl;
  /*
   * Wann „Ecken entfernen“ noch etwas tut.
   *
   * Der Renderer lässt es fallen, sobald es einen dazunehmenden
   * Flutungs-Tipp gibt (`flutPlus.length === 0 && doc.removeBg` in
   * render.ts) – dann sagen die Tipps, was bleibt, und die Ecken-Automatik
   * hat nichts mehr beizutragen. Der Knopf sperrte sich aber bei JEDEM Tipp
   * (auch bei einem Netztipp, auch bei einem wegnehmenden) und stand dabei
   * weiter auf „an“. Er behauptete damit eine Wirkung, die es nicht mehr gab.
   */
  const flutungAktiv = doc.keep.some(
    (punkt) => (punkt.quelle ?? 'flutung') === 'flutung' && punkt.mode !== 'weg',
  );
  const eckenWirkt = doc.removeBg && !flutungAktiv;

  /*
   * Warum „Hohe Qualität“ auf diesem Gerät nicht geht – oder `null`.
   *
   * Wird beim Öffnen geprüft, nicht erst beim Drücken. Vorher lud man 94 MB
   * und bekam danach die Absage; jetzt steht sie am Knopf, bevor irgendetwas
   * übertragen wird. Die Prüfung selbst lädt kein Modell und keine Laufzeit,
   * sie fragt nur die Grafikeinheit nach ihren Grenzen.
   */
  /*
   * Der Abbruch für den laufenden Modelllauf.
   *
   * „Hohe Qualität“ zieht beim ersten Mal 78 MB und rechnet danach auf der
   * Grafikeinheit. Wer versehentlich darauf tippt, sass bis eben fest: kein
   * Weg zurück, und auch das Schliessen half nicht – der Arbeiter samt Modell
   * lief weiter.
   */
  const abbruchRef = useRef<AbortController | null>(null);
  /** Wie weit der Lauf ist, 0…1 – oder `null`, solange es niemand weiss. */
  const [modellAnteil, setModellAnteil] = useState<number | null>(null);

  /*
   * Beim Schliessen wirklich aufräumen.
   *
   * `releaseEngines()` gab es seit je, und der Kommentar darüber behauptete
   * den Aufruf beim Schliessen des Studios – nur rief es niemand:
   * `grep -rn releaseEngines apps/web/src` fand die Definition und einen
   * Kommentar. Auf einem Telefon ist das der Unterschied zwischen „langsam“
   * und „die Seite ist weg“: Die Laufzeit belegt zweistellige Megabyte, das
   * grosse Modell dreistellige, und iOS beendet Seiten, die zu viel halten,
   * kommentarlos.
   */
  useEffect(() => {
    return () => {
      abbruchRef.current?.abort();
      void import('./engines/index.js').then((modul) => modul.releaseEngines());
    };
  }, []);

  const [grafikAus, setGrafikAus] = useState<{ grund: string; gemerkt: boolean } | null>(null);
  const grafikPruefen = useCallback(() => {
    let gilt = true;
    void import('./engines/ort-laufzeit.js')
      .then((modul) => modul.laufzeitEntscheiden())
      .then((laufzeit) => {
        if (!gilt) return;
        setGrafikAus(
          laufzeit.taugt
            ? null
            : { grund: laufzeit.grund ?? tr('Keine Grafikeinheit.'), gemerkt: !!laufzeit.gemerkt },
        );
      })
      .catch(() => {
        // Schlägt schon die Prüfung fehl, bleibt der Knopf bedienbar und die
        // Absage kommt wie bisher aus dem Verfahren selbst.
      });
    return () => {
      gilt = false;
    };
  }, []);
  useEffect(() => grafikPruefen(), [grafikPruefen]);

  const render = useCallback((fast: boolean) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderSticker(canvas, sourceRef.current, docRef.current, {
      fast,
      // Waehrend der Arbeit bleibt Abgewaehltes sichtbar und gekennzeichnet.
      auswahlZeigen: toolRef.current === 'teile',
      // Und beim Antippen bleibt das Weggenommene als grauer Schleier stehen –
      // sonst tippt man ins Leere (Punkt E).
      weggenommenesZeigen: toolRef.current === 'keep',
    });
  }, []);

  const schedule = useCallback(() => {
    if (frame.current != null) cancelAnimationFrame(frame.current);
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      render(busyGesture.current);
    });
  }, [render]);

  useEffect(() => {
    docRef.current = doc;
    sourceRef.current = source;
    schedule();
  }, [doc, source, schedule]);

  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);

  /*
   * Die Schriften holen, sobald das Studio aufgeht.
   *
   * Sonst zeigt die Fläche eine andere Schrift als der fertige Sticker: Man
   * rückt den Text nach der Ersatzschrift zurecht, und gespeichert wird die
   * richtige – die anders breit ist. Danach neu zeichnen.
   */
  useEffect(() => {
    let gilt = true;
    void alleSchriftenBereit().then(() => {
      if (gilt) schedule();
    });
    return () => {
      gilt = false;
    };
  }, [schedule]);

  useEffect(() => {
    toolRef.current = tool;
    // Neu zeichnen: Der Schleier haengt am Werkzeug, nicht am Dokument. Ohne
    // das erschiene er erst beim naechsten Tipp – also genau dann, wenn man
    // ihn nicht mehr braucht.
    schedule();
  }, [tool, schedule]);

  useEffect(() => {
    pinselRef.current = pinsel;
  }, [pinsel]);

  useEffect(() => {
    tippModusRef.current = tippModus;
  }, [tippModus]);

  useEffect(() => {
    mitNetzRef.current = mitNetz;
  }, [mitNetz]);

  useEffect(() => {
    tippRechnetRef.current = tippRechnet;
  }, [tippRechnet]);

  useEffect(() => {
    lupeRef.current = lupe;
  }, [lupe]);

  useEffect(() => {
    brushRef.current = brush;
  }, [brush]);

  useEffect(
    () => () => {
      if (frame.current != null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  // The editor owns the viewport – the page behind it must not scroll away.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  /* ---------- history ---------- */

  const push = useCallback((snapshot: StickerDoc) => {
    history.current = [...history.current, snapshot].slice(-HISTORY_MAX);
    setCanUndo(true);
    /*
     * Jede neue Handlung verwirft den Vor-Stapel.
     *
     * Sonst führte „zurück, etwas anderes tun, vor" in einen Zustand, den es
     * nie gegeben hat – zusammengesetzt aus zwei Ästen der Bearbeitung.
     */
    vorStapel.current = [];
    setCanRedo(false);
  }, []);

  /**
   * Saves the current document for undo. A label coalesces rapid changes of the
   * same kind (typing, dragging a slider) into a single step.
   */
  const commit = useCallback(
    (label?: string) => {
      const now = Date.now();
      if (label && lastCommit.current.label === label && now - lastCommit.current.at < 1500) {
        lastCommit.current = { label, at: now };
        return;
      }
      push(cloneDoc(docRef.current));
      lastCommit.current = { label: label ?? '', at: now };
    },
    [push],
  );

  /** Gestures only cost an undo step once they actually moved something. */
  const armGesture = useCallback(() => {
    pending.current = { doc: cloneDoc(docRef.current), used: false };
  }, []);

  const commitArmedGesture = useCallback(() => {
    const armed = pending.current;
    if (!armed || armed.used) return;
    armed.used = true;
    lastCommit.current = { label: '', at: 0 };
    push(armed.doc);
  }, [push]);

  const undo = useCallback(() => {
    const previous = history.current[history.current.length - 1];
    if (!previous) return;
    history.current = history.current.slice(0, -1);
    lastCommit.current = { label: '', at: 0 };
    setCanUndo(history.current.length > 0);
    // Der jetzige Stand wandert auf den Vor-Stapel, bevor er ersetzt wird.
    vorStapel.current = [...vorStapel.current, cloneDoc(docRef.current)].slice(-HISTORY_MAX);
    setCanRedo(true);
    setDoc(previous);
  }, []);

  /**
   * Wiederherstellen.
   *
   * Gab es im Studio nicht – nur `undo`. Wer einmal zu oft auf ↶ drückte,
   * hatte seine Arbeit verloren und musste sie nachbauen, im Zweifel samt
   * einem mehrsekündigen Modelllauf. Im Foto-Editor gibt es den Weg zurück
   * seit je; hier fehlte er.
   */
  const redo = useCallback(() => {
    const naechster = vorStapel.current[vorStapel.current.length - 1];
    if (!naechster) return;
    vorStapel.current = vorStapel.current.slice(0, -1);
    setCanRedo(vorStapel.current.length > 0);
    history.current = [...history.current, cloneDoc(docRef.current)].slice(-HISTORY_MAX);
    setCanUndo(true);
    lastCommit.current = { label: '', at: 0 };
    setDoc(naechster);
  }, []);

  const reset = useCallback(() => {
    commit();
    setDoc(createDoc());
    setTool('move');
    setLupe({ zoom: 1, x: STICKER_SIZE / 2, y: STICKER_SIZE / 2 });
  }, [commit]);

  /**
   * Ein Teil der Modell-Maske an- oder abwählen.
   *
   * Der Finger tippt auf die Sticker-Fläche, die Maske liegt im Quellbild –
   * dazwischen liegen Verschieben und Zoomen, also muss der Punkt
   * zurückgerechnet werden. Ohne das wählt man beim Gruppenfoto das falsche
   * Objekt, und zwar umso mehr, je weiter man hineingezoomt hat.
   */
  function teilUmschalten(punkt: { x: number; y: number }) {
    const quelle = sourceRef.current;
    const maske = docRef.current.autoMask;
    if (!quelle || quelle.kind !== 'image' || !maske?.teile) return;

    const imBild = toSourcePoint(punkt, quelle, docRef.current);
    const faktor = maske.width / quelle.width;
    const teil = teilAn(maske.teile, imBild.x * faktor, imBild.y * faktor);
    if (teil === 0) return;

    commit();
    setDoc((value) => {
      const dabei = value.maskParts.includes(teil);
      // Leer heisst „alles“. Das erste Antippen wählt also NUR das Getippte
      // aus, statt es aus einer gedachten Vollauswahl zu entfernen – sonst
      // täte der erste Fingertipp das Gegenteil dessen, was man erwartet.
      const naechste = dabei
        ? value.maskParts.filter((nummer) => nummer !== teil)
        : [...value.maskParts, teil];
      return { ...value, maskParts: naechste };
    });
  }

  /**
   * Ein Modell laufen lassen und seine Maske übernehmen.
   *
   * Alles rechnet im Gerät. Beim ersten Mal wird das Modell geladen – deshalb
   * der Hinweis im Knopf, wie gross das ist.
   */
  /** Die Vorlage je Quellbild – einmal gerechnet, dann gemerkt. */
  const vorlageHolen = useCallback((quelle: Extract<EditorSource, { kind: 'image' }>) => {
    const da = vorlageRef.current;
    if (da && da.bild === quelle.image) return da.vorlage;
    const vorlage = vorlageAus(quelle.image, quelle.width, quelle.height);
    vorlageRef.current = { bild: quelle.image, vorlage };
    return vorlage;
  }, []);

  /**
   * Ein Tipp auf das Bild.
   *
   * Ohne Netz ist das ein reiner Dokumentschritt: Punkt anhängen, die
   * Zeichenkette flutet beim nächsten Bild. Mit Netz kommt ein Lauf dazu, und
   * dessen Ergebnis wird mit dem vorhandenen VEREINIGT – je Tipp ein
   * Gegenstand. Das Netz versteht mehrere Punkte als Hinweise auf EIN Ding;
   * zwei getrennte Dinge in einem Lauf ergeben Matsch (nachgemessen: die
   * gemeinsame Maske deckte sich mit der Vereinigung der Einzelmasken nur zu
   * IoU 0,54).
   */
  const tippAnwenden = useCallback(
    async (punkt: { x: number; y: number }) => {
      const quelle = sourceRef.current;
      if (!quelle || quelle.kind !== 'image') return;

      /*
       * Läuft schon ein Netzlauf, wird DIESER Tipp nach Farbe gemacht.
       *
       * Vorher stand die Prüfung erst weiter unten, nach dem Ablegen des
       * Punktes: Der zweite Tipp wurde als `quelle: 'netz'` gemerkt, der Lauf
       * dann übersprungen – und weil `render.ts` Netzpunkte von der Flutung
       * ausnimmt, entstand für diese Gruppe nie eine Maske. Der Tipp war
       * spurlos weg, mitsamt seinem Rückgängig-Schritt. Genau das, was der
       * Kommentar unten verhindern wollte.
       */
      const netz = mitNetzRef.current && engineAvailable('tippen') && !tippRechnetRef.current;
      const dazu = tippModusRef.current !== 'weg';

      /*
       * Ein Minus-Tipp ist eine eigene Gruppe mit eigener Maske, nicht die
       * Berichtigung einer vorhandenen.
       *
       * Vorher hing er an der letzten Netzgruppe und wurde als SAMs negativer
       * Hinweis mitgeschickt. Zweierlei ging dabei schief: Das Ergebnis wurde
       * mit der alten Maske VEREINIGT, und eine Vereinigung kann nie kleiner
       * werden – der Tipp blieb wirkungslos. Und gegen ein Modellergebnis
       * konnte er von vornherein nichts ausrichten.
       *
       * Jetzt heisst ein Minus-Tipp schlicht: „finde, was hier liegt, und nimm
       * es weg“. Das Netz bekommt den Punkt deshalb als POSITIVEN Hinweis –
       * es soll den Gegenstand ja finden –, und die gefundene Maske wird am
       * Ende abgezogen. Damit wirkt er auch gegen „Person“ oder „Hohe
       * Qualität“, und die Bedingung „tippe zuerst mit Netz auf das, was
       * bleiben soll“ ist ersatzlos entfallen.
       */
      const gruppe = (gruppeRef.current += 1);

      // Der Punkt wandert ins Quellbild. Dort liegen auch die Masken, und nur
      // so überlebt er das Verschieben und Zoomen.
      const imBild = toSourcePoint(punkt, quelle, docRef.current);
      const seed = {
        x: imBild.x,
        y: imBild.y,
        mode: dazu ? ('dazu' as const) : ('weg' as const),
        gruppe,
        quelle: netz ? ('netz' as const) : ('flutung' as const),
      };

      commit();
      // Der Punkt wird SOFORT abgelegt, auch wenn das Netz noch rechnet. Ihn
      // wegzuwerfen wäre für den Anwender ein toter Knopf – und genau davon
      // hat diese App schon genug gehabt.
      setDoc((value) => ({ ...value, keep: [...value.keep, seed] }));
      if (!netz) return;

      // Der Merker wird SOFORT gesetzt, nicht erst vom Effekt nach dem
      // Zeichnen: Zwei Tipps im selben Bild sähen sonst beide ein freies Netz.
      tippRechnetRef.current = true;
      setTippRechnet(true);
      setModellFehler(null);
      try {
        const { image, faktor } = vorlageHolen(quelle);
        const roh = await runEngine('tippen', {
          image,
          // Immer als positiver Hinweis: Das Netz soll den Gegenstand FINDEN.
          // Ob er dazukommt oder wegfällt, entscheidet das Vorzeichen der
          // Gruppe, nicht der Hinweis an das Netz.
          seeds: [{ x: imBild.x * faktor, y: imBild.y * faktor, dazu: true }],
          fortschritt: (_anteil, text) => setModellStand(text),
        });

        setDoc((value) => {
          // Ist der Tipp inzwischen zurückgenommen worden (Rückgängig, „Letzten
          // Tipp zurück“), gehört das Ergebnis nirgendwohin. Es sonst
          // nachzuschieben liesse eine Fläche wieder auferstehen, die der
          // Anwender gerade entfernt hat – ein Sticker, der sich von selbst
          // ändert.
          if (!value.keep.some((p) => p.gruppe === gruppe)) return value;
          return {
            ...value,
            tippGruppen: [
              ...value.tippGruppen,
              {
                nummer: gruppe,
                vorzeichen: dazu ? ('dazu' as const) : ('weg' as const),
                width: image.width,
                height: image.height,
                alpha: roh,
              },
            ],
          };
        });
      } catch (error) {
        // Der Tipp bleibt stehen und wird von der Flutung gemacht – lieber ein
        // gröberer Ausschnitt als ein verschluckter Tipp.
        setDoc((value) => ({
          ...value,
          keep: value.keep.map((p) => (p.gruppe === gruppe ? { ...p, quelle: 'flutung' } : p)),
        }));
        setModellFehler(
          tr('Das Netz ging nicht ({wert}). Dieser Tipp wurde nach Farbe gemacht.', {
            wert: error instanceof Error ? error.message : tr('unbekannt'),
          }),
        );
      } finally {
        // Auch hier der Merker von Hand: Der Effekt, der ihn dem Zustand
        // nachführt, läuft erst nach dem nächsten Bild. Bis dahin hielte ein
        // Tipp das Netz noch für beschäftigt.
        tippRechnetRef.current = false;
        setTippRechnet(false);
        setModellStand(null);
      }
    },
    [commit, vorlageHolen],
  );

  // Der Zeiger-Behandler steht weiter unten und darf `tippAnwenden` nicht als
  // Abhaengigkeit tragen – sonst haengt an jedem Tipp ein neuer Behandler.
  const tippAnwendenRef = useRef(tippAnwenden);
  useEffect(() => {
    tippAnwendenRef.current = tippAnwenden;
  }, [tippAnwenden]);

  const modellAnwenden = useCallback(
    async (key: EngineKey) => {
      const quelle = sourceRef.current;
      if (!quelle || quelle.kind !== 'image') return;
      setRechnet(key);
      setModellFehler(null);
      setModellStand(null);
      // Ob der Lauf durchkam – die Messzeile darf sonst den Lauf davor
      // beschreiben.
      let gelungen = false;
      try {
        const { image } = vorlageHolen(quelle);

        /*
         * Den Modellen werden AUSDRÜCKLICH keine angetippten Punkte mehr
         * mitgegeben. Antippen ist jetzt unabhängig (Punkt C), und die
         * Übergabe war überdies eine Falle: `face.ts` versteht einen `seed`
         * als „nimm genau diesen einen Kopf“ – ein alter Tipp irgendwo im Bild
         * hätte „Gesicht“ also stillschweigend auf ein einziges Gesicht
         * verengt, sobald die Punkte nicht mehr zurückgesetzt werden.
         */
        const steuerung = new AbortController();
        abbruchRef.current?.abort();
        abbruchRef.current = steuerung;

        const roh = await runEngine(key, {
          image,
          // Der Anteil wurde bisher weggeworfen (`_anteil`), obwohl er
          // gerechnet wird. Bei 78 MB ist „wie lange noch“ die Frage, die
          // zählt – ein Text allein beantwortet sie nicht.
          fortschritt: (anteil, text) => {
            setModellStand(text);
            setModellAnteil(anteil > 0 ? anteil : null);
          },
          abbruch: steuerung.signal,
        });
        // Der Weichzeichner glättet die harte Treppe, die die kleineren Netze
        // an der Kante hinterlassen. Bei „Hohe Qualität“ ist er schädlich:
        // Dessen Maske kommt schon weich und aufgelöst heraus, und gemessen
        // frisst der 3×3-Kern dort rund ein Zehntel der Struktur – also einen
        // guten Teil dessen, wofür man die 110 MB überhaupt geladen hat.
        // `kanteWeichzeichnen` gibt bei Radius unter 1 unverändert zurück.
        const alpha = kanteWeichzeichnen(
          roh,
          image.width,
          image.height,
          key === 'birefnet' ? 0 : 1,
        );
        if (!maskeTraegt(alpha)) {
          throw new EngineError(
            tr(
              '„{label}“ hat nichts gefunden, was sich freistellen lässt. Versuche ein anderes Verfahren oder tippe das Motiv an.',
              { label: engineInfo(key).label },
            ),
            key,
          );
        }

        // Die Maske in antippbare Flaechen zerlegen. Erst damit wird aus
        // "alles oder nichts" ein Auswaehlen: Flasche antippen, dann die
        // Person dazu. Siehe engines/teile.ts.
        const teile = teileFinden(alpha, image.width, image.height);

        commit();
        setDoc((value) => ({
          ...value,
          autoMask: { engine: key, width: image.width, height: image.height, alpha, teile },
          // Leere Auswahl heisst „alles“ – wer nichts antippt, bekommt wie
          // bisher das ganze Ergebnis des Modells.
          maskParts: [],
          // `keep` und `removeBg` bleiben ausdrücklich STEHEN. Sie hier zu
          // leeren war die eigentliche Sperre gegen Punkt C und D – noch vor
          // der Reihenfolge in der Zeichenkette: Wer erst tippt und dann ein
          // Modell laufen lässt, verlor seine Tipps wortlos.
        }));
        // Gibt es mehr als eine Flaeche, ist Auswaehlen das Naheliegende –
        // aber nicht, wenn der Anwender gerade antippt. Ihm dabei das
        // Werkzeug unter der Hand wegzunehmen wäre das Gegenteil von
        // „Antippen ist unabhängig“.
        if (toolRef.current !== 'keep') setTool(teile.anzahl > 1 ? 'teile' : 'move');
        gelungen = true;
      } catch (error) {
        /*
         * Ein Abbruch ist kein Fehler.
         *
         * Wer selbst auf „Abbrechen“ gedrückt hat, weiss, was passiert ist;
         * ihm danach eine rote Zeile hinzustellen wäre eine Anschuldigung für
         * etwas, das er gewollt hat.
         */
        const abgebrochen =
          error instanceof AbbruchError ||
          (error instanceof DOMException && error.name === 'AbortError') ||
          (error instanceof EngineError && error.message === tr('Abgebrochen'));
        setModellFehler(
          abgebrochen
            ? null
            : error instanceof EngineError
              ? error.message
              : tr('Freistellen fehlgeschlagen: {errorMessage}', {
                  errorMessage: errorMessage(error, tr('Unbekannter Fehler')),
                }),
        );
      } finally {
        abbruchRef.current = null;
        setRechnet(null);
        setModellStand(null);
        setModellAnteil(null);
        // Nur „Hohe Qualität" misst – die anderen Verfahren rechnen ohnehin
        // in Sekundenbruchteilen, dort wäre die Zeile nur Rauschen. Und nur
        // ein gelungener Lauf: Nach einem Abbruch beschriebe die Zeile den
        // Lauf davor.
        setMessung(key === 'birefnet' && gelungen ? letzteMessung() : null);
      }
    },
    [commit],
  );

  /* ---------- source ---------- */

  /**
   * `bewegt` schaltet die Kontur ab – und das ist kein Beiwerk.
   *
   * Ab Werk steht `outline: true`. Für ein Standbild ist das der richtige
   * Anfang; für ein bewegtes Bild hiesse es, dass der einzige Weg, auf dem
   * die Bewegung überlebt, von vornherein versperrt ist – jede Kontur zwingt
   * auf die Leinwand, und die nimmt ein Teilbild. Wer ein bewegtes Bild
   * einlädt, will zuallererst, dass es sich weiter bewegt; die Kontur kann er
   * danach einschalten und bekommt dann gesagt, was ihn das kostet.
   */
  /**
   * Eine neue Quelle setzen – und mit ihr ALLES, was an der alten hing.
   *
   * `bewegt` ist nicht bloss ein Merker fürs Aussehen: Ist er wahr und wird
   * danach nichts bearbeitet, reicht `openSave` die ORIGINALDATEI aus
   * `bewegteQuelle` durch, damit ein bewegtes GIF bewegt bleibt.
   *
   * Genau daraus entstand ein Fehler, den man nicht kommen sieht: Wer erst
   * ein GIF wählte und dann ein Emoji, bekam ein frisches Dokument, das
   * `bewegtUnveraendert` erfüllt – aber `bewegteQuelle` stand noch auf dem
   * GIF. Gespeichert wurde dann das GIF statt des Emoji. Deshalb räumt
   * `applySource` die bewegte Quelle jetzt selbst weg; wer eine hat, gibt sie
   * hier mit. Zwei Zustände, die zusammengehören, werden an einer Stelle
   * gesetzt – sonst vergisst es der nächste Aufrufer wieder.
   */
  function applySource(
    next: EditorSource | null,
    bewegteDatei: { datei: Blob; format: 'gif' | 'webp'; bilder: number | null } | null = null,
  ) {
    const bewegt = bewegteDatei !== null;
    // Ein laufender Modelllauf gehört zum ALTEN Bild. Ohne Abbruch landete
    // seine Maske (samt Breite und Höhe des alten Bildes) im frischen
    // Dokument und läge verzerrt über dem neuen Motiv. `runEngine` prüft den
    // Abbruch nach dem Lauf und verwirft das Ergebnis dann still.
    abbruchRef.current?.abort();
    setBewegteQuelle(bewegteDatei);
    history.current = [];
    vorStapel.current = [];
    setCanRedo(false);
    lastCommit.current = { label: '', at: 0 };
    setCanUndo(false);
    setSource(next);
    /*
     * Was am BILD hängt, geht; was am STICKER hängt, bleibt.
     *
     * Freistellung, Tipps und Striche beziehen sich auf das alte Motiv und
     * wären auf einem neuen sinnlos – die müssen weg. Form, Kontur und die
     * Fläche dahinter sind dagegen Entscheidungen über den fertigen Sticker,
     * nicht über das Bild darin. Sie mitzulöschen hiess: Wer erst „Sprechblase"
     * wählte und dann sein Foto aussuchte, stand wieder beim Quadrat, ohne
     * dass ihm jemand gesagt hätte, warum.
     */
    setDoc((alt) =>
      bewegt
        ? { ...createDoc(), outline: false }
        : {
            ...createDoc(),
            shape: alt.shape,
            formFuellung: alt.formFuellung,
            outline: alt.outline,
            outlineWidth: alt.outlineWidth,
          },
    );
    setTool('move');
    setLupe({ zoom: 1, x: STICKER_SIZE / 2, y: STICKER_SIZE / 2 });
    // Die Messzeile gehört zum Lauf auf dem alten Bild. Bliebe sie stehen,
    // beschriebe sie unter einem neuen Motiv eine Rechnung, die es für dieses
    // Motiv nie gegeben hat.
    setMessung(null);
  }

  /**
   * Steckt schon Arbeit im Sticker?
   *
   * Gemeint ist, was der Anwender getan hat – nicht, was ohnehin dasteht.
   * Verschieben und Zoomen zählen deshalb nicht: Wer sein Bild zurechtrückt
   * und sich dann anders entscheidet, soll nicht gefragt werden.
   */
  function hatArbeit(): boolean {
    if (!sourceRef.current) return false;
    const stand = docRef.current;
    return (
      stand.strokes.length > 0 ||
      stand.keep.length > 0 ||
      stand.tippGruppen.length > 0 ||
      stand.autoMask != null ||
      stand.texte.some((text) => text.value.trim().length > 0)
    );
  }

  /*
   * Die Quelle wechseln – mit Rückfrage, wenn dabei Arbeit verloren geht.
   *
   * `applySource` leert `history.current`, setzt `canUndo` auf false und legt
   * ein frisches Dokument an. Ein Tipp auf ein Emoji oder auf „🅣 Text“ warf
   * damit die gesamte Freistellung, alle Striche und alle Schriftzüge weg –
   * ohne Frage und ohne Weg zurück, denn der Rückgängig-Verlauf ging mit.
   * Auf einem Telefon liegen diese Knöpfe zudem dicht an den Reitern.
   */
  /** Ob gerade eine Rückfrage vor dem Verwerfen läuft. */
  const [schliessFrage, setSchliessFrage] = useState(false);

  /**
   * Ob im Dokument Arbeit steckt, die beim Schliessen verloren ginge.
   *
   * Ein leeres Studio darf ohne Rückfrage zugehen – eine Frage, auf die es nur
   * eine sinnvolle Antwort gibt, ist keine Frage, sondern eine Hürde.
   */
  const gibtEsArbeit = useCallback(() => {
    const d = docRef.current;
    return Boolean(
      sourceRef.current ||
      d.autoMask ||
      d.tippGruppen.length > 0 ||
      d.keep.length > 0 ||
      d.strokes.length > 0 ||
      d.texte.length > 0,
    );
  }, []);

  const schliessenVersuchen = useCallback(() => {
    if (!gibtEsArbeit()) {
      onClose();
      return;
    }
    setSchliessFrage(true);
  }, [gibtEsArbeit, onClose]);

  /*
   * Die Zurück-Geste schliesst das Studio, nicht die App.
   *
   * Vorher lag hier nichts: `StickerPickerSheet` rendert das Studio ANSTELLE
   * des Blattes, und das Blatt meldet beim Verschwinden seinen Verlaufseintrag
   * ab – `StickerLibraryScreen` legte gar keinen an. Wer auf einem Telefon
   * von rechts wischte, flog aus der App heraus, mitsamt seiner Arbeit.
   *
   * `dialogAnmelden` ruft den Schliesser, und der fragt erst nach.
   */
  useDialogAnmeldung(true, schliessenVersuchen);

  const [quellWechsel, setQuellWechsel] = useState<{
    quelle: EditorSource;
    reiter: Tab;
    bewegteDatei: { datei: Blob; format: 'gif' | 'webp'; bilder: number | null } | null;
  } | null>(null);

  function quelleWechseln(
    quelle: EditorSource,
    reiter: Tab,
    bewegteDatei: { datei: Blob; format: 'gif' | 'webp'; bilder: number | null } | null = null,
  ) {
    if (hatArbeit()) {
      setQuellWechsel({ quelle, reiter, bewegteDatei });
      return;
    }
    applySource(quelle, bewegteDatei);
    setTab(reiter);
  }

  /**
   * Ein mitgegebenes Bild uebernehmen – einmal, nicht bei jedem Rendern.
   *
   * Die Kennung im Abhaengigkeitsfeld ist bewusst das Blob selbst: Bekommt
   * das Studio spaeter ein anderes Bild, faengt es damit neu an; bekommt es
   * dasselbe nochmal, passiert nichts. Ein `useState`-Wechsel darf die Arbeit
   * des Anwenders nicht wegwerfen.
   */
  useEffect(() => {
    if (!startBild) return;
    let abgebrochen = false;
    setBusy(true);
    loadImageFromBlob(startBild)
      .then((image) => {
        if (abgebrochen) return;
        applySource({
          kind: 'image',
          image,
          width: image.naturalWidth,
          height: image.naturalHeight,
        });
        setTab('move');
      })
      .catch((error: unknown) => {
        if (!abgebrochen)
          toast(errorMessage(error, tr('Das Bild konnte nicht geladen werden')), 'error');
      })
      .finally(() => {
        if (!abgebrochen) setBusy(false);
      });
    return () => {
      abgebrochen = true;
    };
    // applySource haengt an nichts, was sich aendert; das Bild ist der Ausloeser.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startBild]);

  async function pickImage(event: ChangeEvent<HTMLInputElement>) {
    const dateien = Array.from(event.target.files ?? []);
    event.target.value = '';
    const file = dateien[0];
    if (!file) return;
    // Der Rest wartet – abgearbeitet wird nach jedem gespeicherten Sticker.
    setWarteschlange(dateien.slice(1));
    setBusy(true);
    try {
      const image = await loadImageFromBlob(file);
      const lage = await bildlage(file);
      quelleWechseln(
        {
          kind: 'image',
          image,
          width: image.naturalWidth,
          height: image.naturalHeight,
        },
        lage.bewegt ? 'source' : 'move',
        lage.bewegt ? { datei: file, format: lage.format, bilder: lage.bilder } : null,
      );
    } catch (error) {
      toast(errorMessage(error, tr('Das Bild konnte nicht geladen werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  function videoWaehlen(event: ChangeEvent<HTMLInputElement>) {
    const datei = event.target.files?.[0];
    // Leeren, damit DIESELBE Datei ein zweites Mal gewählt werden kann – ohne
    // das feuert `change` beim zweiten Anlauf nicht.
    event.target.value = '';
    if (datei) setVideoQuelle(datei);
  }

  /**
   * Ein GIF aus dem Video-Blatt als Quelle nehmen.
   *
   * Von hier an ist es dieselbe Sache wie ein GIF aus der Galerie: `bildlage`
   * liest am Dateikopf, dass es sich bewegt, und `bewegteQuelle` sorgt dafür,
   * dass es das am Ende auch bleibt. Gelandet wird im Reiter „Quelle“ und
   * nicht in „Bewegen“, weil dort der Satz steht, was mit bewegten Bildern
   * geht und was nicht.
   */
  async function videoGifUebernehmen(blob: Blob) {
    setVideoQuelle(null);
    setBusy(true);
    try {
      const datei = new File([blob], 'aus-video.gif', { type: 'image/gif' });
      const image = await loadImageFromBlob(datei);
      const lage = await bildlage(datei);
      quelleWechseln(
        { kind: 'image', image, width: image.naturalWidth, height: image.naturalHeight },
        'source',
        lage.bewegt ? { datei, format: lage.format, bilder: lage.bilder } : null,
      );
    } catch (error) {
      toast(errorMessage(error, tr('Das GIF konnte nicht übernommen werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Das nächste Bild aus der Warteschlange laden.
   *
   * Ohne Rückfrage: Der vorige Sticker ist gespeichert, es gibt nichts mehr
   * zu verlieren. `applySource` räumt den Verlauf ohnehin ab.
   */
  async function naechstesBild(datei: File, verbleibend: number) {
    setBusy(true);
    try {
      const image = await loadImageFromBlob(datei);
      const lage = await bildlage(datei);
      applySource(
        { kind: 'image', image, width: image.naturalWidth, height: image.naturalHeight },
        lage.bewegt ? { datei, format: lage.format, bilder: lage.bilder } : null,
      );
      setTab(lage.bewegt ? 'source' : 'move');
      toast(
        verbleibend > 0
          ? tr('Gespeichert. Noch {verbleibend} Bilder in der Reihe.', {
              verbleibend: verbleibend + 1,
            })
          : tr('Gespeichert. Das ist das letzte Bild.'),
        'success',
      );
    } catch (error) {
      toast(errorMessage(error, tr('Das nächste Bild konnte nicht geladen werden')), 'error');
      setWarteschlange([]);
    } finally {
      setBusy(false);
    }
  }

  function chooseEmoji(value: string) {
    const emoji = firstEmoji(value);
    if (!emoji) return;
    quelleWechseln({ kind: 'emoji', emoji }, 'text');
  }

  /* ---------- Lupe ---------- */

  const lupeSetzen = useCallback((next: { zoom: number; x: number; y: number }) => {
    setLupe(lupeGrenzen(next, MAX_LUPE));
  }, []);

  /**
   * Was die Lupe mit dem Bild macht: erst vergroessern, dann den gewaehlten
   * Punkt in die Mitte schieben. In CSS wirkt die rechte Angabe zuerst,
   * deshalb steht `scale` hinten.
   */
  const lupeStil =
    lupe.zoom === 1
      ? undefined
      : {
          transformOrigin: '0 0',
          transform: `translate(${(0.5 - (lupe.zoom * lupe.x) / STICKER_SIZE) * 100}%, ${
            (0.5 - (lupe.zoom * lupe.y) / STICKER_SIZE) * 100
          }%) scale(${lupe.zoom})`,
          // Ab einer gewissen Vergroesserung sieht man ohnehin einzelne
          // Bildpunkte. Scharfe Kanten helfen dabei, weichgezeichneter Brei
          // nicht.
          imageRendering: lupe.zoom >= 4 ? ('pixelated' as const) : undefined,
        };

  /* ---------- canvas gestures ---------- */

  function canvasPoint(clientX: number, clientY: number): { x: number; y: number } {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const factor = STICKER_SIZE / (rect.width || 1);
    return { x: (clientX - rect.left) * factor, y: (clientY - rect.top) * factor };
  }

  /**
   * Welcher Schriftzug liegt unter diesem Punkt?
   *
   * Von hinten nach vorn: Was zuletzt gezeichnet wurde, liegt oben und wird
   * zuerst getroffen. Andersherum bekäme man beim Übereinanderliegen immer
   * den untersten zu fassen – und der obere liesse sich nie mehr anfassen.
   */
  function textUnter(punkt: { x: number; y: number }): StickerText | null {
    if (!messRef.current) {
      messRef.current = document.createElement('canvas').getContext('2d');
    }
    const ctx = messRef.current;
    if (!ctx) return null;
    const liste = docRef.current.texte;
    for (let i = liste.length - 1; i >= 0; i -= 1) {
      if (trifftText(ctx, liste[i], punkt, STICKER_SIZE)) return liste[i];
    }
    return null;
  }

  function midpoint(): { x: number; y: number; distance: number } {
    const list = [...pointers.current.values()];
    const a = list[0];
    const b = list[1];
    if (!a || !b) return { x: 0, y: 0, distance: 0 };
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  /**
   * Der Winkel zwischen den Fingern, in Grad.
   *
   * In Bildschirmkoordinaten und nicht in Sticker-Koordinaten: Beide sind hier
   * gleichmässig skaliert, der Winkel ist also derselbe – aber die
   * Bildschirmwerte ändern sich nicht, wenn das Bild sich unter den Fingern
   * dreht. Genau das wollte man beim Drehen nicht.
   */
  function clientWinkel(): number {
    const list = [...pointers.current.values()];
    const a = list[0];
    const b = list[1];
    if (!a || !b) return 0;
    return (Math.atan2(b.cy - a.cy, b.cx - a.cx) * 180) / Math.PI;
  }

  /** Der Fingerabstand auf dem Bildschirm – unabhaengig von der Lupe. */
  function clientDistance(): number {
    const list = [...pointers.current.values()];
    const a = list[0];
    const b = list[1];
    if (!a || !b) return 1;
    return Math.hypot(a.cx - b.cx, a.cy - b.cy) || 1;
  }

  /**
   * Das Motiv umsetzen – und die Schriftzüge daran festhalten.
   *
   * EINE Stelle für alle Wege, auf denen sich Massstab, Versatz oder Drehung
   * ändern: zwei Finger, Schieben mit einem Finger, Mausrad, Zoomregler,
   * Drehregler und die Viertelknöpfe. Ohne diese Bündelung müsste jeder Weg
   * selbst daran denken, und der nächste, der dazukommt, vergisst es.
   *
   * Die Regel dahinter in einem Satz: Ein Schriftzug ist am BILD befestigt,
   * nicht an der Fläche. Wer eine Sprechblase neben einen Kopf setzt und
   * danach den Ausschnitt zurechtrückt, findet sie neben dem Kopf wieder.
   */
  function motivSetzen(
    rechnen: (
      value: StickerDoc,
    ) => Partial<Pick<StickerDoc, 'scale' | 'offsetX' | 'offsetY' | 'drehung'>>,
  ) {
    setDoc((value) => {
      const neu = { ...value, ...rechnen(value) };
      return { ...neu, texte: texteMitbewegen(value.texte, value, neu) };
    });
  }

  function beginPinch() {
    const mid = midpoint();
    const current = docRef.current;
    gesture.current = {
      mode: 'pinch',
      startX: mid.x,
      startY: mid.y,
      startOffsetX: current.offsetX,
      startOffsetY: current.offsetY,
      startDistance: mid.distance || 1,
      startScale: current.scale,
      startWinkel: clientWinkel(),
      startDrehung: current.drehung,
    };
  }

  function onPointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    const point = canvasPoint(event.clientX, event.clientY);
    pointers.current.set(event.pointerId, { ...point, cx: event.clientX, cy: event.clientY });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is a nice-to-have */
    }

    /*
     * Im Textreiter gehört ein Druck auf einen Schriftzug diesem Schriftzug –
     * und zwar VOR allem anderen.
     *
     * Vor der Quellbild-Sperre, weil ein Schriftzug keins braucht: Ein
     * Sticker, der nur aus Text besteht, ist ausdrücklich vorgesehen
     * (`isEmptyDoc` lässt ihn zu), und für ihn war diese ganze Fläche bisher
     * tot. Der Text erschien, liess sich aber nicht anfassen.
     *
     * Und vor der Lupe und dem Verschieben des Motivs, weil derselbe Zug
     * sonst das Bild darunter verschöbe – der Text bliebe, wo er war.
     */
    if (tabRef.current === 'text' && pointers.current.size === 1) {
      const treffer = textUnter(point);
      if (treffer) {
        armGesture();
        commitArmedGesture();
        setAktiverText(treffer.id);
        textZug.current = {
          id: treffer.id,
          startX: point.x,
          startY: point.y,
          x0: treffer.x,
          y0: treffer.y,
        };
        gesture.current = { ...gesture.current, mode: 'none' };
        busyGesture.current = true;
        return;
      }
    }

    if (!source) return;
    busyGesture.current = true;
    if (pointers.current.size >= 2) {
      // Der zweite Finger nimmt den vorgemerkten Tipp des ersten zurück,
      // bevor er wirken konnte – und sperrt für den Rest der Geste.
      mehrfinger.current = true;
      tippKandidat.current = null;
      // Ueber 1x gehoeren beide Finger der Lupe: Wer eine Kontur bearbeitet,
      // will sich naeher heranholen und nicht den Bildausschnitt umbauen. Die
      // Lupe aendert am Sticker nichts, also gibt es dafuer auch nichts
      // rueckgaengig zu machen.
      if (lupeRef.current.zoom > 1) {
        beginLupenPinch();
        return;
      }
      armGesture();
      beginPinch();
      return;
    }

    const current = docRef.current;
    if (toolRef.current === 'teile' || toolRef.current === 'keep') {
      /*
       * Nur vormerken, nicht wirken – siehe `tippKandidat`.
       *
       * Auch der Rückgängig-Schritt entsteht erst beim Loslassen (in
       * `teilUmschalten`/`tippAnwenden`): Ein Schritt für einen Tipp, der nie
       * stattfindet, führt beim Drücken auf ↺ ins Leere.
       */
      gesture.current = { ...gesture.current, mode: 'none' };
      tippKandidat.current = mehrfinger.current ? null : { id: event.pointerId, punkt: point };
      return;
    }
    if (toolRef.current === 'erase') {
      armGesture();
      commitArmedGesture();
      gesture.current = { ...gesture.current, mode: 'erase' };
      // Striche liegen im QUELLBILD, damit sie am Motiv kleben statt an der
      // Fläche – wer radiert und danach zoomt, soll seine Löcher dort
      // wiederfinden, wo das Motiv sie hat. Auch die Breite zählt in
      // Quellpunkten; beim Zeichnen geht sie durch dieselbe Abbildung.
      const q = sourceRef.current;
      if (!q || q.kind !== 'image') return;
      const start = toSourcePoint(point, q, docRef.current);
      const breite = (brushRef.current * (q.width / STICKER_SIZE)) / docRef.current.scale;
      setDoc((value) => ({
        ...value,
        strokes: [
          ...value.strokes,
          { size: breite, points: [start.x, start.y], mode: pinselRef.current },
        ],
      }));
      return;
    }

    if (lupeRef.current.zoom > 1) {
      // Verschieben heisst hier: den Ausschnitt unter der Lupe bewegen.
      const canvas = canvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      lupenZug.current = {
        clientX: event.clientX,
        clientY: event.clientY,
        x: lupeRef.current.x,
        y: lupeRef.current.y,
        faktor: STICKER_SIZE / (rect?.width || 1),
        distanz: 1,
        zoom: lupeRef.current.zoom,
      };
      gesture.current = { ...gesture.current, mode: 'lupe' };
      return;
    }

    armGesture();
    gesture.current = {
      mode: 'pan',
      startX: point.x,
      startY: point.y,
      startOffsetX: current.offsetX,
      startOffsetY: current.offsetY,
      startDistance: 0,
      startScale: current.scale,
      startWinkel: 0,
      startDrehung: current.drehung,
    };
  }

  /** Zwei Finger auf der Lupe: naeher heran oder wieder heraus. */
  function beginLupenPinch() {
    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    lupenZug.current = {
      clientX: 0,
      clientY: 0,
      x: lupeRef.current.x,
      y: lupeRef.current.y,
      faktor: STICKER_SIZE / (rect?.width || 1),
      distanz: clientDistance(),
      zoom: lupeRef.current.zoom,
    };
    gesture.current = { ...gesture.current, mode: 'lupenpinch' };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const point = canvasPoint(event.clientX, event.clientY);

    const zug = textZug.current;
    if (zug) {
      pointers.current.set(event.pointerId, { ...point, cx: event.clientX, cy: event.clientY });
      // In Anteilen rechnen und am Rand klemmen: Ein Schriftzug, den man aus
      // der Fläche hinausziehen kann, ist danach nicht wiederzufinden.
      const dx = (point.x - zug.startX) / STICKER_SIZE;
      const dy = (point.y - zug.startY) / STICKER_SIZE;
      const x = Math.min(1, Math.max(0, zug.x0 + dx));
      const y = Math.min(1, Math.max(0, zug.y0 + dy));
      setDoc((value) => ({
        ...value,
        texte: value.texte.map((text) => (text.id === zug.id ? { ...text, x, y } : text)),
      }));
      return;
    }
    pointers.current.set(event.pointerId, { ...point, cx: event.clientX, cy: event.clientY });

    /*
     * Ein Wischer ist kein Tipp.
     *
     * Ohne diese Zeilen würde auch ein Zug über die Fläche beim Loslassen
     * freistellen – und zwar an der Stelle, an der der Finger AUFGESETZT hat,
     * nicht dort, wo er hochgeht. Der Totgang ist grosszügig: Ein Finger
     * wackelt beim Tippen, und ein Tipp, der nur bei ruhiger Hand wirkt, ist
     * auf einem Telefon kein Werkzeug.
     */
    const kandidat = tippKandidat.current;
    if (kandidat && kandidat.id === event.pointerId) {
      const weg = Math.hypot(point.x - kandidat.punkt.x, point.y - kandidat.punkt.y);
      if (weg > TIPP_WACKEL) tippKandidat.current = null;
    }

    const state = gesture.current;

    if (state.mode === 'pinch' && pointers.current.size >= 2) {
      commitArmedGesture();
      const mid = midpoint();
      /*
       * Zwei Finger machen jetzt dreierlei: zoomen, schieben und drehen.
       *
       * Der Totgang ist kein Schönheitsfehler, sondern nötig: Beim Zusammen-
       * ziehen zweier Finger dreht sich die Verbindungslinie fast immer um
       * ein paar Grad mit. Ohne ihn stünde nach jedem Zoomen ein leicht
       * schiefes Bild da. Abgezogen wird er auch – sonst spränge das Bild in
       * dem Moment, in dem er überschritten wird.
       */
      const roh = normGrad(clientWinkel() - state.startWinkel);
      const ueber = Math.abs(roh) <= DREH_TOTGANG ? 0 : roh - Math.sign(roh) * DREH_TOTGANG;
      const ziel = rasten(normGrad(state.startDrehung + ueber));
      motivSetzen(() =>
        zweiFingerZug(
          {
            mitte: { x: state.startX, y: state.startY },
            offsetX: state.startOffsetX,
            offsetY: state.startOffsetY,
            scale: state.startScale,
            drehung: state.startDrehung,
          },
          {
            mitte: { x: mid.x, y: mid.y },
            verhaeltnis: (mid.distance || 1) / state.startDistance,
            deltaGrad: ziel - state.startDrehung,
          },
        ),
      );
      return;
    }

    if (state.mode === 'lupe') {
      const zug = lupenZug.current;
      lupeSetzen({
        zoom: zug.zoom,
        x: zug.x - (event.clientX - zug.clientX) * zug.faktor,
        y: zug.y - (event.clientY - zug.clientY) * zug.faktor,
      });
      return;
    }

    if (state.mode === 'lupenpinch' && pointers.current.size >= 2) {
      const zug = lupenZug.current;
      lupeSetzen({ zoom: (zug.zoom * clientDistance()) / zug.distanz, x: zug.x, y: zug.y });
      return;
    }

    if (state.mode === 'pan') {
      commitArmedGesture();
      motivSetzen(() => ({
        offsetX: state.startOffsetX + (point.x - state.startX),
        offsetY: state.startOffsetY + (point.y - state.startY),
      }));
      return;
    }

    if (state.mode === 'erase') {
      const q = sourceRef.current;
      if (!q || q.kind !== 'image') return;
      // Ebenfalls im Quellbild – sonst läge der Anfang eines Striches am
      // Motiv und sein Verlauf an der Fläche.
      const imBild = toSourcePoint(point, q, docRef.current);
      setDoc((value) => {
        const strokes = value.strokes.slice();
        const last = strokes[strokes.length - 1];
        if (!last) return value;
        strokes[strokes.length - 1] = {
          ...last,
          points: [...last.points, imBild.x, imBild.y],
        };
        return { ...value, strokes };
      });
    }
  }

  function endPointer(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!pointers.current.delete(event.pointerId)) return;
    // Ein Textzug endet mit dem Finger, der ihn begonnen hat. Bliebe er
    // stehen, verschöbe der nächste Druck irgendwo auf der Fläche denselben
    // Schriftzug weiter.
    textZug.current = null;

    /*
     * Jetzt erst wirkt der Tipp – und nur unter drei Bedingungen.
     *
     * Es muss DIESER Finger sein, der ihn vorgemerkt hat; es darf nie ein
     * zweiter dazugekommen sein; und es muss ein Loslassen sein, kein
     * Abbruch. Ein `pointercancel` kommt, wenn das System den Finger
     * übernimmt – eine Wischgeste, ein Anruf. Daraus eine Freistellung zu
     * machen, wäre dasselbe wie der Fehler, den diese Zeilen beheben.
     */
    const kandidat = tippKandidat.current;
    if (kandidat && kandidat.id === event.pointerId) {
      tippKandidat.current = null;
      if (!mehrfinger.current && pointers.current.size === 0 && event.type !== 'pointercancel') {
        // Kein `armGesture`/`commitArmedGesture` hier: `teilUmschalten` und
        // `tippAnwenden` legen ihren Rückgängig-Schritt selbst an – und nur,
        // wenn sie wirklich etwas ändern. Mit beidem entstanden je Tipp zwei
        // gleiche Schritte, und das erste ↶ tat sichtbar nichts.
        if (toolRef.current === 'teile') teilUmschalten(kandidat.punkt);
        else if (toolRef.current === 'keep') void tippAnwendenRef.current?.(kandidat.punkt);
      }
    }

    if (pointers.current.size >= 2) {
      if (lupeRef.current.zoom > 1) beginLupenPinch();
      else beginPinch();
      return;
    }
    if (pointers.current.size === 1 && gesture.current.mode === 'lupenpinch') {
      gesture.current = { ...gesture.current, mode: 'none' };
      return;
    }
    if (pointers.current.size === 1 && gesture.current.mode === 'pinch') {
      const remaining = [...pointers.current.values()][0];
      const current = docRef.current;
      gesture.current = {
        /*
         * Der übrig gebliebene Finger schiebt – ausser bei den Werkzeugen,
         * die mit einem Finger etwas ganz anderes tun.
         *
         * „Antippen" und „Teile antippen" verschieben mit einem Finger nie
         * (siehe `onPointerDown`); nach dem Abheben des zweiten Fingers taten
         * sie es plötzlich doch, und das Motiv rutschte beim Loslassen einer
         * Zoomgeste ein Stück weg.
         */
        mode:
          toolRef.current === 'erase' || toolRef.current === 'keep' || toolRef.current === 'teile'
            ? 'none'
            : 'pan',
        startX: remaining.x,
        startY: remaining.y,
        startOffsetX: current.offsetX,
        startOffsetY: current.offsetY,
        startDistance: 0,
        startScale: current.scale,
        startWinkel: 0,
        startDrehung: current.drehung,
      };
      return;
    }
    if (pointers.current.size === 0) {
      gesture.current = { ...gesture.current, mode: 'none' };
      pending.current = null;
      mehrfinger.current = false;
      tippKandidat.current = null;
      busyGesture.current = false;
      lastCommit.current = { label: '', at: 0 };
      schedule();
    }
  }

  // Wheel zoom needs a non-passive listener, otherwise Chrome scrolls the page.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!sourceRef.current) return;
      event.preventDefault();
      if (lupeRef.current.zoom > 1) {
        const aktuell = lupeRef.current;
        lupeSetzen({
          ...aktuell,
          zoom: aktuell.zoom * (event.deltaY < 0 ? 1.12 : 1 / 1.12),
        });
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const factor = STICKER_SIZE / (rect.width || 1);
      const anchorX = (event.clientX - rect.left) * factor;
      const anchorY = (event.clientY - rect.top) * factor;
      const current = docRef.current;
      const next = clamp(
        current.scale * (event.deltaY < 0 ? 1.08 : 1 / 1.08),
        MIN_SCALE,
        MAX_SCALE,
      );
      const ratio = next / current.scale;
      const centre = STICKER_SIZE / 2;
      commit('wheel');
      motivSetzen((value) => ({
        scale: next,
        offsetX: anchorX - centre - (anchorX - centre - value.offsetX) * ratio,
        offsetY: anchorY - centre - (anchorY - centre - value.offsetY) * ratio,
      }));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [commit, lupeSetzen]);

  /** Slider zoom keeps the canvas centre fixed, so the offset scales with it. */
  function setZoom(next: number) {
    commit('zoom');
    motivSetzen((value) => {
      const ratio = next / value.scale;
      return {
        scale: next,
        offsetX: value.offsetX * ratio,
        offsetY: value.offsetY * ratio,
      };
    });
  }

  /**
   * Dreht das Bild um seine Mitte.
   *
   * `sofort` heisst „das war ein Knopfdruck“ und legt einen eigenen
   * Rückgängig-Schritt an. Der Regler bündelt stattdessen, sonst stünden nach
   * einmal Ziehen fünfzig Schritte im Verlauf und alles davor wäre fort.
   *
   * Das Zurechtrücken des Winkels steht NUR hier – die Knöpfe geben roh
   * `drehung ± 90` weiter. Dreimal nach rechts sind sonst 270°, und der
   * Regler reicht nur bis 180: Er stünde am Anschlag, während das Bild eine
   * Vierteldrehung weiter ist.
   */
  function drehungSetzen(grad: number, sofort = false) {
    commit(sofort ? undefined : 'drehen');
    motivSetzen(() => ({ drehung: rasten(grad) }));
  }

  function chooseShape(shape: ShapeKind) {
    commit();
    setDoc((value) => ({
      ...value,
      shape,
      /*
       * „Sprechblase“ bekommt ihren Körper gleich mit.
       *
       * Ohne Füllung schneidet eine Form nur weg, was ausserhalb liegt – bei
       * einem freigestellten Motiv also nichts, und der Knopf tat sichtbar
       * gar nichts. Eine Blase ohne Körper ist ausserdem keine: Was jeder
       * Messenger zeichnet, ist die Fläche mit dem Zipfel, und das Motiv
       * liegt darin.
       *
       * Nur beim Wechsel gesetzt, nicht erzwungen: Wer die Füllung danach
       * abschaltet oder umfärbt, behält das.
       */
      formFuellung:
        shape === 'bubble' && value.shape !== 'bubble'
          ? FORM_FUELLUNG_VORGABE
          : shape === 'square' || shape === 'free'
            ? null
            : value.formFuellung,
    }));
    setPinsel('weg');
    setTool(shape === 'free' ? 'erase' : 'move');
  }

  function textHinzufuegen() {
    commit();
    const id = `t${Date.now().toString(36)}${Math.round(Math.random() * 1e6).toString(36)}`;
    /*
     * Neue Schriftzüge stapeln sich nicht übereinander.
     *
     * Der erste sitzt oben, der zweite unten, jeder weitere versetzt in der
     * Mitte. Läge jeder an derselben Stelle, sähe man nach dem zweiten
     * „Text hinzufügen“ nur einen – und suchte den anderen darunter.
     */
    setDoc((value) => {
      const n = value.texte.length;
      const y = n === 0 ? 0.14 : n === 1 ? 0.86 : 0.5 + (n % 2 === 0 ? -1 : 1) * 0.08 * (n - 1);
      const neuer: StickerText = {
        id,
        value: '',
        x: 0.5,
        y: Math.min(0.94, Math.max(0.06, y)),
        size: 68,
        color: '#ffffff',
        outline: true,
        drehung: 0,
      };
      return { ...value, texte: [...value.texte, neuer] };
    });
    setAktiverText(id);
  }

  function updateText(patch: Partial<StickerText>) {
    if (!aktiverText) return;
    commit(`text-${aktiverText}`);
    setDoc((value) => ({
      ...value,
      texte: value.texte.map((text) => (text.id === aktiverText ? { ...text, ...patch } : text)),
    }));
  }

  function textLoeschen(id: string) {
    commit();
    setDoc((value) => ({ ...value, texte: value.texte.filter((text) => text.id !== id) }));
    setAktiverText((alt) => (alt === id ? null : alt));
  }

  /* ---------- export ---------- */

  /**
   * Ob am bewegten Bild etwas geändert wurde, das gezeichnet werden muss.
   *
   * Bewegt bleibt es nur, wenn die Datei unverändert durchgereicht wird –
   * jede Bearbeitung zwingt auf die Leinwand und damit auf ein Teilbild.
   * Verschoben, gedreht oder skaliert zählt dazu; ein Sticker, der die Datei
   * durchreicht, kann diese Angaben nicht mit einbacken.
   *
   * Das Dokument kommt als Parameter und NICHT aus `docRef`: Der Ref wird
   * erst in einem Effekt nachgeführt, also nach dem Zeichnen. Wer ihn beim
   * Zeichnen liest, sieht den Stand von davor – der Hinweis behauptete
   * dadurch „du hast es bearbeitet", während der Anwender gerade erst die
   * Datei ausgewählt hatte.
   */
  /**
   * Kann dieses Gerät ein bewegtes Bild bearbeiten und bewegt lassen?
   *
   * Hängt allein an `ImageDecoder` – siehe `bewegtLesen.ts`. Steht hier
   * `false`, gilt der alte Weg: bearbeiten heisst Standbild.
   */
  const kannBewegtBleiben = useMemo(() => lesenMoeglich(), []);

  function bewegtUnveraendert(d: StickerDoc): boolean {
    if (!bewegteQuelle) return false;
    return (
      !hatFreistellung(d) &&
      d.strokes.length === 0 &&
      d.texte.length === 0 &&
      d.shape === 'square' &&
      d.formFuellung === null &&
      !d.outline &&
      d.schatten === null &&
      d.drehung === 0 &&
      d.scale === 1 &&
      d.offsetX === 0 &&
      d.offsetY === 0
    );
  }

  /**
   * Aus einem bewegten Quellbild einen bewegten Sticker.
   *
   * Gibt `null` zurück, wenn dieses Gerät es nicht kann – der Aufrufer macht
   * dann ein Standbild, wie bisher.
   *
   * # Warum eine eigene Leinwand
   *
   * Die Leinwand des Studios zeigt gerade, was der Anwender sieht. Hier
   * werden nacheinander vierzig Teilbilder daraufgezeichnet und ausgelesen;
   * täte man das auf der sichtbaren, flackerte sie sekundenlang durch alle
   * Teilbilder.
   */
  async function bewegtBauen(): Promise<{ blob: Blob; mime: string } | null> {
    if (!bewegteQuelle || !lesenMoeglich()) return null;
    const typ = bewegteQuelle.format === 'gif' ? 'image/gif' : 'image/webp';
    const doc = docRef.current;
    /*
     * Teilbilder nur so gross entpacken, wie die Fläche sie zeigt: `g` ist
     * Flächenpunkte je Quellpunkt. Ein GIF von 4000 Punkten, auf 512
     * gezeichnet, braucht keine 4000 – die Bitmap wird kleiner, die
     * Koordinaten bleiben in Quellpunkten (`breite`/`hoehe` der Datei), so
     * dass Striche, Masken und Lage aus dem Dokument weiter passen.
     */
    const massstab = (breite: number, hoehe: number) =>
      Math.min(1, quellLage({ width: breite, height: hoehe }, doc).g);

    const flaeche = document.createElement('canvas');
    flaeche.width = STICKER_SIZE;
    flaeche.height = STICKER_SIZE;
    const ctx = flaeche.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const teilbilder: Teilbild[] = [];
    try {
      // Eines nach dem anderen: Gehalten wird immer nur das gerade gezeichnete
      // Teilbild, nie alle vierzig zugleich.
      for await (const { bild, breite, hoehe, dauerMs } of teilbilderFolge(
        bewegteQuelle.datei,
        typ,
        massstab,
      )) {
        try {
          renderSticker(
            flaeche,
            { kind: 'image', image: bild, width: breite, height: hoehe },
            doc,
            { fast: false },
          );
          teilbilder.push({
            daten: ctx.getImageData(0, 0, flaeche.width, flaeche.height),
            dauerMs,
          });
        } finally {
          bild.close();
        }
        /*
         * Zwischendurch Luft holen. Vierzig Durchgänge durch die ganze Kette
         * sind auf einem Telefon mehrere Sekunden – ohne das steht die
         * Oberfläche währenddessen still und sieht abgestürzt aus.
         */
        if (teilbilder.length % 4 === 0) await new Promise((auf) => setTimeout(auf, 0));
      }
    } catch {
      // Ein Teilbild, das sich nicht lesen lässt, macht ein Standbild daraus –
      // wie vorher, als `teilbilderLesen` dann `null` gab.
      return null;
    }
    if (teilbilder.length < 2) return null;

    const roh = gifSchreiben(teilbilder);
    return {
      blob: new Blob([roh as unknown as BlobPart], { type: 'image/gif' }),
      mime: 'image/gif',
    };
  }

  async function openSave() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (isEmptyDoc(source, doc)) {
      toast(tr('Wähle zuerst ein Foto, ein Emoji oder schreibe einen Text'), 'info');
      setTab('source');
      return;
    }
    setBusy(true);
    try {
      // A queued preview frame must not overwrite the export-quality render.
      if (frame.current != null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
      /*
       * Unverändert durchreichen, wenn nichts zu zeichnen ist.
       *
       * Das ist der einzige Weg, auf dem ein Sticker sich bewegt: Ein
       * Kodierer für bewegte Bilder steckt nicht in der App, und die Leinwand
       * kann es von sich aus nicht.
       */
      if (bewegteQuelle && bewegtUnveraendert(docRef.current)) {
        const quelleJetzt = sourceRef.current;
        const durchgereicht = {
          blob: bewegteQuelle.datei,
          mime: bewegteQuelle.format === 'gif' ? 'image/gif' : 'image/webp',
          // Die Masse der QUELLE, nicht die der Leinwand: Die Datei geht
          // ungezeichnet weiter, also gilt, was in ihr steht.
          breite: quelleJetzt?.kind === 'image' ? quelleJetzt.width : undefined,
          hoehe: quelleJetzt?.kind === 'image' ? quelleJetzt.height : undefined,
        };
        if (durchgereicht.blob.size > LIMITS.maxUploadBytes.sticker) {
          toast(
            tr('Der bewegte Sticker ist zu groß ({formatBytes}, erlaubt sind {formatBytes2})', {
              formatBytes: formatBytes(durchgereicht.blob.size),
              formatBytes2: formatBytes(LIMITS.maxUploadBytes.sticker),
            }),
            'error',
          );
          return;
        }
        setResult(durchgereicht);
        return;
      }

      /*
       * Erst die Schriften, dann der letzte Durchgang.
       *
       * Ein Sticker IST ein Bild: Was hier gerastert wird, lässt sich später
       * nicht mehr austauschen. Stünde die Schrift noch aus, ginge die
       * Ersatzschrift mit ins Paket – und zwar für alle, die den Sticker je
       * bekommen.
       */
      await schriftenBereit(docRef.current.texte.map((t) => t.schrift));

      /*
       * Bewegt BLEIBEN, auch wenn daran gearbeitet wurde.
       *
       * Bis hierher gab es nur zwei Ausgänge: unverändert durchreichen – dann
       * bewegt – oder bearbeiten – dann ein Standbild. Dass beides zugleich
       * nicht ging, lag an zwei fehlenden Stücken, und beide stehen jetzt
       * daneben: `bewegtLesen` nimmt das Bild in seine Teilbilder
       * auseinander, `gif.ts` setzt sie wieder zusammen.
       *
       * Dazwischen läuft jedes Teilbild durch dieselbe Kette wie ein
       * Standbild – Zuschnitt, Form, Kontur, Schatten, Schrift. Ein Sticker,
       * bei dem nur das erste Teilbild die Kontur trägt, sähe schlimmer aus
       * als gar keiner.
       */
      if (bewegteQuelle) {
        const bewegt = await bewegtBauen();
        if (bewegt) {
          if (bewegt.blob.size > LIMITS.maxUploadBytes.sticker) {
            toast(
              tr(
                'Der bewegte Sticker ist zu groß ({formatBytes}, erlaubt sind {formatBytes2}). Mit weniger Teilbildern oder kleinerem Ausschnitt wird er leichter.',
                {
                  formatBytes: formatBytes(bewegt.blob.size),
                  formatBytes2: formatBytes(LIMITS.maxUploadBytes.sticker),
                },
              ),
              'error',
            );
            return;
          }
          setResult(bewegt);
          return;
        }
        // Ging nicht – dann wie bisher ein Standbild, und zwar mit Ansage.
        toast(
          tr('Dieses Gerät kann bewegte Bilder nicht bearbeiten – es wird ein Standbild.'),
          'info',
        );
      }
      renderSticker(canvas, sourceRef.current, docRef.current, { fast: false });
      const exported = await exportSticker(canvas, supportsWebp());
      if (exported.blob.size > LIMITS.maxUploadBytes.sticker) {
        toast(
          tr('Der Sticker ist zu groß ({formatBytes}, erlaubt sind {formatBytes2})', {
            formatBytes: formatBytes(exported.blob.size),
            formatBytes2: formatBytes(LIMITS.maxUploadBytes.sticker),
          }),
          'error',
        );
        return;
      }
      setResult(exported);
    } catch (error) {
      toast(errorMessage(error, tr('Sticker konnte nicht erstellt werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  const layer = doc.texte.find((text) => text.id === aktiverText) ?? null;
  const hasImage = source?.kind === 'image';
  const teileAnzahl = doc.autoMask?.teile?.anzahl ?? 0;

  return createPortal(
    <div className="stk-studio">
      <div className="stk-studio-bar">
        <button
          type="button"
          className="stk-round-btn"
          onClick={schliessenVersuchen}
          aria-label={tr('Editor schließen')}
          data-tipp={tr('Editor schließen')}
        >
          ✕
        </button>
        <button
          type="button"
          className="stk-round-btn"
          onClick={undo}
          disabled={!canUndo}
          aria-label={tr('Rückgängig')}
          data-tipp={tr('Rückgängig')}
        >
          ↶
        </button>
        <button
          type="button"
          className="stk-round-btn"
          onClick={redo}
          disabled={!canRedo}
          aria-label={tr('Wiederherstellen')}
          data-tipp={tr('Wiederherstellen')}
        >
          ↷
        </button>
        <button
          type="button"
          className="stk-round-btn"
          onClick={reset}
          aria-label={tr('Zurücksetzen')}
        >
          ⟲
        </button>
        <span className="stk-studio-title truncate">
          {/*
              Steht in der Kopfzeile und nicht im Quellen-Reiter: Die Reihe
              gilt für die ganze Sitzung, und nach dem Einladen steht man im
              Reiter „Bewegen“ – dort wäre der Hinweis unsichtbar gewesen.
          */}
          {warteschlange.length > 0 ? (
            <>
              {tr('Noch {anzahl} in der Reihe', { anzahl: warteschlange.length })}{' '}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setWarteschlange([])}
                title={tr('Die restlichen Bilder verwerfen')}
              >
                {tr('Beenden')}
              </button>
            </>
          ) : (
            tr('Sticker erstellen')
          )}
        </span>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => void openSave()}
          disabled={busy}
        >
          {busy ? '…' : tr('Weiter')}
        </button>
      </div>
      <div className="stk-stage">
        <div className="stk-canvas-wrap">
          <canvas
            ref={canvasRef}
            className="stk-canvas"
            style={lupeStil}
            width={STICKER_SIZE}
            height={STICKER_SIZE}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endPointer}
            onPointerCancel={endPointer}
            onContextMenu={(event) => event.preventDefault()}
          />
          {/*
            Die Einstiegsfläche verschwindet, sobald etwas da ist – auch wenn
            das etwas nur ein Schriftzug ist.

            Sie liegt ÜBER der Leinwand und schluckt jeden Druck. Bei einem
            reinen Text-Sticker, den `isEmptyDoc` ausdrücklich zulässt, war
            die Fläche damit tot: Der Text erschien, liess sich aber nicht
            anfassen. Wer danach doch ein Bild will, findet es im Reiter
            „Quelle“ – dort stehen dieselben Knöpfe.
          */}
          {!source && doc.texte.length === 0 && (
            <div className="stk-canvas-empty">
              <span className="stk-canvas-emoji" aria-hidden="true">
                🌟
              </span>
              <strong>{tr('Womit fängst du an?')}</strong>
              <div className="stk-btn-row">
                <label className="btn btn-sm">
                  {tr('📷 Kamera')}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="stk-file"
                    onChange={(event) => void pickImage(event)}
                  />
                </label>
                <label className="btn btn-sm">
                  {tr('🖼️ Galerie')}
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    className="stk-file"
                    onChange={(event) => void pickImage(event)}
                  />
                </label>
                <label className="btn btn-sm">
                  {tr('🎞️ Video')}
                  <input
                    type="file"
                    accept="video/*"
                    className="stk-file"
                    onChange={(event) => videoWaehlen(event)}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => quelleWechseln({ kind: 'text' }, 'text')}
                >
                  {tr('🅣 Text')}
                </button>
              </div>
            </div>
          )}
          {source && lupe.zoom > 1 && (
            <span className="stk-mode-badge stk-mode-badge-right">
              🔍 {Math.round(lupe.zoom * 10) / 10}×
            </span>
          )}
          {source && (
            <span className="stk-mode-badge">
              {tool === 'erase'
                ? pinsel === 'weg'
                  ? tr('🧽 Radieren')
                  : tr('↩️ Zurückholen')
                : tool === 'keep'
                  ? tippRechnet
                    ? tr('⏳ Antippen rechnet …')
                    : tr('👆 Antippen')
                  : tool === 'teile'
                    ? tr('🎯 Teile antippen')
                    : tr('✋ Verschieben')}
            </span>
          )}
        </div>
      </div>
      <div className="stk-panel">
        {tab === 'source' && (
          <>
            <div className="stk-btn-row">
              <label className="btn btn-sm">
                {tr('📷 Kamera')}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="stk-file"
                  onChange={(event) => void pickImage(event)}
                />
              </label>
              <label className="btn btn-sm">
                {tr('🖼️ Galerie')}
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="stk-file"
                  onChange={(event) => void pickImage(event)}
                />
              </label>
              <label className="btn btn-sm">
                {tr('🎞️ Video')}
                <input
                  type="file"
                  accept="video/*"
                  className="stk-file"
                  onChange={(event) => videoWaehlen(event)}
                />
              </label>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => quelleWechseln({ kind: 'text' }, 'text')}
              >
                {tr('🅣 Text')}
              </button>
            </div>
            {/*
                Bewegte Bilder: sagen, was Sache ist.
                
                Vorher wurde ein GIF wortlos zum Standbild – gemerkt hat man
                es erst am fertigen Sticker im Gespräch. Der Satz wechselt
                mit der Lage, weil es zwei verschiedene Lagen sind: „bleibt
                bewegt" ist eine gute Nachricht, „wird zum Standbild" eine
                Warnung, und beides zur selben Zeit zu behaupten wäre
                nutzlos.
            */}
            {bewegteQuelle && (
              <p className={`stk-hint ${kannBewegtBleiben ? '' : 'stk-hint-warn'}`}>
                {(() => {
                  const zahl = bewegteQuelle.bilder
                    ? tr(' ({bilder} Teilbilder)', { bilder: bewegteQuelle.bilder })
                    : '';
                  if (bewegtUnveraendert(doc)) {
                    return tr('Dieses Bild bewegt sich{zahl} und wird unverändert übernommen.', {
                      zahl,
                    });
                  }
                  /*
                   * Der Satz hing bis eben an einer Einschränkung, die es
                   * nicht mehr gibt: „daraus wird ein Standbild". Jetzt wird
                   * jedes Teilbild einzeln durch dieselbe Kette gerechnet und
                   * am Ende wieder zusammengesetzt.
                   *
                   * Auf Geräten ohne `ImageDecoder` gilt der alte Satz
                   * weiter – und dort steht er auch. Eine Zusage, die auf dem
                   * eigenen Gerät nicht gilt, wäre schlimmer als die Warnung.
                   */
                  /*
                   * Die Obergrenze gehört in DIESEN Satz und nicht in eine
                   * Fussnote.
                   *
                   * `teilbilderLesen` liest höchstens `TEILBILDER_MAX`
                   * Teilbilder; die Zahl davor kommt dagegen aus dem
                   * Dateikopf und zählt alle. Solange nur Dateien aus der
                   * Galerie hereinkamen, war das selten – seit ein Video die
                   * Quelle sein darf, ist es der Normalfall: Sechs Sekunden
                   * mit zehn Bildern je Sekunde sind sechzig Teilbilder.
                   */
                  /*
                   * Bei bewegtem WebP ist die Zahl NICHT bekannt.
                   *
                   * `bildlageAus` zählt die ANMF-Abschnitte absichtlich nicht
                   * (siehe `bewegt.ts`) und liefert `bilder: null`. Ein
                   * `?? 0` machte daraus „unter vierzig" – und damit blieb
                   * der Hinweis genau dort aus, wo niemand nachzählen kann.
                   */
                  const gekappt =
                    bewegteQuelle.bilder === null
                      ? tr(
                          ' Dabei bleiben höchstens die ersten {TEILBILDER_MAX} Teilbilder; wie viele es sind, steht in dieser Datei nicht. Unverändert übernommen wäre sie vollständig.',
                          { TEILBILDER_MAX },
                        )
                      : bewegteQuelle.bilder > TEILBILDER_MAX
                        ? tr(
                            ' Von {bilder} Teilbildern bleiben dabei die ersten {TEILBILDER_MAX} – der Rest fällt weg. Unverändert übernommen wäre es vollständig.',
                            { bilder: bewegteQuelle.bilder, TEILBILDER_MAX },
                          )
                        : '';
                  return kannBewegtBleiben
                    ? tr(
                        'Dieses Bild bewegt sich{zahl} und bleibt bewegt: Jedes Teilbild bekommt deine Bearbeitung. Als GIF hat es 255 Farben und harte Ränder – mehr gibt das Format nicht her.{gekappt}',
                        { zahl, gekappt },
                      )
                    : tr(
                        'Dieses Bild bewegt sich{zahl}, aber du hast es bearbeitet – auf diesem Gerät wird daraus ein Standbild. Nimm die Änderungen zurück, wenn die Bewegung bleiben soll.',
                        { zahl },
                      );
                })()}
              </p>
            )}
            <div className="stk-emoji-row">
              {START_EMOJI.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="stk-emoji-btn"
                  onClick={() => chooseEmoji(value)}
                  aria-label={tr('Emoji-Sticker {value}', { value })}
                >
                  {value}
                </button>
              ))}
            </div>
            <div className="stk-row">
              <input
                className="input"
                value={emojiInput}
                maxLength={8}
                placeholder={tr('Eigenes Emoji einfügen')}
                aria-label={tr('Eigenes Emoji')}
                onChange={(event) => setEmojiInput(event.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => chooseEmoji(emojiInput)}
                disabled={firstEmoji(emojiInput).length === 0}
              >
                {tr('Nehmen')}
              </button>
            </div>
          </>
        )}
        {tab === 'move' && (
          <>
            <label className="stk-slider">
              <span>{tr('Zoom')}</span>
              <input
                type="range"
                min={MIN_SCALE * 100}
                max={MAX_SCALE * 100}
                value={Math.round(doc.scale * 100)}
                onChange={(event) => setZoom(Number(event.target.value) / 100)}
              />
              <span className="stk-slider-value">{Math.round(doc.scale * 100)} %</span>
            </label>
            <label className="stk-slider">
              <span>{tr('Drehen')}</span>
              <input
                type="range"
                min={-180}
                max={180}
                value={Math.round(doc.drehung)}
                onChange={(event) => drehungSetzen(Number(event.target.value))}
              />
              <span className="stk-slider-value">{Math.round(doc.drehung)}°</span>
            </label>
            <div className="stk-btn-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => drehungSetzen(doc.drehung - 90, true)}
                aria-label={tr('Eine Vierteldrehung nach links')}
              >
                ↺ 90°
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => drehungSetzen(doc.drehung + 90, true)}
                aria-label={tr('Eine Vierteldrehung nach rechts')}
              >
                ↻ 90°
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => drehungSetzen(0, true)}
                disabled={doc.drehung === 0}
              >
                {tr('Gerade')}
              </button>
            </div>
            <div className="stk-btn-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  commit();
                  setDoc((value) => ({
                    ...value,
                    offsetX: 0,
                    offsetY: 0,
                    scale: 1,
                    drehung: 0,
                  }));
                }}
                data-tipp={tr('Setzt Lage, Zoom und Drehung auf den Anfang zurück')}
              >
                {/*
                  Er hiess „Zentrieren" und setzte auch `scale` und `drehung`
                  zurück – wer nur die Lage richten wollte, verlor seinen Zoom
                  und seine Drehung dazu. Der Knopf tut das Richtige, er hiess
                  nur falsch.
                */}
                {tr('Alles zurücksetzen')}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tool === 'move' ? 'stk-chip-active' : ''}`}
                onClick={() => setTool('move')}
              >
                {tr('✋ Verschieben')}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tool === 'erase' ? 'stk-chip-active' : ''}`}
                onClick={() => setTool('erase')}
              >
                {tr('🧽 Radieren')}
              </button>
            </div>
            <p className="stk-hint">
              {tr(
                'Ein Finger verschiebt, zwei Finger zoomen und drehen. Nahe an einer Vierteldrehung rastet es ein. Mit der Maus: ziehen und scrollen.',
              )}
            </p>
          </>
        )}
        {tab === 'shape' && (
          <>
            <div className="stk-btn-row">
              {SHAPES.map((shape) => (
                <button
                  key={shape.key}
                  type="button"
                  className={`btn btn-sm ${doc.shape === shape.key ? 'stk-chip-active' : ''}`}
                  onClick={() => chooseShape(shape.key)}
                >
                  <span aria-hidden="true">{shape.icon}</span>
                  {shape.label}
                </button>
              ))}
            </div>
            {/*
                Die Füllung steht nur dort, wo es eine Form gibt, die sie
                tragen kann: „Quadrat“ ist die volle Fläche und „Frei“
                überlässt den Umriss dem Radiergummi.
            */}
            {doc.shape !== 'square' && doc.shape !== 'free' && (
              <>
                <div className="stk-btn-row">
                  <button
                    type="button"
                    className={`btn btn-sm ${doc.formFuellung === null ? 'stk-chip-active' : ''}`}
                    onClick={() => {
                      commit();
                      setDoc((value) => ({ ...value, formFuellung: null }));
                    }}
                  >
                    {tr('Ohne Fläche')}
                  </button>
                  {FORM_FARBEN.map((farbe) => (
                    <button
                      key={farbe.wert}
                      type="button"
                      aria-label={farbe.label}
                      className={`stk-farbknopf ${doc.formFuellung === farbe.wert ? 'is-active' : ''}`}
                      style={{ background: farbe.wert }}
                      onClick={() => {
                        commit();
                        setDoc((value) => ({ ...value, formFuellung: farbe.wert }));
                      }}
                    />
                  ))}
                </div>
                <p className="stk-hint">
                  {doc.shape === 'bubble'
                    ? tr(
                        'Die Fläche ist der Körper der Blase – ohne sie bleibt nur ein unsichtbarer Umriss um dein Motiv.',
                      )
                    : tr(
                        'Eine Fläche legt sich hinter das Motiv und macht aus der Form eine Karte.',
                      )}
                </p>
              </>
            )}
            <label className="stk-slider">
              <span>{tr('Pinsel')}</span>
              <input
                type="range"
                min={12}
                max={160}
                value={brush}
                onChange={(event) => setBrush(Number(event.target.value))}
              />
              <span className="stk-slider-value">{brush}</span>
            </label>
            <div className="stk-btn-row">
              <button
                type="button"
                className={`btn btn-sm ${tool === 'erase' && pinsel === 'weg' ? 'stk-chip-active' : ''}`}
                onClick={() => {
                  setPinsel('weg');
                  setTool(tool === 'erase' && pinsel === 'weg' ? 'move' : 'erase');
                }}
              >
                {tool === 'erase' && pinsel === 'weg'
                  ? tr('🧽 Radiergummi an')
                  : tr('🧽 Radiergummi aus')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  commit();
                  setDoc((value) => ({ ...value, strokes: [] }));
                }}
                disabled={doc.strokes.length === 0}
              >
                {tr('Radierer zurücknehmen')}
              </button>
            </div>
          </>
        )}
        {tab === 'cutout' && (
          <>
            {/*
                Genau fünf Knöpfe, in fester Folge. Die ersten vier sind
                HANDLUNGEN (rechnen einmal, legen eine Maske ab), der fünfte
                ist ein MODUS (ändert, was der Finger tut). Deshalb dürfen zwei
                zugleich hell sein – „Person“ und „Antippen“ –, und genau das
                ist die sichtbare Übersetzung von „Antippen ist unabhängig und
                wirkt MIT den anderen“.

                Die Reihe stand vorher nicht hier: Sie kam aus der Reihenfolge
                von ENGINE_INFO, und „Freistellen zurücknehmen“ sass mit darin
                – aus fünf wurden nach jedem Lauf sechs. Der Knopf steht jetzt
                weiter unten, wo er hingehört.
            */}
            <div className="stk-btn-row" role="group" aria-label={tr('Freistellen')}>
              {VERFAHREN.map((schluessel) => {
                const engine = engineInfo(schluessel);
                // „Hohe Qualität“ rechnet ausschliesslich auf der
                // Grafikeinheit – auf dem Prozessor braucht dieses Netz eine
                // Viertelstunde je Bild (nachgemessen, siehe
                // engines/ort-laufzeit.ts). Fehlt sie, ist ein abgeblendeter
                // Knopf mit Begründung ehrlicher als einer, der scheinbar
                // arbeitet.
                const ohneGrafik = schluessel === 'birefnet' ? grafikAus : null;
                // `engineAvailable` bleibt in der Bedingung: Es ist die
                // einzige Stelle, an der geprüft wird, ob das Gerät überhaupt
                // WebAssembly kann.
                const verfuegbar = engineAvailable(schluessel) && !ohneGrafik;
                return (
                  <button
                    key={schluessel}
                    type="button"
                    className={`btn btn-sm ${doc.autoMask?.engine === schluessel ? 'stk-chip-active' : ''}`}
                    onClick={() => void modellAnwenden(schluessel)}
                    disabled={!hasImage || !verfuegbar || rechnet !== null || tippRechnet}
                    title={
                      ohneGrafik
                        ? tr(
                            '{grund} Ohne sie rechnet dieses Verfahren an einem Bild eine Viertelstunde – nimm „Niedrige Qualität“.',
                            { grund: ohneGrafik.grund },
                          )
                        : verfuegbar
                          ? engine.description
                          : tr('In den Einstellungen unter „Freistellen für Sticker“ einschaltbar.')
                    }
                  >
                    {rechnet === schluessel
                      ? tr('{wert}{label} rechnet …', {
                          wert: rechnet === schluessel ? '⏳ ' : '🪄 ',
                          label: engine.label,
                        })
                      : `${rechnet === schluessel ? '⏳ ' : '🪄 '}${engine.label}`}
                  </button>
                );
              })}
              {/*
                  EIN Knopf „Freistellen“, und die Güte steht als Schalter
                  darunter.

                  Vorher standen „Niedrige Qualität“ und „Hohe Qualität“ als
                  zwei Knöpfe nebeneinander – zwei Namen für dieselbe
                  Handlung, die sich nur im Modell unterscheiden. Das ist eine
                  EINSTELLUNG und keine zweite Handlung, und genau so ist es
                  beim Antippen schon gelöst.
              */}
              <button
                type="button"
                className={`btn btn-sm ${
                  doc.autoMask?.engine === 'object' || doc.autoMask?.engine === 'birefnet'
                    ? 'stk-chip-active'
                    : ''
                }`}
                onClick={() => {
                  const netz = gewaehlterFreisteller(qualitaet, grafikAus === null);
                  if (netz) void modellAnwenden(netz);
                }}
                disabled={
                  !hasImage ||
                  rechnet !== null ||
                  tippRechnet ||
                  gewaehlterFreisteller(qualitaet, grafikAus === null) === null
                }
                title={tr('Trennt das Motiv vom Hintergrund – egal was darauf ist.')}
              >
                {rechnet === 'object' || rechnet === 'birefnet'
                  ? tr('{wert}Freistellen rechnet …', { wert: '⏳ ' })
                  : tr('{wert}Freistellen', { wert: '🪄 ' })}
              </button>
              {/* Der letzte: kein Verfahren, sondern ein Modus. */}
              <button
                type="button"
                className={`btn btn-sm ${tool === 'keep' ? 'stk-chip-active' : ''}`}
                onClick={() => setTool(tool === 'keep' ? 'move' : 'keep')}
                disabled={!hasImage || rechnet !== null}
                title={tr(
                  'Tippe an, was zusätzlich im Sticker bleiben soll. Wirkt zusammen mit den anderen Verfahren, statt sie zu ersetzen.',
                )}
              >
                {tool === 'keep' ? tr('👆 Antippen an') : tr('👆 Antippen aus')}
              </button>
            </div>
            {/*
                Die Güte – eingerückt, wie der Antipp-Schalter weiter unten.
                Dieselbe Einstellung wie im Foto-Editor, derselbe Speicher.
            */}
            <div className="stk-btn-row stk-unterzeile">
              <button
                type="button"
                className={`btn btn-sm ${qualitaet === 'hoch' ? 'stk-chip-active' : ''}`}
                aria-pressed={qualitaet === 'hoch'}
                disabled={grafikAus !== null}
                onClick={() => {
                  const naechst: Qualitaet = qualitaet === 'hoch' ? 'niedrig' : 'hoch';
                  setQualitaet(writeQualitaet(naechst));
                  if (naechst === 'hoch') writeEngineSetting('birefnet', true);
                }}
              >
                {qualitaet === 'hoch' ? tr('✨ Hohe Qualität an') : tr('✨ Hohe Qualität aus')}
                {qualitaet !== 'hoch' &&
                  !isEngineEnabled('birefnet') &&
                  tr(' — einmalig {firstUseMb} MB', {
                    firstUseMb: firstUseMb(engineInfo('birefnet')),
                  })}
              </button>
              <span className="stk-hint stk-hint-inline">
                {tr('Die genaueste Kante – an Haaren, Zäunen, Brillenbügeln.')}
              </span>
            </div>
            {/* Warum „Hohe Qualität“ nicht geht – als SICHTBARER Satz.
                Er stand vorher nur im `title` des Knopfes. Auf einem Telefon
                gibt es kein Schweben, und ein abgeblendeter Knopf nimmt nicht
                einmal eine Berührung entgegen: Die Begründung war damit
                genau dort untergebracht, wo sie niemand lesen kann.
                Sie hing eine Zeitlang zusätzlich an `isEngineEnabled` – mit
                der Folge, dass auf einem frischen Gerät ein abgeblendeter
                Knopf OHNE jede Begründung stand. Genau die Beschwerde, die
                das hier auslösen sollte. */}
            {grafikAus && (
              <p className="stk-hint" role="status">
                {tr(
                  '„Hohe Qualität“ geht auf diesem Gerät nicht: {grund} Dieses Verfahren rechnet ausschließlich auf der Grafikeinheit – auf dem Prozessor bräuchte ein Bild eine Viertelstunde. „Niedrige Qualität“ macht dieselbe Art Ausschnitt in Sekunden.',
                  { grund: grafikAus.grund },
                )}
                {/* Ein gemerkter Abbruch gilt sonst sieben Tage, ohne jeden Weg
                    zurück. Ein Treiber wird erneuert, ein anderes Bild ist
                    kleiner – eine Sperre ohne Ausweg ist kein Schutz, sondern
                    ein Defekt. Also ein Knopf. */}
                {grafikAus.gemerkt && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        void import('./engines/ort-laufzeit.js').then((modul) => {
                          modul.grafikVergessen();
                          grafikPruefen();
                        });
                      }}
                    >
                      {tr('Trotzdem noch einmal versuchen')}
                    </button>
                  </>
                )}
              </p>
            )}
            {hatFreistellung(doc) && (
              <>
                <div className="stk-btn-row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const quelle = sourceRef.current;
                      const maske = doc.autoMask;
                      if (!quelle || quelle.kind !== 'image' || !maske) return;
                      /*
                       * Dieselbe Teilauswahl wie beim Zeichnen.
                       *
                       * Hier stand `maske.alpha` – die GANZE Modellmaske.
                       * Wer im Reiter „Teile“ nur den Kopf ausgewählt hatte,
                       * bekam den Ausschnitt also auf die ganze Person
                       * gerechnet: Das Bild sass sichtbar zu klein, und der
                       * Knopf schien nicht zu tun, was er verspricht.
                       */
                      const gewaehlt =
                        maske.teile && docRef.current.maskParts.length > 0
                          ? maskeAus(maske.alpha, maske.teile, docRef.current.maskParts)
                          : maske.alpha;
                      const passend = motivFuellen(
                        gewaehlt,
                        maske.width,
                        maske.height,
                        quelle,
                        0.08,
                        docRef.current.drehung,
                      );
                      if (!passend) return;
                      commit();
                      setDoc((value) => ({ ...value, ...passend }));
                    }}
                    disabled={rechnet !== null || tippRechnet}
                    title={tr(
                      'Zoom und Ausschnitt so setzen, dass das Freigestellte die Fläche füllt.',
                    )}
                  >
                    {tr('⤢ Motiv füllen')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      commit();
                      setDoc((value) => ({ ...value, autoMask: null }));
                      setModellFehler(null);
                    }}
                    disabled={rechnet !== null || tippRechnet}
                  >
                    {tr('Freistellen zurücknehmen')}
                  </button>
                </div>
                {/*
                    Die zwei Regler, die bei einem Freisteller den Unterschied
                    zwischen „fast richtig“ und „sitzt“ machen. Der
                    Weichzeichner war vorher fest auf 1 verdrahtet.
                */}
                <label className="stk-slider">
                  <span>{tr('Kante')}</span>
                  <input
                    type="range"
                    min={-8}
                    max={8}
                    value={doc.ausweiten}
                    onChange={(event) => {
                      commit('ausweiten');
                      const ausweiten = Number(event.target.value);
                      setDoc((value) => ({ ...value, ausweiten }));
                    }}
                  />
                  <span className="stk-slider-value">
                    {doc.ausweiten > 0 ? `+${doc.ausweiten}` : doc.ausweiten}
                  </span>
                </label>
                <label
                  className="stk-slider"
                  data-tipp={tr(
                    'Macht die Kante des Freigestellten weicher, damit sie nicht wie Treppen aussieht',
                  )}
                >
                  <span>{tr('Weichheit')}</span>
                  <input
                    type="range"
                    min={0}
                    max={6}
                    value={doc.weicher}
                    onChange={(event) => {
                      commit('weicher');
                      const weicher = Number(event.target.value);
                      setDoc((value) => ({ ...value, weicher }));
                    }}
                  />
                  <span className="stk-slider-value">{doc.weicher}</span>
                </label>
                <p className="stk-hint">
                  {tr(
                    '„Kante“ holt einen Saum dazu (gegen den hellen Rand an Haaren) oder zieht ihn herein (gegen einen Hof vom Hintergrund).',
                  )}
                </p>
              </>
            )}
            {modellStand && (
              <div className="stk-lauf" role="status">
                <p className="stk-hint">
                  {modellStand}
                  {modellAnteil !== null && ` — ${Math.round(modellAnteil * 100)} %`}
                </p>
                {/*
                    Ein Balken, wo ein Anteil bekannt ist, sonst keiner. Ein
                    Balken ohne Wert, der bei null steht, sagt „es geht nicht
                    voran“ – und das ist meistens falsch.
                */}
                {modellAnteil !== null && (
                  <div
                    className="stk-balken"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(modellAnteil * 100)}
                  >
                    <span style={{ width: `${Math.round(modellAnteil * 100)}%` }} />
                  </div>
                )}
                {/*
                    Der Abbruch. Vorher gab es ihn nicht: Ein versehentlicher
                    Druck auf „Hohe Qualität“ kostete 78 MB und einen Lauf auf
                    der Grafikeinheit, beides ohne Weg zurück.
                */}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => abbruchRef.current?.abort()}
                >
                  {tr('Abbrechen')}
                </button>
              </div>
            )}
            {modellFehler && (
              <p className="stk-hint stk-hint-warn" role="status">
                {modellFehler}
              </p>
            )}
            {doc.autoMask && !modellFehler && (
              <p className="stk-hint" role="status">
                {tr(
                  'Freigestellt mit „{label}“. Verschieben und Zoomen geht weiterhin – der Ausschnitt bleibt am Motiv.',
                  { label: engineInfo(doc.autoMask.engine as EngineKey).label },
                )}
              </p>
            )}
            {messung && !modellFehler && (
              <p className="stk-hint stk-messung">⏱ {messungText(messung)}</p>
            )}
            {/* Das Modell liefert eine Fläche; erst die Zerlegung macht daraus
                antippbare Teile. Der Knopf erscheint nur, wenn es überhaupt
                mehr als eines gibt – bei einem einzelnen Motiv wäre er eine
                Wahl ohne Alternative. */}
            {teileAnzahl > 1 && (
              <>
                <div className="stk-btn-row">
                  <button
                    type="button"
                    className={`btn btn-sm ${tool === 'teile' ? 'stk-chip-active' : ''}`}
                    onClick={() => setTool(tool === 'teile' ? 'move' : 'teile')}
                  >
                    {tool === 'teile' ? tr('🎯 Teile antippen an') : tr('🎯 Teile antippen aus')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      commit();
                      setDoc((value) => ({ ...value, maskParts: [] }));
                    }}
                    disabled={doc.maskParts.length === 0}
                  >
                    {tr('Alle Teile behalten')}
                  </button>
                </div>
                <p className="stk-hint">
                  {doc.maskParts.length === 0
                    ? tr(
                        '{teileAnzahl} getrennte Flächen erkannt. Tippe im Bild an, was bleiben soll – etwa erst die Flasche, dann die Person. Ohne Antippen bleibt alles.',
                        { teileAnzahl },
                      )
                    : tr(
                        '{anzahl} von {teileAnzahl} Flächen ausgewählt. Das Schraffierte fällt weg – tippe es an, um es dazuzunehmen.',
                        { anzahl: doc.maskParts.length, teileAnzahl },
                      )}
                </p>
              </>
            )}
            {!doc.autoMask && hasImage && rechnet === null && (
              <p className="stk-hint">
                {tr(
                  'Beim ersten Mal wird das Modell geladen (einmalig, danach im Gerät). Es rechnet auf deinem Gerät – es wird kein Bild irgendwohin geschickt.',
                )}
              </p>
            )}
            {/*
                Alles zum Antippen steht EINGERÜCKT unter der Fünferreihe und
                nur, solange Antippen an ist. Vorher lag es in einem ganz
                anderen Abschnitt weiter unten – der Anwender sah zwei Reihen,
                die dasselbe zu meinen schienen.
            */}
            {tool === 'keep' && (
              <div className="stk-unterzeile">
                <p className="stk-hint" role="status">
                  {tippRechnet
                    ? tr('⏳ Das Netz sieht sich das Bild an …')
                    : tippModus === 'weg'
                      ? tr(
                          'Tippe auf etwas Farbiges, um es herauszunehmen – auch aus dem, was ein Modell gefunden hat.',
                        )
                      : tr(
                          'Das Graue ist weg. Tippe hinein, um es dazuzunehmen – das schon Freigestellte bleibt.',
                        )}
                </p>
                <div className="stk-btn-row">
                  {/*
                      Der Netz-Schalter. Er lädt NICHTS, solange niemand tippt –
                      er ist eine Absichtserklärung. Die Zahl steht dran,
                      solange das Modell noch nicht da ist: 30 MB auf einem
                      Mobilfunkvertrag sind eine Entscheidung, keine Fussnote.
                  */}
                  <button
                    type="button"
                    className={`btn btn-sm ${mitNetz ? 'stk-chip-active' : ''}`}
                    onClick={() => {
                      const naechst = !mitNetz;
                      setMitNetz(naechst);
                      writeEngineSetting('tippen', naechst);
                    }}
                    disabled={!hasImage || tippRechnet}
                    title={tr(
                      'Statt nach Farbe zu fluten, versteht ein Netz, was ein Gegenstand ist – für Gegenstände wie für Personen.',
                    )}
                  >
                    {tr('{wert} mit Netz', { wert: mitNetz ? '☑' : '☐' })}
                    {!netzBereit && tr(' — einmalig {netzMb} MB', { netzMb })}
                  </button>
                  {/*
                      Plus und Minus gelten jetzt IMMER, nicht nur mit Netz.
                      Ein Minus-Tipp heisst „finde, was hier liegt, und nimm es
                      weg“ – das kann die Farbflutung genauso, und es wirkt
                      auch gegen das Ergebnis von „Person“ oder „Hohe Qualität“.
                  */}
                  <button
                    type="button"
                    className={`btn btn-sm ${tippModus === 'weg' ? 'stk-chip-active' : ''}`}
                    onClick={() => setTippModus(tippModus === 'weg' ? 'dazu' : 'weg')}
                    disabled={!hasImage || tippRechnet}
                  >
                    {tippModus === 'weg' ? tr('➖ Wegnehmen') : tr('➕ Dazunehmen')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      commit();
                      setDoc((value) => {
                        const letzter = value.keep.at(-1);
                        return {
                          ...value,
                          keep: value.keep.slice(0, -1),
                          // Die Maske dieses Tipps muss mit weg, sonst bliebe
                          // seine Wirkung stehen.
                          tippGruppen: value.tippGruppen.filter(
                            (g) => g.nummer !== letzter?.gruppe,
                          ),
                        };
                      });
                    }}
                    disabled={!hasImage || doc.keep.length === 0 || tippRechnet}
                  >
                    {tr('Letzten Tipp zurück')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      commit();
                      // Die Netzmaske muss mit weg – sonst bliebe eine Fläche
                      // freigestellt, deren Tipp der Anwender gerade gelöscht hat.
                      setDoc((value) => ({ ...value, keep: [], tippGruppen: [] }));
                    }}
                    disabled={
                      !hasImage ||
                      (doc.keep.length === 0 && doc.tippGruppen.length === 0) ||
                      tippRechnet
                    }
                  >
                    {tr('Auswahl zurücksetzen')}
                  </button>
                </div>
                {doc.keep.length > 0 && (
                  <p className="stk-hint">
                    {dazuZahl === 1
                      ? tr('1 Stelle dazu')
                      : tr('{dazuZahl} Stellen dazu', { dazuZahl })}
                    {wegZahl > 0 && tr(', {wegZahl} weggenommen', { wegZahl })}
                    {mitNetz
                      ? tr('. Sitzt etwas nicht, tippe mit „Wegnehmen“ darauf – der Rest bleibt.')
                      : tr(
                          '. Tippe weitere Bereiche an, die dazugehören – etwa Haare oder Pullover. Mit „Wegnehmen“ geht auch das Gegenteil.',
                        )}
                  </p>
                )}
              </div>
            )}
            <div className="stk-btn-row">
              <button
                type="button"
                className={`btn btn-sm ${eckenWirkt ? 'stk-chip-active' : ''}`}
                onClick={() => {
                  commit();
                  setDoc((value) => ({ ...value, removeBg: !value.removeBg }));
                }}
                disabled={!hasImage || flutungAktiv || tippRechnet}
                data-tipp={tr(
                  'Nimmt weg, was farblich zu den vier Ecken passt – gut für einen einfarbigen Hintergrund.',
                )}
              >
                {eckenWirkt ? tr('🪄 Ecken entfernen an') : tr('🪄 Ecken entfernen aus')}
              </button>
            </div>
            {flutungAktiv && doc.removeBg && (
              <p className="stk-hint">
                {tr(
                  '„Ecken entfernen“ ruht, solange deine Tipps sagen, was bleiben soll. Nimm die Tipps zurück, und es greift wieder.',
                )}
              </p>
            )}
            <label
              className="stk-slider"
              data-tipp={tr(
                'Wie ähnlich eine Farbe sein muss, damit sie beim Freistellen mit weggenommen wird',
              )}
            >
              <span>{tr('Toleranz')}</span>
              <input
                type="range"
                min={5}
                max={120}
                value={doc.tolerance}
                disabled={!hasImage || (!eckenWirkt && doc.keep.length === 0)}
                onChange={(event) => {
                  commit('tolerance');
                  const tolerance = Number(event.target.value);
                  setDoc((value) => ({ ...value, tolerance }));
                }}
              />
              <span className="stk-slider-value">{doc.tolerance}</span>
            </label>
            <p className="stk-hint">
              {!hasImage
                ? tr('Freistellen gibt es nur für Fotos.')
                : doc.keep.length > 0
                  ? tr(
                      'Die Toleranz bestimmt, wie weit ein Antippen ins Bild wächst. Bleibt zu wenig stehen: erhöhen. Greift es auf den Hintergrund über: senken.',
                    )
                  : tr(
                      'Tippe oben auf „Antippen“ und dann im Bild auf das, was zusätzlich im Sticker bleiben soll. „Ecken entfernen“ ist die einfachere Variante für einfarbige Hintergründe.',
                    )}
            </p>
          </>
        )}
        {tab === 'detail' && (
          <>
            {/* Detailarbeit heisst: nah heran und mit kleinem Pinsel. Die Lupe
                vergroessert nur die Ansicht – am Sticker aendert sie nichts,
                deshalb landet sie auch nicht im Rueckgaengig-Verlauf. */}
            <label className="stk-slider">
              <span>{tr('Lupe')}</span>
              <input
                type="range"
                min={10}
                max={MAX_LUPE * 10}
                value={Math.round(lupe.zoom * 10)}
                disabled={!source}
                onChange={(event) => lupeSetzen({ ...lupe, zoom: Number(event.target.value) / 10 })}
              />
              <span className="stk-slider-value">{Math.round(lupe.zoom * 10) / 10}×</span>
            </label>
            <div className="stk-btn-row">
              <button
                type="button"
                className={`btn btn-sm ${tool === 'erase' && pinsel === 'weg' ? 'stk-chip-active' : ''}`}
                onClick={() => {
                  setPinsel('weg');
                  setTool('erase');
                }}
                disabled={!source}
              >
                {tr('🧽 Wegradieren')}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tool === 'erase' && pinsel === 'zurueck' ? 'stk-chip-active' : ''}`}
                onClick={() => {
                  setPinsel('zurueck');
                  setTool('erase');
                }}
                disabled={!hasImage}
                title={tr(
                  'Holt das Original an dieser Stelle zurück – gegen ein Modell, das zu viel weggenommen hat.',
                )}
              >
                {tr('↩️ Zurückholen')}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${tool === 'move' ? 'stk-chip-active' : ''}`}
                onClick={() => setTool('move')}
                disabled={!source}
              >
                {tr('✋ Nur schauen')}
              </button>
            </div>
            <label className="stk-slider">
              <span>{tr('Pinsel')}</span>
              <input
                type="range"
                min={2}
                max={160}
                value={brush}
                disabled={!source}
                onChange={(event) => setBrush(Number(event.target.value))}
              />
              <span className="stk-slider-value">{brush}</span>
            </label>
            <div className="stk-btn-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  commit();
                  setDoc((value) => ({ ...value, strokes: value.strokes.slice(0, -1) }));
                }}
                disabled={doc.strokes.length === 0}
              >
                {tr('Letzten Strich zurück')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  commit();
                  setDoc((value) => ({ ...value, strokes: [] }));
                }}
                disabled={doc.strokes.length === 0}
              >
                {tr('Alle Striche zurück')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => lupeSetzen({ zoom: 1, x: STICKER_SIZE / 2, y: STICKER_SIZE / 2 })}
                disabled={lupe.zoom === 1}
              >
                {tr('Lupe aus')}
              </button>
            </div>
            <p className="stk-hint">
              {!source
                ? tr('Erst ein Bild wählen.')
                : lupe.zoom === 1
                  ? tr(
                      'Zieh die Lupe auf, um an eine Kontur heranzukommen. Ein kleiner Pinsel und viel Vergrösserung sind zusammen so genau, wie es mit dem Finger geht.',
                    )
                  : tr(
                      'Solange die Lupe an ist, gehören die Finger ihr: Ziehen verschiebt den Ausschnitt, zwei Finger zoomen. Der Sticker selbst bleibt unberührt – zum Verschieben des Motivs die Lupe wieder aus.',
                    )}
            </p>
            {lupe.zoom >= 4 && (
              <p className="stk-hint">
                {tr(
                  'Ab hier siehst du einzelne Bildpunkte. Feiner als das wird der Sticker nicht – er ist {STICKER_SIZE} Punkte breit.',
                  { STICKER_SIZE },
                )}
              </p>
            )}
          </>
        )}
        {tab === 'outline' && (
          <>
            <div className="stk-btn-row">
              <button
                type="button"
                className={`btn btn-sm ${doc.outline ? 'stk-chip-active' : ''}`}
                onClick={() => {
                  commit();
                  setDoc((value) => ({ ...value, outline: !value.outline }));
                }}
              >
                {doc.outline ? tr('✨ Weiße Kontur an') : tr('✨ Weiße Kontur aus')}
              </button>
            </div>
            <label className="stk-slider">
              <span>{tr('Stärke')}</span>
              <input
                type="range"
                min={2}
                max={26}
                value={doc.outlineWidth}
                disabled={!doc.outline}
                onChange={(event) => {
                  commit('outline-width');
                  const outlineWidth = Number(event.target.value);
                  setDoc((value) => ({ ...value, outlineWidth }));
                }}
              />
              <span className="stk-slider-value">{doc.outlineWidth}</span>
            </label>
            {/*
                Die Farbe des Saums. Der Ablauf konnte sie immer – sie stand
                nur als `255,255,255` fest im Zeichencode.
            */}
            {doc.outline && (
              <div className="stk-btn-row">
                {KONTUR_FARBEN.map((farbe) => (
                  <button
                    key={farbe.wert}
                    type="button"
                    aria-label={tr('Kontur {label}', { label: farbe.label })}
                    className={`stk-farbknopf ${doc.outlineColor === farbe.wert ? 'is-active' : ''}`}
                    style={{ background: farbe.wert }}
                    onClick={() => {
                      commit();
                      setDoc((value) => ({ ...value, outlineColor: farbe.wert }));
                    }}
                  />
                ))}
              </div>
            )}
            {/*
                Der Schatten: derselbe Ablauf wie die Kontur, nur versetzt und
                dunkel. Er hebt den Sticker von einem unruhigen Hintergrund ab,
                wo ein weisser Rand allein untergeht.
            */}
            <div className="stk-btn-row">
              <button
                type="button"
                className={`btn btn-sm ${doc.schatten ? 'stk-chip-active' : ''}`}
                onClick={() => {
                  commit();
                  setDoc((value) => ({
                    ...value,
                    schatten: value.schatten ? null : { ...SCHATTEN_VORGABE },
                  }));
                }}
              >
                {doc.schatten ? tr('🌑 Schatten an') : tr('🌑 Schatten aus')}
              </button>
            </div>
            {doc.schatten && (
              <>
                <label className="stk-slider">
                  <span>{tr('Weite')}</span>
                  <input
                    type="range"
                    min={2}
                    max={40}
                    value={doc.schatten.weite}
                    onChange={(event) => {
                      commit('schatten-weite');
                      const weite = Number(event.target.value);
                      setDoc((value) => ({
                        ...value,
                        schatten: value.schatten ? { ...value.schatten, weite } : value.schatten,
                      }));
                    }}
                  />
                  <span className="stk-slider-value">{doc.schatten.weite}</span>
                </label>
                <label className="stk-slider">
                  <span>{tr('Versatz')}</span>
                  <input
                    type="range"
                    min={0}
                    max={30}
                    value={doc.schatten.y}
                    onChange={(event) => {
                      commit('schatten-versatz');
                      const versatz = Number(event.target.value);
                      setDoc((value) => ({
                        ...value,
                        schatten: value.schatten
                          ? { ...value.schatten, x: Math.round(versatz / 2), y: versatz }
                          : value.schatten,
                      }));
                    }}
                  />
                  <span className="stk-slider-value">{doc.schatten.y}</span>
                </label>
              </>
            )}
          </>
        )}
        {tab === 'text' && (
          <>
            <div className="stk-btn-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={textHinzufuegen}
                data-tipp={tr('Legt einen Schriftzug an – du kannst ihn danach frei verschieben')}
              >
                {tr('＋ Text')}
              </button>
              {doc.texte.map((text, index) => (
                <button
                  key={text.id}
                  type="button"
                  className={`btn btn-sm ${text.id === aktiverText ? 'stk-chip-active' : ''}`}
                  onClick={() => setAktiverText(text.id)}
                  data-tipp={tr('Diesen Schriftzug bearbeiten')}
                >
                  {text.value.trim() || tr('Text {index}', { index: index + 1 })}
                </button>
              ))}
            </div>
            {!layer ? (
              <p className="stk-hint">
                {trx(
                  'Noch kein Text. <b>＋ Text</b> legt einen an – danach ziehst du ihn auf der Fläche dorthin, wo er stehen soll.',
                  { b: (x) => <b>{x}</b> },
                )}
              </p>
            ) : (
              <>
                <input
                  className="input"
                  value={layer.value}
                  maxLength={60}
                  placeholder={tr('Was soll dastehen?')}
                  aria-label={tr('Text')}
                  onChange={(event) => updateText({ value: event.target.value })}
                />
                <label className="stk-slider">
                  <span>{tr('Größe')}</span>
                  {/*
                    Der Regler reicht weiter, als man von Hand einstellen
                    würde – bis 400 statt bis 140.

                    Seit ein Schriftzug am Motiv hängt (`texteMitbewegen`),
                    wächst seine Grösse beim Heranzoomen mit. Bei der alten
                    Obergrenze stand der Regler danach am Anschlag, und der
                    erste Griff daran liess den Text auf 140 zurückspringen –
                    ein Wert, den niemand eingestellt hatte. Was darüber
                    hinausgeht, zeigt der Zahlenwert daneben weiterhin
                    richtig an, und `textMass` schrumpft ohnehin auf die
                    Fläche.
                  */}
                  <input
                    type="range"
                    min={8}
                    max={400}
                    value={Math.min(400, Math.round(layer.size))}
                    onChange={(event) => updateText({ size: Number(event.target.value) })}
                  />
                  <span className="stk-slider-value">{Math.round(layer.size)}</span>
                </label>
                <label className="stk-slider">
                  <span>{tr('Drehen')}</span>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    value={layer.drehung}
                    onChange={(event) => updateText({ drehung: Number(event.target.value) })}
                  />
                  <span className="stk-slider-value">{layer.drehung}°</span>
                </label>
                {/*
                    Die Schriftwahl – fünf Systemschriften, dieselben wie im
                    Fotoeditor. Für ein Meme ist die Schrift nicht Beiwerk:
                    Dasselbe Wort in „Rund" und in „Technisch" sagt zwei
                    verschiedene Dinge.
                */}
                <div className="stk-btn-row">
                  {STICKER_SCHRIFTEN.map((schrift) => (
                    <button
                      key={schrift.key}
                      type="button"
                      className={`btn btn-sm ${
                        (layer.schrift ?? 'system') === schrift.key ? 'stk-chip-active' : ''
                      }`}
                      style={{ fontFamily: schrift.stack }}
                      onClick={() => {
                        // Ein eigener Schritt – aber nur EINER: `updateText`
                        // legte hinter diesem `commit()` einen zweiten,
                        // gleichen an, und das erste ↶ tat sichtbar nichts.
                        commit();
                        const id = layer.id;
                        setDoc((value) => ({
                          ...value,
                          texte: value.texte.map((text) =>
                            text.id === id ? { ...text, schrift: schrift.key } : text,
                          ),
                        }));
                      }}
                    >
                      {schrift.label}
                    </button>
                  ))}
                </div>
                <div className="stk-btn-row">
                  {TEXT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`stk-swatch ${layer.color === color ? 'is-active' : ''}`}
                      style={{ background: color }}
                      onClick={() => updateText({ color })}
                      aria-label={tr('Textfarbe {color}', { color })}
                    />
                  ))}
                  <input
                    type="color"
                    className="stk-swatch stk-swatch-picker"
                    value={layer.color}
                    aria-label={tr('Eigene Textfarbe')}
                    onChange={(event) => updateText({ color: event.target.value })}
                  />
                  <button
                    type="button"
                    className={`btn btn-sm ${layer.outline ? 'stk-chip-active' : ''}`}
                    onClick={() => updateText({ outline: !layer.outline })}
                    data-tipp={tr(
                      'Ein Rand in der Gegenfarbe – damit der Text auf jedem Grund lesbar bleibt',
                    )}
                  >
                    {layer.outline ? tr('Kontur an') : tr('Kontur aus')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => textLoeschen(layer.id)}
                    aria-label={tr('Schriftzug entfernen')}
                    data-tipp={tr('Diesen Schriftzug entfernen')}
                  >
                    🗑
                  </button>
                </div>
                <p className="stk-hint">
                  {tr('Zieh den Text auf der Fläche dorthin, wo er stehen soll.')}
                </p>
              </>
            )}
          </>
        )}
      </div>
      <div className="stk-tabs" role="tablist" aria-label={tr('Werkzeuge')}>
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`stk-tab ${tab === item.key ? 'is-active' : ''}`}
            onClick={() => setTab(item.key)}
          >
            <span className="stk-tab-icon" aria-hidden="true">
              {item.icon}
            </span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>
      {busy && (
        <div className="stk-busy" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
        </div>
      )}
      {videoQuelle && (
        <VideoGifSheet
          video={videoQuelle}
          alsSticker={(blob) => void videoGifUebernehmen(blob)}
          stickerText={tr('😀 Damit weiterarbeiten')}
          onClose={() => setVideoQuelle(null)}
        />
      )}
      {result && (
        <SavePackSheet
          blob={result.blob}
          mime={result.mime}
          breite={result.breite}
          hoehe={result.hoehe}
          onClose={() => setResult(null)}
          vorgabePaket={zuletztPaket}
          onSaved={(pack) => {
            setResult(null);
            setZuletztPaket(pack.id);
            onSaved?.(pack);
            /*
             * Wartet noch etwas, bleibt das Studio offen und lädt das
             * nächste Bild. Erst wenn nichts mehr da ist, ist der Auftrag
             * erledigt – und dann geht es zu.
             */
            const naechste = warteschlange[0];
            if (naechste) {
              setWarteschlange((rest) => rest.slice(1));
              void naechstesBild(naechste, warteschlange.length - 1);
              return;
            }
            onClose();
          }}
        />
      )}
      <ConfirmDialog
        open={schliessFrage}
        title={tr('Sticker verwerfen?')}
        description={tr(
          'Freistellung, Striche und Schrift gehen verloren. Ein Modelllauf, der schon gerechnet hat, ist danach noch einmal fällig.',
        )}
        confirmLabel={tr('Verwerfen')}
        cancelLabel={tr('Weiter bearbeiten')}
        danger
        onCancel={() => setSchliessFrage(false)}
        onConfirm={() => {
          setSchliessFrage(false);
          onClose();
        }}
      />
      <ConfirmDialog
        open={quellWechsel !== null}
        title={tr('Von vorn anfangen?')}
        description={tr(
          'Freistellung, Striche und Schrift gehen dabei verloren – auch der Rückgängig-Verlauf.',
        )}
        confirmLabel={tr('Neu anfangen')}
        cancelLabel={tr('Weiter bearbeiten')}
        danger
        onCancel={() => setQuellWechsel(null)}
        onConfirm={() => {
          if (!quellWechsel) return;
          applySource(quellWechsel.quelle, quellWechsel.bewegteDatei);
          setTab(quellWechsel.reiter);
          setQuellWechsel(null);
        }}
      />
    </div>,
    document.body,
  );
}
