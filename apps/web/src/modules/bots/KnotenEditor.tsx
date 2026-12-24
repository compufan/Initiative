/**
 * Bots, Stufe 2: der Knoten-Editor für Fortgeschrittene – dieselben
 * Bausteine wie im Assistenten als verbindbare Kästchen auf einer Fläche.
 *
 * Bedienung: Tippen wählt ein Kästchen, langes Drücken (oder Doppelklick,
 * Enter) öffnet es zum Bearbeiten. „＋“ legt ein leeres Kästchen an (hinter
 * dem gewählten, schon verbunden) – die Art wählt man danach. Vom Ausgang
 * (unten) zum Kästchen ziehen verbindet; jeder Ausgang darf zu mehreren
 * Kästchen führen, jedes Kästchen mehrere Eingänge haben (Zusammenfluss:
 * „alle“ oder „mindestens eine“). Eine Linie antippen, dann löschen.
 *
 * Ohne Fremdbibliothek: Kästchen sind absolut gesetzte Elemente, Linien ein
 * SVG darunter, alles in einer Ebene mit `translate`/`scale`. Ziehen,
 * Verbinden, Verschieben und Pinch laufen über Zeiger-Ereignisse – dieselbe
 * Logik für Maus, Stift und Finger. Die Logik (Umwandeln, Prüfen, Anordnen,
 * Rückgängig) liegt in `@initiative/shared` (`botsGraph.ts`) und ist dort
 * getestet; hier steht nur die Oberfläche.
 *
 * WARUM zusätzlich eine Liste: Ein Graph allein per Maus schliesst alle aus,
 * die mit Tastatur oder Vorlesehilfe arbeiten. Die Liste darunter kann
 * alles, was die Fläche kann – Kästchen bearbeiten, entfernen und über
 * Auswahlfelder verbinden.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AKTION_AUSWAHL,
  ausgangKurz,
  ausgangText,
  BOT_GRENZEN,
  KNOTEN_BREITE,
  KNOTEN_HOEHE,
  START,
  aktionText,
  ausgaenge,
  ausloeserText,
  automatischAnordnen,
  bedingungText,
  eingaengeVon,
  eingangSetzen,
  graphPruefen,
  graphZuFluss,
  graphZuRegel,
  graphZusammenfassung,
  kantenSchluessel,
  knotenEntfernen,
  knotenErsetzen,
  knotenFinden,
  knotenHinzufuegen,
  knotenVerschieben,
  pfadHervorheben,
  regelZuGraph,
  rueckgaengig,
  trennen,
  verbinden,
  verbindungPruefen,
  verlaufNeu,
  verlaufSetzen,
  wiederholen,
  zieleVon,
  type Aktion,
  type AktionArt,
  type Ausgang,
  type BotGraph,
  type Eingang,
  type GraphKante,
  type GraphKnoten,
  type Lage,
  type Regel,
  type Verlauf,
} from '@initiative/shared';
import { toast } from '../../state/ui.js';
import {
  AktionFelder,
  AusloeserFelder,
  BEDINGUNG_AUSWAHL,
  BedingungWahl,
  neueBedingung,
} from './Felder.js';
import { tr } from '../../lib/sprache.js';

interface Props {
  regel: Regel;
  /** Durchlaufene Knoten des letzten Probelaufs. */
  pfad?: string[] | null;
  onChange: (regel: Regel, fehler: string | null) => void;
  /** Ein Teilablauf: Der Start ist kein Auslöser, nur der Anfang. */
  teilablauf?: boolean;
}

const ZOOM_MIN = 0.3;
const ZOOM_MAX = 2;

/** Wo eine Linie am Kästchen ansetzt (Weltkoordinaten). */
function anschluss(k: GraphKnoten, ausgang: Ausgang | 'eingang'): Lage {
  const { x, y } = k.lage;
  if (ausgang === 'eingang') return { x: x + KNOTEN_BREITE / 2, y };
  return { x: x + KNOTEN_BREITE * ausgangAnteil(k, ausgang), y: y + KNOTEN_HOEHE };
}

/** Wo ein Ausgang am unteren Rand sitzt (0…1): gleichmässig verteilt. */
function ausgangAnteil(k: GraphKnoten, ausgang: Ausgang): number {
  const alle = ausgaenge(k);
  const i = Math.max(0, alle.indexOf(ausgang));
  return (i + 1) / (alle.length + 1);
}

function linie(a: Lage, b: Lage): string {
  const dy = Math.max(40, Math.abs(b.y - a.y) / 2);
  return `M ${a.x} ${a.y} C ${a.x} ${a.y + dy}, ${b.x} ${b.y - dy}, ${b.x} ${b.y}`;
}

const satz = (t: string) => {
  const m = /^(.+?) der Bot(.*)$/.exec(t);
  return m ? tr('Der Bot {m}{m2}', { m: m[1], m2: m[2] }) : t;
};

/** Beschriftung eines Kästchens. */
export function knotenTitel(k: GraphKnoten): string {
  if (k.typ === 'ausloeser') return ausloeserText(k.ausloeser);
  if (k.typ === 'bedingung') {
    return `${k.nicht ? tr('Wenn NICHT') : tr('Wenn')} ${bedingungText(k.bedingung)}?`;
  }
  return satz(aktionText(k.aktion));
}

