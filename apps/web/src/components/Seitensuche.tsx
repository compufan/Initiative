import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  aufklappen,
  MINDESTENS,
  suchBereich,
  sucheOeffnen,
  sucheSchliessen,
  treffer,
  useSeitensuche,
} from '../lib/seitensuche.js';
import { tr } from '../lib/sprache.js';
import { VorleseKnopf } from './VorleseKnopf.js';

const ALLE = 'suche-alle';
const EINER = 'suche-einer';

/** Einfärben ohne den Baum anzufassen – React merkt davon nichts. */
function faerben(bereiche: Range[], nr: number): void {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return;
  if (bereiche.length === 0) {
    CSS.highlights.delete(ALLE);
    CSS.highlights.delete(EINER);
    return;
  }
  const einer = new Highlight(...bereiche.slice(nr, nr + 1));
  einer.priority = 1;
  CSS.highlights.set(ALLE, new Highlight(...bereiche));
  CSS.highlights.set(EINER, einer);
}

/** Der Knopf im Kopf jeder Seite. */
export function SuchKnopf() {
  const offen = useSeitensuche((s) => s.offen);
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={tr('Auf dieser Seite suchen')}
      data-tipp={tr('Auf dieser Seite suchen')}
      aria-expanded={offen}
      data-testid="seitensuche-knopf"
      onClick={() => (offen ? sucheSchliessen() : sucheOeffnen())}
    >
      🔎
    </button>
  );
}

/** Derselbe Knopf im Kopf eines Blattes – nur, wo es etwas zu blättern gibt. */
export function BlattSuchKnopf() {
  const ref = useRef<HTMLSpanElement>(null);
  const [lang, setLang] = useState(false);
  useEffect(() => {
    const blatt = ref.current?.closest('[role="dialog"]');
    const rolle = blatt?.querySelector('.sheet-body, .modal-card');
    if (!rolle || typeof ResizeObserver === 'undefined') return undefined;
    const messen = () => setLang(rolle.scrollHeight > rolle.clientHeight * 1.4);
    messen();
    const waechter = new ResizeObserver(messen);
    waechter.observe(rolle);
    for (const kind of rolle.children) waechter.observe(kind);
    return () => waechter.disconnect();
  }, []);
  return (
    <span ref={ref}>
      {lang && (
        <>
          <VorleseKnopf />
          <SuchKnopf />
        </>
      )}
    </span>
  );
}

/** Die Suchleiste über allem. Strg+F öffnet sie; noch einmal Strg+F die des Browsers. */
export function Seitensuche() {
  const offen = useSeitensuche((s) => s.offen);
  const { pathname } = useLocation();

  useEffect(() => {
    const taste = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey)
        return;
      if (useSeitensuche.getState().offen || e.defaultPrevented) return;
      e.preventDefault();
      sucheOeffnen();
    };
    window.addEventListener('keydown', taste);
    return () => window.removeEventListener('keydown', taste);
  }, []);

  // Neue Seite, neue Suche – was sie aufgeklappt hatte, ist mit der alten fort.
  useEffect(() => sucheSchliessen, [pathname]);

  return offen ? <Leiste /> : null;
}

function Leiste() {
  const [text, setText] = useState('');
  const [bereiche, setBereiche] = useState<Range[]>([]);
  const [nr, setNr] = useState(0);
  const feld = useRef<HTMLInputElement>(null);
  const wort = text.trim();
  const sucht = wort.length >= MINDESTENS;

  const zeigen = useCallback((liste: Range[], i: number) => {
    const bereich = liste[i];
    if (!bereich) return;
    aufklappen(bereich);
    // Zwei Bilder später steht der aufgeklappte Bereich an seinem Platz.
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        bereich.startContainer.parentElement?.scrollIntoView({ block: 'center' }),
      ),
    );
  }, []);

  useEffect(() => {
    feld.current?.focus();
  }, []);
  useEffect(() => {
    useSeitensuche.setState({ sucht });
  }, [sucht]);

  // Neu suchen, wenn getippt wurde oder sich die Seite ändert (nachgeladen).
  const springen = useRef(false);
  useEffect(() => {
    if (!sucht) {
      setBereiche([]);
      setNr(0);
      return undefined;
    }
    springen.current = true;
    let uhr: number | undefined;
    const suchen = () => {
      const wurzel = suchBereich();
      const neu = wurzel ? treffer(wurzel, wort) : [];
      setBereiche(neu);
      if (springen.current && neu.length > 0) {
        springen.current = false;
        setNr(0);
        zeigen(neu, 0);
      } else setNr((n) => Math.max(0, Math.min(n, neu.length - 1)));
    };
    const bald = () => {
      window.clearTimeout(uhr);
      uhr = window.setTimeout(suchen, 200);
    };
    bald();
    const waechter = new MutationObserver((liste) => {
      const leiste = feld.current?.closest('.seitensuche');
      if (liste.some((m) => !leiste?.contains(m.target))) bald();
    });
    waechter.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => {
      window.clearTimeout(uhr);
      waechter.disconnect();
    };
  }, [wort, sucht, zeigen]);

  useEffect(() => faerben(bereiche, nr), [bereiche, nr]);
  useEffect(() => () => faerben([], 0), []);

  const weiter = (schritt: number) => {
    if (bereiche.length === 0) return;
    const ziel = (nr + schritt + bereiche.length) % bereiche.length;
    setNr(ziel);
    zeigen(bereiche, ziel);
  };

  return (
    <div
      className="seitensuche"
      role="search"
      aria-label={tr('Auf dieser Seite suchen')}
      data-suche-aus=""
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        sucheSchliessen();
      }}
    >
      <input
        ref={feld}
        className="input"
        type="text"
        enterKeyHint="search"
        autoComplete="off"
        placeholder={tr('Auf dieser Seite suchen')}
        aria-label={tr('Auf dieser Seite suchen')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          weiter(e.shiftKey ? -1 : 1);
        }}
      />
      <span className="seitensuche-zahl" role="status">
        {!sucht
          ? ''
          : bereiche.length === 0
            ? tr('Nichts')
            : tr('{nr} von {zahl}', { nr: nr + 1, zahl: bereiche.length })}
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-label={tr('Vorheriger Treffer')}
        disabled={bereiche.length === 0}
        onClick={() => weiter(-1)}
      >
        ↑
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label={tr('Nächster Treffer')}
        disabled={bereiche.length === 0}
        onClick={() => weiter(1)}
      >
        ↓
      </button>
      <VorleseKnopf immer />
      <button
        type="button"
        className="icon-btn"
        aria-label={tr('Suche schließen')}
        onClick={sucheSchliessen}
      >
        ✕
      </button>
    </div>
  );
}
