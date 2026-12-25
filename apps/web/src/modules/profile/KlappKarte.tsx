import { useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { create } from 'zustand';
import { Klappbar } from '../../components/Klappbar.js';
import { tr } from '../../lib/sprache.js';

/**
 * Eine Karte der Einstellungen, zugeklappt nur ihre Überschrift.
 *
 * Was offen ist, merkt sich das Gerät. Ein Link auf die Karte
 * (`/profil/einstellungen#email`) klappt sie auf.
 */
const SCHLUESSEL = 'initiative.einstellungen.offen';
/** Statt einer Liste: alles offen (die Prüfreihen setzen das so). */
const ALLE = '*';

function lesen(): string[] {
  try {
    const wert: unknown = JSON.parse(localStorage.getItem(SCHLUESSEL) ?? '[]');
    return Array.isArray(wert) ? wert.filter((w): w is string => typeof w === 'string') : [];
  } catch {
    return [];
  }
}

function merken(offen: string[]): string[] {
  try {
    localStorage.setItem(SCHLUESSEL, JSON.stringify(offen));
  } catch {
    /* privater Modus: gilt bis zum Schliessen */
  }
  return offen;
}

interface KlappStand {
  offen: string[];
  /** Die Karten, die gerade auf dem Schirm sind. */
  da: string[];
  setzen: (id: string, auf: boolean) => void;
  alle: (auf: boolean) => void;
}

const useKlapp = create<KlappStand>((set, get) => ({
  offen: lesen(),
  da: [],
  setzen(id, auf) {
    const { offen, da } = get();
    const bisher = offen.includes(ALLE) ? da : offen;
    set({ offen: merken(auf ? [...new Set([...bisher, id])] : bisher.filter((o) => o !== id)) });
  },
  alle: (auf) => set({ offen: merken(auf ? [ALLE] : []) }),
}));

interface KlappKarteProps {
  /** Kennung der Überschrift – zugleich der Name, unter dem sie gemerkt wird. */
  titelId: string;
  titel: ReactNode;
  /** Ziel für `#…`-Links. */
  id?: string;
  /** Weitere Anker innerhalb der Karte, die sie ebenfalls aufklappen. */
  anker?: readonly string[];
  children: ReactNode;
  'data-testid'?: string;
}

export function KlappKarte({ titelId, titel, id, anker, children, ...rest }: KlappKarteProps) {
  const offen = useKlapp((s) => s.offen.includes(ALLE) || s.offen.includes(titelId));
  const setzen = useKlapp((s) => s.setzen);
  const { hash } = useLocation();
  const ziel = hash.slice(1);
  const gemeint = ziel !== '' && (ziel === id || ziel === titelId || !!anker?.includes(ziel));
  // Schon beim ersten Zeichnen offen, sonst spränge der Link ins Leere.
  const [ueberLink, setUeberLink] = useState(gemeint);

  useEffect(() => {
    if (gemeint) setUeberLink(true);
  }, [gemeint, hash]);

  useEffect(() => {
    useKlapp.setState((s) => ({ da: [...s.da, titelId] }));
    return () => useKlapp.setState((s) => ({ da: s.da.filter((d) => d !== titelId) }));
  }, [titelId]);

  const auf = offen || ueberLink;
  return (
    <section className="card stack" id={id} aria-labelledby={titelId} {...rest}>
      <h2 className="prf-block-title">
        <button
          type="button"
          className="prf-klapp"
          aria-expanded={auf}
          onClick={() => {
            setUeberLink(false);
            setzen(titelId, !auf);
          }}
        >
          <span id={titelId}>{titel}</span>
          <span className="prf-klapp-pfeil" aria-hidden="true">
            ›
          </span>
        </button>
      </h2>
      <Klappbar auf={auf} onTreffer={() => setUeberLink(true)}>
        {children}
      </Klappbar>
    </section>
  );
}

/** „Alle aufklappen“ / „Alle zuklappen“ über den Karten. */
export function AlleKlappen() {
  const offen = useKlapp((s) => s.offen.length > 0);
  const alle = useKlapp((s) => s.alle);
  return (
    <div className="row prf-klapp-alle">
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => alle(!offen)}>
        {offen ? tr('Alle zuklappen') : tr('Alle aufklappen')}
      </button>
    </div>
  );
}