const SYMBOL: Record<GraphKnoten['typ'], string> = {
  ausloeser: '⚡',
  bedingung: '🔎',
  aktion: '▶',
};

type Ziehen =
  | { art: 'knoten'; id: string; start: Lage; maus: Lage; bewegt: boolean }
  | { art: 'linie'; von: string; ausgang: Ausgang; punkt: Lage }
  | { art: 'flaeche'; maus: Lage; pan: { x: number; y: number; zoom: number } };

export function KnotenEditor({ regel, pfad, onChange, teilablauf }: Props) {
  const [verlauf, setVerlauf] = useState<Verlauf<BotGraph>>(() => verlaufNeu(regelZuGraph(regel)));
  const graph = verlauf.jetzt;
  const [auswahl, setAuswahl] = useState<string | null>(null);
  /** Das Kästchen, dessen Felder offen sind (langes Drücken, Doppelklick). */
  const [offen, setOffen] = useState<string | null>(null);
  const letzterTipp = useRef<{ id: string; zeit: number } | null>(null);
  const langDruck = useRef<{ zeit: ReturnType<typeof setTimeout>; erledigt: boolean } | null>(null);
  const [kanteGewaehlt, setKanteGewaehlt] = useState<string | null>(null);
  const [ansicht, setAnsicht] = useState({ x: 40, y: 40, zoom: 1 });
  const [ziehen, setZiehen] = useState<Ziehen | null>(null);
  const [gross, setGross] = useState(false);
  const flaeche = useRef<HTMLDivElement>(null);
  const zeiger = useRef(new Map<number, Lage>());
  const pinch = useRef<{ abstand: number; zoom: number } | null>(null);
  const letzteAenderung = useRef<{ schluessel: string; zeit: number } | null>(null);
  const basis = useRef({ id: regel.id, name: regel.name, aktiv: regel.aktiv });
  basis.current = { id: regel.id, name: regel.name, aktiv: regel.aktiv };

  const pruefung = useMemo(() => graphPruefen(graph), [graph]);
  // Ein Teilablauf ist immer ein Ablauf mit Verbindungen (keine Kette).
  const ausGraph = useMemo(
    () => (teilablauf ? graphZuFluss : graphZuRegel)(graph, basis.current),
    [graph, teilablauf],
  );
  const zusammenfassung = useMemo(() => graphZusammenfassung(ausGraph), [ausGraph]);
  const hervor = useMemo(() => (pfad ? pfadHervorheben(graph, pfad) : null), [graph, pfad]);

  // Nach oben melden – mit der ersten Meldung, damit „Speichern“ sperrt.
  const melden = useRef(onChange);
  melden.current = onChange;
  useEffect(() => {
    const erste =
      pruefung.allgemein[0] ??
      Object.entries(pruefung.knoten).map(([id, f]) => {
        const k = knotenFinden(graph, id);
        return `${k ? `${tr('„{name}“', { name: knotenTitel(k).slice(0, 40) })}: ` : ''}${f[0]}`;
      })[0] ??
      null;
    melden.current({ ...ausGraph, name: basis.current.name, aktiv: basis.current.aktiv }, erste);
  }, [ausGraph, pruefung, graph]);

  /** Neuer Stand. Mit `schluessel` werden schnelle Tippschritte zu einem. */
  const aendern = useCallback((neu: BotGraph, schluessel?: string) => {
    const jetzt = Date.now();
    const zusammen =
      schluessel &&
      letzteAenderung.current?.schluessel === schluessel &&
      jetzt - letzteAenderung.current.zeit < 1500;
    letzteAenderung.current = schluessel ? { schluessel, zeit: jetzt } : null;
    setVerlauf((v) => (zusammen ? { ...v, jetzt: neu, nachher: [] } : verlaufSetzen(v, neu)));
  }, []);

  /* ---------- Ansicht ---------- */

  const einpassen = useCallback(
    (g: BotGraph = graph) => {
      const el = flaeche.current;
      if (!el || g.knoten.length === 0) return;
      const lagen = [...g.knoten.map((k) => k.lage), ...(g.weitere ?? []).map((w) => w.lage)];
      const xs = lagen.map((l) => l.x);
      const ys = lagen.map((l) => l.y);
      const minX = Math.min(...xs) - 30;
      const minY = Math.min(...ys) - 30;
      const breite = Math.max(...xs) + KNOTEN_BREITE + 30 - minX;
      const hoehe = Math.max(...ys) + KNOTEN_HOEHE + 50 - minY;
      const w = el.clientWidth || 340;
      const h = el.clientHeight || 400;
      const zoom = Math.max(ZOOM_MIN, Math.min(1, w / breite, h / hoehe));
      setAnsicht({
        zoom,
        x: (w - breite * zoom) / 2 - minX * zoom,
        y: Math.max(0, (h - hoehe * zoom) / 2) - minY * zoom,
      });
    },
    [graph],
  );

  useLayoutEffect(() => {
    einpassen();
    // Nur beim ersten Zeigen und beim Umschalten der Grösse.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gross]);

  function zoomUm(faktor: number, um?: Lage) {
    const el = flaeche.current;
    const mitte = um ?? { x: (el?.clientWidth ?? 300) / 2, y: (el?.clientHeight ?? 300) / 2 };
    setAnsicht((a) => {
      const zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, a.zoom * faktor));
      const f = zoom / a.zoom;
      return { zoom, x: mitte.x - (mitte.x - a.x) * f, y: mitte.y - (mitte.y - a.y) * f };
    });
  }

  // Mausrad: zoomen um den Zeiger. Nicht-passiv, sonst scrollt das Blatt mit.
  useEffect(() => {
    const el = flaeche.current;
    if (!el) return;
    const rad = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomUm(Math.exp(-e.deltaY * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top });
    };
    el.addEventListener('wheel', rad, { passive: false });
    return () => el.removeEventListener('wheel', rad);
  }, []);

  function welt(e: { clientX: number; clientY: number }): Lage {
    const r = flaeche.current!.getBoundingClientRect();
    return {
      x: (e.clientX - r.left - ansicht.x) / ansicht.zoom,
      y: (e.clientY - r.top - ansicht.y) / ansicht.zoom,
    };
  }

  /* ---------- Zeiger ---------- */

  function zeigerRunter(e: React.PointerEvent<HTMLDivElement>) {
    zeiger.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    flaeche.current?.setPointerCapture?.(e.pointerId);
    if (zeiger.current.size === 2) {
      // Zweiter Finger: Pinch statt Ziehen.
      const [a, b] = [...zeiger.current.values()];
      pinch.current = { abstand: Math.hypot(a!.x - b!.x, a!.y - b!.y), zoom: ansicht.zoom };
      // Lag der erste Finger auf einem Kästchen, liefe sonst dessen langes
      // Drücken weiter und öffnete es mitten im Zoomen.
      langDruckAus();
      langDruck.current = null;
      setZiehen(null);
      return;
    }
    const ziel = e.target as HTMLElement;
    // Eine Linie antippen wählt sie (das `click` ginge wegen der
    // Zeiger-Erfassung an die Fläche, darum hier).
    const weiterer = ziel.closest<HTMLElement>('[data-weiterer]');
    if (weiterer) {
      setAuswahl(START);
      setOffen(START);
      return;
    }
    const linieUnter = ziel.closest<SVGGElement>('[data-kante]');
    if (linieUnter) {
      setKanteGewaehlt(linieUnter.dataset.kante ?? null);
      return;
    }
    const port = ziel.closest<HTMLElement>('[data-ausgang]');
    const kaestchen = ziel.closest<HTMLElement>('[data-knoten]');
    if (port && kaestchen) {
      e.preventDefault();
      setZiehen({
        art: 'linie',
        von: kaestchen.dataset.knoten!,
        ausgang: port.dataset.ausgang as Ausgang,
        punkt: welt(e),
      });
    } else if (kaestchen && !ziel.closest('button')) {
      const k = knotenFinden(graph, kaestchen.dataset.knoten!);
      if (k) {
        setZiehen({ art: 'knoten', id: k.id, start: k.lage, maus: welt(e), bewegt: false });
        // Langes Drücken ohne Bewegung: bearbeiten.
        langDruckAus();
        const lang = {
          erledigt: false,
          zeit: setTimeout(() => {
            lang.erledigt = true;
            setAuswahl(k.id);
            setOffen(k.id);
          }, 500),
        };
        langDruck.current = lang;
      }
    } else if (!kaestchen && !ziel.closest('.kn-kante')) {
      setKanteGewaehlt(null);
      setZiehen({ art: 'flaeche', maus: { x: e.clientX, y: e.clientY }, pan: ansicht });
    }
  }

  function zeigerBewegt(e: React.PointerEvent<HTMLDivElement>) {
    if (!zeiger.current.has(e.pointerId)) return;
    zeiger.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && zeiger.current.size >= 2) {
      const [a, b] = [...zeiger.current.values()];
      const abstand = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const r = flaeche.current!.getBoundingClientRect();
      const mitte = { x: (a!.x + b!.x) / 2 - r.left, y: (a!.y + b!.y) / 2 - r.top };
      const ziel = (pinch.current.zoom * abstand) / Math.max(1, pinch.current.abstand);
      zoomUm(ziel / ansicht.zoom, mitte);
      return;
    }
    if (!ziehen) return;
    if (ziehen.art === 'flaeche') {
      setAnsicht({
        ...ziehen.pan,
        x: ziehen.pan.x + e.clientX - ziehen.maus.x,
        y: ziehen.pan.y + e.clientY - ziehen.maus.y,
      });
    } else if (ziehen.art === 'linie') {
      setZiehen({ ...ziehen, punkt: welt(e) });
    } else {
      const p = welt(e);
      const dx = p.x - ziehen.maus.x;
      const dy = p.y - ziehen.maus.y;
      if (!ziehen.bewegt && Math.hypot(dx, dy) < 4) return;
      if (langDruck.current?.erledigt) return;
      langDruckAus();
      setZiehen({ ...ziehen, bewegt: true });
      setVerlauf((v) => ({
        ...v,
        jetzt: knotenVerschieben(v.jetzt, ziehen.id, {
          x: ziehen.start.x + dx,
          y: ziehen.start.y + dy,
        }),
      }));
    }
  }

  function langDruckAus() {
    if (langDruck.current) clearTimeout(langDruck.current.zeit);
  }

  function zeigerHoch(e: React.PointerEvent<HTMLDivElement>) {
    const lang = langDruck.current?.erledigt ?? false;
    langDruckAus();
    langDruck.current = null;
    zeiger.current.delete(e.pointerId);
    if (zeiger.current.size < 2) pinch.current = null;
    const z = ziehen;
    setZiehen(null);
    if (!z) return;
    if (z.art === 'linie') {
      const unter = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>('[data-knoten]');
      const nach = unter?.dataset.knoten;
      if (!nach) return;
      const fehler = verbindungPruefen(graph, z.von, z.ausgang, nach);
      if (fehler) toast(fehler, 'error');
      else aendern(verbinden(graph, z.von, z.ausgang, nach));
    } else if (z.art === 'knoten') {
      if (z.bewegt) {
        // Das Verschieben war vorläufig (ohne Verlauf) – jetzt ein Schritt.
        setVerlauf((v) => {
          const vorher = knotenVerschieben(v.jetzt, z.id, z.start);
          return { vorher: [...v.vorher, vorher].slice(-100), jetzt: v.jetzt, nachher: [] };
        });
      } else if (!lang) {
        // Doppelklick selbst erkennen: Mit Zeiger-Erfassung landet das
        // `dblclick` auf der Fläche, nicht auf dem Kästchen.
        const jetzt = Date.now();
        const vorher = letzterTipp.current;
        letzterTipp.current = { id: z.id, zeit: jetzt };
        setAuswahl(z.id);
        if (vorher && vorher.id === z.id && jetzt - vorher.zeit < 400) {
          letzterTipp.current = null;
          setOffen(z.id);
        }
      }
    }
  }

  /* ---------- Bearbeiten ---------- */

  function hinzufuegen(wert: string, anhaengen = false) {
    if (!wert) return;
    const [typ, art] = wert.split(':');
    const neu =
      typ === 'bedingung'
        ? (() => {
            const b = neueBedingung(art!);
            return b ? ({ typ: 'bedingung', bedingung: b } as const) : null;
          })()
        : (() => {
            if (art === 'leer')
              return { typ: 'aktion', aktion: { art: 'senden', text: '' } } as const;
            const w = AKTION_AUSWAHL.find((x) => x.art === art);
            return w ? ({ typ: 'aktion', aktion: w.neu() } as const) : null;
          })();
    if (!neu) return;
    if (graph.knoten.length - 1 >= BOT_GRENZEN.aktionen) {
      toast(
        tr('Höchstens {aktionen} Kästchen je Regel', { aktionen: BOT_GRENZEN.aktionen }),
        'error',
      );
      return;
    }
    // Unter das gewählte Kästchen (und gleich damit verbunden) – oder unter das unterste.
    const bei = auswahl ? knotenFinden(graph, auswahl) : undefined;
    const lage = bei
      ? {
          x: bei.lage.x + 40 * (zieleVon(graph, bei.id, ausgaenge(bei)[0]!).length % 4),
          y: bei.lage.y + 130,
        }
      : undefined;
    let { graph: g, id } = knotenHinzufuegen(graph, neu, lage);
    if (bei && anhaengen) g = verbinden(g, bei.id, ausgaenge(bei)[0]!, id);
    aendern(g);
    setAuswahl(id);
    setOffen(id);
  }

  function entfernen(id: string) {
    if (id === START) return;
    aendern(knotenEntfernen(graph, id));
    if (auswahl === id) setAuswahl(null);
    if (offen === id) setOffen(null);
  }

  function verbindungSetzen(von: string, ausgang: Ausgang, nach: string) {
    if (!nach) return;
    const fehler = verbindungPruefen(graph, von, ausgang, nach);
    if (fehler) toast(fehler, 'error');
    else aendern(verbinden(graph, von, ausgang, nach));
  }

  function kanteLoeschen() {
    const k = graph.kanten.find((x) => kantenSchluessel(x) === kanteGewaehlt);
    if (k) aendern(trennen(graph, k.von, k.ausgang, k.nach));
    setKanteGewaehlt(null);
  }

  function tasten(e: React.KeyboardEvent) {
    const strg = e.ctrlKey || e.metaKey;
    const imFeld = (e.target as HTMLElement).closest('input, textarea, select');
    if (strg && e.key.toLowerCase() === 'z' && !imFeld) {
      e.preventDefault();
      setVerlauf((v) => (e.shiftKey ? wiederholen(v) : rueckgaengig(v)));
    } else if (strg && e.key.toLowerCase() === 'y' && !imFeld) {
      e.preventDefault();
      setVerlauf(wiederholen);
    }
  }

  const gewaehlt = offen ? knotenFinden(graph, offen) : undefined;
  const nummer = new Map(ausGraph.aktionen.map((a, i) => [a.id, i + 1]));
  const voll = graph.knoten.length - 1 >= BOT_GRENZEN.aktionen;

  /* ---------- Darstellung ---------- */

  const kanten = graph.kanten
    .map((k) => {
      const a = knotenFinden(graph, k.von);
      const b = knotenFinden(graph, k.nach);
      return a && b ? { k, von: anschluss(a, k.ausgang), nach: anschluss(b, 'eingang') } : null;
    })
    .filter((x): x is { k: GraphKante; von: Lage; nach: Lage } => x !== null);

  const vorschau =
    ziehen?.art === 'linie'
      ? (() => {
          const k = knotenFinden(graph, ziehen.von);
          return k ? linie(anschluss(k, ziehen.ausgang), ziehen.punkt) : null;
        })()
      : null;

  return (
    <div
      className={`stack kn-editor${gross ? ' kn-gross' : ''}`}
      onKeyDown={tasten}
      aria-label={tr('Knoten-Editor')}
      role="group"
    >
      <p className="muted bot-hinweis kn-handy-hinweis">
        {tr(
          'Tipp: Auf einem grossen Bildschirm ist der Knoten-Editor bequemer. Darunter steht alles auch als Liste.',
        )}
      </p>
      <div className="row kn-werkzeuge" role="toolbar" aria-label={tr('Werkzeuge')}>
        <select
          className="select kn-palette"
          aria-label={tr('Kästchen hinzufügen')}
          value=""
          onChange={(e) => hinzufuegen(e.target.value)}
        >
          <option value="">{tr('Kästchen nach Art …')}</option>
          <optgroup label={tr('Bedingung (Ausgang ja / nein)')}>
            {BEDINGUNG_AUSWAHL.map((b) => (
              <option key={b.art} value={`bedingung:${b.art}`} disabled={voll}>
                {b.label}
              </option>
            ))}
          </optgroup>
          <optgroup label={tr('Schritt')}>
            {AKTION_AUSWAHL.map((a) => (
              <option key={a.art} value={`aktion:${a.art}`} disabled={voll}>
                {a.label}
              </option>
            ))}
          </optgroup>
        </select>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          aria-label={tr('Neues Kästchen')}
          data-tipp={tr('Leeres Kästchen hinter dem gewählten – Art danach wählen')}
          disabled={voll}
          onClick={() => hinzufuegen('aktion:leer', true)}
        >
          ＋
        </button>
        {auswahl && auswahl !== offen && (
          <button type="button" className="btn btn-sm" onClick={() => setOffen(auswahl)}>
            {tr('Bearbeiten')}
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Rückgängig')}
          data-tipp={tr('Rückgängig (Strg+Z)')}
          disabled={verlauf.vorher.length === 0}
          onClick={() => setVerlauf(rueckgaengig)}
        >
          ↶
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Wiederholen')}
          data-tipp={tr('Wiederholen (Strg+Y)')}
          disabled={verlauf.nachher.length === 0}
          onClick={() => setVerlauf(wiederholen)}
        >
          ↷
        </button>
        <button
          type="button"
          className="btn btn-sm"
          data-tipp={tr('Ordnet alle Kästchen von oben nach unten')}
          onClick={() => {
            const g = automatischAnordnen(graph);
            aendern(g);
            einpassen(g);
          }}
        >
          {tr('Anordnen')}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Verkleinern')}
          onClick={() => zoomUm(1 / 1.2)}
        >
          −
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Vergrössern')}
          onClick={() => zoomUm(1.2)}
        >
          ＋
        </button>
        <button type="button" className="btn btn-sm" onClick={() => einpassen()}>
          {tr('Einpassen')}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          aria-pressed={gross}
          onClick={() => setGross((g) => !g)}
        >
          {gross ? tr('Verkleinern') : tr('Vollbild')}
        </button>
        {kanteGewaehlt && (
          <button type="button" className="btn btn-sm btn-danger" onClick={kanteLoeschen}>
            {tr('Verbindung löschen')}
          </button>
        )}
      </div>
      <div className="kn-arbeit">
        <div
          ref={flaeche}
          className="kn-flaeche"
          data-testid="kn-flaeche"
          style={{
            backgroundSize: `${20 * ansicht.zoom}px ${20 * ansicht.zoom}px`,
            backgroundPosition: `${ansicht.x}px ${ansicht.y}px`,
          }}
          onPointerDown={zeigerRunter}
          onPointerMove={zeigerBewegt}
          onPointerUp={zeigerHoch}
          onPointerCancel={zeigerHoch}
        >
          <div
            className="kn-ebene"
            style={{
              transform: `translate(${ansicht.x}px, ${ansicht.y}px) scale(${ansicht.zoom})`,
            }}
          >
            <svg className="kn-linien" width="1" height="1" aria-hidden="true">
              <defs>
                <marker
                  id="kn-pfeil"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="7"
                  markerHeight="7"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
                </marker>
              </defs>
              {kanten.map(({ k, von, nach }) => {
                const s = kantenSchluessel(k);
                const klasse = [
                  'kn-kante',
                  `kn-kante-${k.ausgang}`,
                  hervor?.kanten.has(s) ? 'kn-pfad' : '',
                  kanteGewaehlt === s ? 'kn-gewaehlt' : '',
                ].join(' ');
                const d = linie(von, nach);
                return (
                  <g key={s} className={klasse} data-kante={s}>
                    <path d={d} className="kn-kante-treffer" />
                    <path d={d} className="kn-kante-linie" markerEnd="url(#kn-pfeil)" />
                    {ausgangKurz(k.ausgang) && (
                      <text x={von.x} y={von.y + 16} textAnchor="middle" className="kn-kante-text">
                        {ausgangKurz(k.ausgang)}
                      </text>
                    )}
                  </g>
                );
              })}
              {vorschau && <path d={vorschau} className="kn-kante-linie kn-vorschau" />}
              {(() => {
                const start = knotenFinden(graph, START);
                return start
                  ? (graph.weitere ?? []).map((w, i) => (
                      <path
                        key={`w${i}`}
                        d={linie(
                          { x: w.lage.x + KNOTEN_BREITE / 2, y: w.lage.y + KNOTEN_HOEHE },
                          { x: start.lage.x + KNOTEN_BREITE / 2, y: start.lage.y },
                        )}
                        className="kn-kante-linie kn-vorschau"
                      />
                    ))
                  : null;
              })()}
            </svg>
            {(graph.weitere ?? []).map((w, i) => (
              <div
                key={`weiterer-${i}`}
                className="kn-knoten kn-ausloeser kn-weiterer"
                data-weiterer={i}
                style={{ left: w.lage.x, top: w.lage.y }}
                tabIndex={0}
                role="button"
                aria-label={tr('Weiterer Auslöser: {ausloeserText}', {
                  ausloeserText: ausloeserText(w.ausloeser),
                })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setAuswahl(START);
                    setOffen(START);
                  }
                }}
              >
                <span className="kn-kopf">
                  <span aria-hidden="true">⚡</span>
                  <span className="kn-nummer">{tr('oder')}</span>
                </span>
                <span className="kn-titel">{ausloeserText(w.ausloeser)}</span>
              </div>
            ))}
            {graph.knoten.map((k) => {
              const fehler = pruefung.knoten[k.id];
              const klasse = [
                'kn-knoten',
                `kn-${k.typ}`,
                auswahl === k.id ? 'kn-gewaehlt' : '',
                fehler ? 'kn-hat-fehler' : '',
                hervor?.knoten.has(k.id) ? 'kn-pfad' : '',
                k.typ === 'aktion' && (k.aktion.art === 'warten' || k.aktion.art === 'verzoegern')
                  ? 'kn-pause'
                  : '',
              ].join(' ');
              const titel =
                k.typ !== 'ausloeser'
                  ? knotenTitel(k)
                  : teilablauf
                    ? tr('Start des Teilablaufs')
                    : (graph.weitere?.length ?? 0) > 0
                      ? tr('{knotenTitel} – oder {anzahl} weitere', {
                          knotenTitel: knotenTitel(k),
                          anzahl: graph.weitere!.length,
                        })
                      : knotenTitel(k);
              const ein = eingaengeVon(graph, k.id).length;
              const fluss =
                ein > 1 && k.typ !== 'ausloeser' ? (k.eingang === 'eine' ? 'ODER' : 'UND') : null;
              return (
                <div
                  key={k.id}
                  className={klasse}
                  data-knoten={k.id}
                  style={{ left: k.lage.x, top: k.lage.y }}
                  tabIndex={0}
                  role="button"
                  aria-label={`${titel}${fluss ? tr(' – Zusammenfluss {fluss}', { fluss }) : ''}${fehler ? tr(' – Fehler: {fehler}', { fehler: fehler.join(', ') }) : ''}`}
                  onDoubleClick={() => {
                    setAuswahl(k.id);
                    setOffen(k.id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setAuswahl(k.id);
                      setOffen(k.id);
                    } else if (e.key === 'Delete' || e.key === 'Backspace') {
                      e.preventDefault();
                      entfernen(k.id);
                    }
                  }}
                >
                  {k.typ !== 'ausloeser' && <span className="kn-eingang" aria-hidden="true" />}
                  <span className="kn-kopf">
                    <span aria-hidden="true">{SYMBOL[k.typ]}</span>
                    {k.typ === 'aktion' && nummer.has(k.id) && (
                      <span className="kn-nummer">{nummer.get(k.id)}</span>
                    )}
                    {fluss && (
                      <span
                        className="kn-fluss"
                        data-tipp={
                          fluss === 'UND'
                            ? tr('Läuft erst, wenn alle Eingänge angekommen sind')
                            : tr('Läuft, sobald ein Eingang ankommt')
                        }
                      >
                        {fluss}
                      </span>
                    )}
                    {fehler && (
                      <span className="kn-warnung" aria-hidden="true">
                        ⚠
                      </span>
                    )}
                  </span>
                  <span className="kn-titel">{titel}</span>
                  {ausgaenge(k).map((a) => (
                    <span
                      key={a}
                      className={`kn-ausgang kn-ausgang-${a}`}
                      style={{ left: `${ausgangAnteil(k, a) * 100}%` }}
                      data-ausgang={a}
                      data-tipp={tr('Ziehen zum Verbinden ({ausgangText})', {
                        ausgangText: ausgangText(a, k),
                      })}
                      aria-hidden="true"
                    />
                  ))}
                  {fehler && (
                    <span className="kn-fehler" role="note">
                      {fehler[0]}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {gewaehlt && (
          <KnotenBlatt
            knoten={gewaehlt}
            eingaenge={eingaengeVon(graph, gewaehlt.id).length}
            fehler={pruefung.knoten[gewaehlt.id] ?? []}
            onChange={(neu) => aendern(knotenErsetzen(graph, neu), `feld:${neu.id}`)}
            onEingang={(e) => aendern(eingangSetzen(graph, gewaehlt.id, e))}
            onEntfernen={() => entfernen(gewaehlt.id)}
            onSchliessen={() => setOffen(null)}
            teilablauf={teilablauf}
            weitere={graph.weitere ?? []}
            onWeitere={(weitere) =>
              aendern({ ...graph, weitere: weitere.length > 0 ? weitere : undefined }, 'weitere')
            }
          />
        )}
      </div>
      {pruefung.allgemein.map((f) => (
        <p key={f} className="bot-fehler" role="alert">
          {f}
        </p>
      ))}
      <section className="kn-zusammenfassung" aria-label={tr('Zusammenfassung in Klartext')}>
        <span className="bot-label">{tr('So läuft die Regel')}</span>
        {zusammenfassung.map((z, i) => (
          <p key={i} className={i === 0 ? 'bot-satz' : 'kn-schritt'}>
            {z}
          </p>
        ))}
      </section>
      <details className="kn-liste-rahmen">
        <summary className="bot-label">{tr('Kästchen als Liste (Tastatur)')}</summary>
        <ol className="kn-liste" aria-label={tr('Kästchen')}>
          {graph.knoten.map((k) => (
            <li key={k.id} className="kn-liste-eintrag" data-liste-knoten={k.id}>
              <div className="row row-between">
                <span>
                  {SYMBOL[k.typ]}
                  {knotenTitel(k)}
                </span>
                <span className="row">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setAuswahl(k.id);
                      setOffen(k.id);
                    }}
                  >
                    {tr('Bearbeiten')}
                  </button>
                  {k.id !== START && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={tr('„{knotenTitel}“ entfernen', {
                        knotenTitel: knotenTitel(k).slice(0, 40),
                      })}
                      onClick={() => entfernen(k.id)}
                    >
                      {tr('Entfernen')}
                    </button>
                  )}
                </span>
              </div>
              {pruefung.knoten[k.id]?.map((f) => (
                <p key={f} className="bot-fehler">
                  {f}
                </p>
              ))}
              {ausgaenge(k).map((a) => (
                <div key={a} className="bot-feld">
                  <span>{ausgangText(a, k)} →</span>
                  {zieleVon(graph, k.id, a).map((z) => {
                    const ziel = knotenFinden(graph, z);
                    const name = ziel ? knotenTitel(ziel).slice(0, 60) : z;
                    return (
                      <span key={z} className="row kn-ziel">
                        <span>{name}</span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          aria-label={tr('Verbindung zu „{name}“ lösen', {
                            name: name.slice(0, 40),
                          })}
                          onClick={() => aendern(trennen(graph, k.id, a, z))}
                        >
                          ✕
                        </button>
                      </span>
                    );
                  })}
                  <select
                    className="select"
                    aria-label={tr('{ausgangText}: Ziel von „{knotenTitel}“ hinzufügen', {
                      ausgangText: ausgangText(a, k),
                      knotenTitel: knotenTitel(k).slice(0, 40),
                    })}
                    value=""
                    onChange={(e) => verbindungSetzen(k.id, a, e.target.value)}
                  >
                    <option value="">{tr('＋ Verbindung zu …')}</option>
                    {graph.knoten
                      .filter((z) => verbindungPruefen(graph, k.id, a, z.id) === null)
                      .map((z) => (
                        <option key={z.id} value={z.id}>
                          {knotenTitel(z).slice(0, 60)}
                        </option>
                      ))}
                  </select>
                </div>
              ))}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

/** Das Seitenblatt eines Kästchens: dieselben Felder wie im Assistenten. */
function KnotenBlatt({
  knoten: k,
  eingaenge,
  fehler,
  onChange,
  onEingang,
  onEntfernen,
  onSchliessen,
  teilablauf,
  weitere,
  onWeitere,
}: {
  knoten: GraphKnoten;
  eingaenge: number;
  fehler: string[];
  onChange: (k: GraphKnoten) => void;
  onEingang: (e: Eingang) => void;
  onEntfernen: () => void;
  onSchliessen: () => void;
  teilablauf?: boolean;
  weitere: NonNullable<BotGraph['weitere']>;
  onWeitere: (w: NonNullable<BotGraph['weitere']>) => void;
}) {
  const artWert = k.typ === 'bedingung' ? 'bedingung' : k.typ === 'aktion' ? k.aktion.art : '';
  const artWechseln = (art: string) => {
    if (k.typ === 'ausloeser') return;
    const lage = k.lage;
    const eingang = k.eingang === 'eine' ? { eingang: 'eine' as const } : {};
    if (art === 'bedingung') {
      onChange({
        id: k.id,
        typ: 'bedingung',
        lage,
        bedingung: neueBedingung('nachricht')!,
        ...eingang,
      });
      return;
    }
    const neu = AKTION_AUSWAHL.find((x) => x.art === art)?.neu();
    if (neu) onChange({ id: k.id, typ: 'aktion', lage, aktion: neu, ...eingang });
  };
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('select, input, textarea')?.focus();
  }, [k.id]);
  return (
    <aside
      ref={ref}
      className="card stack kn-blatt"
      aria-label={tr('Kästchen bearbeiten')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          // Nur das Seitenblatt schliessen, nicht das Bots-Blatt dahinter
          // (`dialogVerlauf` überspringt ein schon verbrauchtes Esc).
          e.preventDefault();
          e.stopPropagation();
          onSchliessen();
        }
      }}
    >
      <div className="row row-between">
        <span className="bot-label">
          {k.typ === 'ausloeser'
            ? tr('Wenn …')
            : k.typ === 'bedingung'
              ? tr('Bedingung')
              : tr('Schritt')}
        </span>
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Schliessen')}
          onClick={onSchliessen}
        >
          ✕
        </button>
      </div>
      {k.typ === 'ausloeser' && teilablauf && (
        <p className="muted bot-hinweis">
          {tr(
            'Ein Teilablauf hat keinen Auslöser: Er läuft, wenn eine Regel „Teilablauf ausführen“ oder „Für jeden Eintrag“ ihn aufruft.',
          )}
        </p>
      )}
      {k.typ === 'ausloeser' && !teilablauf && (
        <>
          <AusloeserFelder
            ausloeser={k.ausloeser}
            onChange={(a) => onChange({ ...k, ausloeser: a })}
          />
          {weitere.map((w, i) => (
            <fieldset
              key={i}
              className="stack bot-weiterer"
              aria-label={tr('Auslöser {i}', { i: i + 2 })}
            >
              <div className="row row-between">
                <span className="bot-label">{tr('oder Auslöser {i}', { i: i + 2 })}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={tr('Auslöser {i} entfernen', { i: i + 2 })}
                  onClick={() => onWeitere(weitere.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              </div>
              <AusloeserFelder
                ausloeser={w.ausloeser}
                onChange={(a) =>
                  onWeitere(weitere.map((x, j) => (j === i ? { ...x, ausloeser: a } : x)))
                }
              />
            </fieldset>
          ))}
          {weitere.length < BOT_GRENZEN.ausloeser - 1 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                onWeitere([
                  ...weitere,
                  {
                    ausloeser: { art: 'befehl', befehl: 'start' },
                    lage: {
                      x: k.lage.x - (weitere.length + 1) * 240,
                      y: k.lage.y - 40,
                    },
                  },
                ])
              }
            >
              {tr('＋ Weiterer Auslöser (jeder startet die Regel)')}
            </button>
          )}
        </>
      )}
      {k.typ !== 'ausloeser' && (
        <select
          className="select"
          aria-label={tr('Art des Kästchens')}
          value={artWert}
          onChange={(e) => artWechseln(e.target.value)}
        >
          <option value="bedingung">{tr('Bedingung (ja / nein)')}</option>
          <optgroup label={tr('Schritt')}>
            {AKTION_AUSWAHL.map((a) => (
              <option key={a.art} value={a.art}>
                {a.label}
              </option>
            ))}
          </optgroup>
        </select>
      )}
      {k.typ === 'bedingung' && (
        <>
          <BedingungWahl
            bedingung={k.bedingung}
            onChange={(b) => onChange({ ...k, bedingung: b })}
          />
          <label className="row bot-haken">
            <input
              type="checkbox"
              checked={!!k.nicht}
              onChange={(e) => {
                const { nicht: _n, ...rest } = k;
                onChange(e.target.checked ? { ...rest, nicht: true } : rest);
              }}
            />
            <span>{tr('Umdrehen (NICHT): ja, wenn die Bedingung nicht zutrifft')}</span>
          </label>
        </>
      )}
      {k.typ === 'aktion' && (
        <>
          <AktionFelder
            aktion={{ ...k.aktion, id: k.id } as Aktion}
            onChange={(a) => {
              const { id: _id, ...inhalt } = a;
              onChange({ ...k, aktion: inhalt as AktionArt });
            }}
          />
        </>
      )}
      {k.typ !== 'ausloeser' && eingaenge > 1 && (
        <label className="bot-feld">
          <span>{tr('Zusammenfluss ({eingaenge} Eingänge)', { eingaenge })}</span>
          <select
            className="select"
            aria-label={tr('Zusammenfluss')}
            value={k.eingang ?? 'alle'}
            onChange={(e) => onEingang(e.target.value as Eingang)}
          >
            <option value="alle">{tr('alle (UND) – erst wenn alle Wege angekommen sind')}</option>
            <option value="eine">{tr('mindestens eine (ODER) – sobald ein Weg ankommt')}</option>
          </select>
        </label>
      )}
      {fehler.map((f) => (
        <p key={f} className="bot-fehler" role="alert">
          {f}
        </p>
      ))}
      <div className="row bot-knoepfe">
        {k.id !== START && (
          <button type="button" className="btn btn-sm btn-danger" onClick={onEntfernen}>
            {tr('Kästchen entfernen')}
          </button>
        )}
        <button type="button" className="btn btn-sm btn-primary" onClick={onSchliessen}>
          {tr('Fertig')}
        </button>
      </div>
    </aside>
  );
}
