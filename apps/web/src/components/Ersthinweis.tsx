import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { alsGesehenMerken, schonGesehen } from '../lib/einmalHinweis.js';
import { tippLage, type TippLage } from './tippLage.js';
import { tr } from '../lib/sprache.js';

/**
 * Ein einmaliger Hinweis zu einer Halten-Geste.
 *
 * Für Knöpfe, bei denen langes Drücken die eigentliche Bedienung ist
 * (Mikrofon, Pressen-Steuerung, „Vorher“ im Foto-Editor). Ein Tipp per
 * Halten ginge dort nicht – das Halten gehört der Geste. Also erklärt ein
 * Kärtchen es beim ersten Mal, bis man es schliesst oder die Geste benutzt.
 *
 * Nur das ✕ fängt Zeiger; der Rest lässt sie durch (`pointer-events: none`
 * im CSS). Sonst läge das Kärtchen über der letzten Nachricht und schluckte
 * deren Tippen.
 */
export function useEinmalHinweis(name: string): [boolean, () => void] {
  const [offen, setOffen] = useState(() => !schonGesehen(name));
  const erledigt = useCallback(() => {
    alsGesehenMerken(name);
    setOffen(false);
  }, [name]);
  return [offen, erledigt];
}

interface Props {
  text: string;
  onSchliessen: () => void;
  /** Mit Anker schwebt das Kärtchen darüber (Portal), sonst steht es im Fluss. */
  anker?: RefObject<HTMLElement | null>;
  /** Zusätzliche Klasse, etwa um das Kärtchen absolut über einen Behälter zu legen. */
  klasse?: string;
}

export function Ersthinweis({ text, onSchliessen, anker, klasse }: Props) {
  const [lage, setLage] = useState<TippLage | null>(null);
  const eigen = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!anker) return;
    const messen = () => {
      const el = anker.current;
      if (!el) return;
      const k = el.getBoundingClientRect();
      setLage(
        tippLage(
          { links: k.left, oben: k.top, breite: k.width, hoehe: k.height },
          // Erst geschätzt, nach dem ersten Bild gemessen – wie beim Tipp.
          {
            breite: eigen.current?.offsetWidth ?? 240,
            hoehe: eigen.current?.offsetHeight ?? 64,
          },
          { breite: window.innerWidth, hoehe: window.innerHeight },
        ),
      );
    };
    messen();
    const bild = requestAnimationFrame(messen);
    window.addEventListener('resize', messen);
    return () => {
      cancelAnimationFrame(bild);
      window.removeEventListener('resize', messen);
    };
  }, [anker]);

  const karte = (
    <div
      ref={eigen}
      className={`ersthinweis${anker ? ' ersthinweis-schwebend' : ''}${klasse ? ` ${klasse}` : ''}`}
      role="note"
      style={anker && lage ? { left: lage.links, top: lage.oben } : undefined}
    >
      <span>{text}</span>
      <button
        type="button"
        className="ersthinweis-zu"
        aria-label={tr('Hinweis schliessen')}
        onClick={onSchliessen}
      >
        ✕
      </button>
    </div>
  );
  if (!anker) return karte;
  if (!lage) return null;
  return createPortal(karte, document.body);
}

/** Die kurze Erklärung oben in einem Menü, das langes Drücken geöffnet hat. */
export function HalteErklaerung({ id, children }: { id?: string; children: string }) {
  return (
    <p id={id} className="halte-erklaerung">
      {children}
    </p>
  );
}
