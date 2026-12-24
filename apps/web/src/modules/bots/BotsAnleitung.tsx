/**
 * Zeigt die Bots-Anleitung aus `anleitung.ts` – im Bots-Blatt und als
 * eigene Seite (`/hilfe/bots`).
 *
 * Jeder Abschnitt ist aufklappbar (`<details>`), damit die lange Anleitung
 * auf dem Handy nicht erschlägt; die Überschriften bleiben echte
 * Überschriften für Vorlesehilfen. Im Blatt ist der Blatt-Titel schon eine
 * h2, dort beginnen die Abschnitte also bei h3.
 */
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Screen } from '../../components/Screen.js';
import { ANLEITUNG, ANLEITUNG_TITEL, type AnleitungsBlock } from './anleitung.js';
import './bots.css';
import { tr } from '../../lib/sprache.js';

type Ebene = 2 | 3;

/** `Code` und **fett** – mehr Auszeichnung kennt die Anleitung nicht. */
function inline(text: string): ReactNode {
  const teile = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return teile.map((t, i) => {
    if (t.startsWith('`') && t.endsWith('`') && t.length > 1) {
      return <code key={i}>{t.slice(1, -1)}</code>;
    }
    if (t.startsWith('**') && t.endsWith('**') && t.length > 3) {
      return <strong key={i}>{t.slice(2, -2)}</strong>;
    }
    return <Fragment key={i}>{t}</Fragment>;
  });
}

function Ueberschrift({ ebene, children }: { ebene: number; children: ReactNode }) {
  const Tag = `h${Math.min(ebene, 6)}` as 'h2';
  return <Tag className="bh-titel">{children}</Tag>;
}

function Block({ block, ebene }: { block: AnleitungsBlock; ebene: number }) {
  switch (block.art) {
    case 'absatz':
      return <p>{inline(block.text)}</p>;
    case 'hinweis':
      return (
        <p className="bh-hinweis" role="note">
          {inline(block.text)}
        </p>
      );
    case 'code':
      return (
        <pre className="bh-code">
          <code>{block.text}</code>
        </pre>
      );
    case 'liste': {
      const Tag = block.nummeriert ? 'ol' : 'ul';
      return (
        <Tag className="bh-liste">
          {block.punkte.map((p, i) => (
            <li key={i}>{inline(p)}</li>
          ))}
        </Tag>
      );
    }
    case 'tabelle':
      return (
        // Auf schmalen Bildschirmen stapeln sich die Zeilen (siehe bots.css);
        // breiter wird die Tabelle nie als die Seite.
        <div className="bh-tabelle" tabIndex={0} role="region" aria-label={block.kopf.join(', ')}>
          <table>
            <thead>
              <tr>
                {block.kopf.map((k) => (
                  <th key={k} scope="col">
                    {k}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.zeilen.map((z, i) => (
                <tr key={i}>
                  {z.map((c, j) =>
                    j === 0 ? (
                      <th key={j} scope="row">
                        {inline(c)}
                      </th>
                    ) : (
                      <td key={j} data-label={block.kopf[j]}>
                        {inline(c)}
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'unter':
      return (
        <div className="bh-unter">
          <Ueberschrift ebene={ebene + 1}>{block.titel}</Ueberschrift>
          {block.bloecke.map((b, i) => (
            <Block key={i} block={b} ebene={ebene + 1} />
          ))}
        </div>
      );
  }
}

export function BotsAnleitung({ ebene = 2, offen }: { ebene?: Ebene; offen?: string | null }) {
  const [alleOffen, setAlleOffen] = useState<boolean | null>(null);
  return (
    <div className="bh stack">
      <p className="muted bot-hinweis">
        {tr(
          'Alles über Bots: wer sie einrichten darf, welche Bausteine es gibt, und fertige Rezepte zum Nachbauen. Tippe auf einen Abschnitt, um ihn aufzuklappen.',
        )}
      </p>
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={() => setAlleOffen(true)}>
          {tr('Alle aufklappen')}
        </button>
        <button type="button" className="btn btn-sm" onClick={() => setAlleOffen(false)}>
          {tr('Alle zuklappen')}
        </button>
      </div>
      {ANLEITUNG.map((a, index) => (
        <details
          key={`${a.id}-${String(alleOffen)}`}
          id={`bots-hilfe-${a.id}`}
          className="card bh-abschnitt"
          open={alleOffen ?? (offen ? offen === a.id : index === 0)}
        >
          <summary>
            <Ueberschrift ebene={ebene}>{a.titel}</Ueberschrift>
          </summary>
          <div className="bh-inhalt stack">
            {a.bloecke.map((b, i) => (
              <Block key={i} block={b} ebene={ebene} />
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}

/** `/hilfe/bots` – dieselbe Anleitung als Seite, verlinkbar (`#webhook` öffnet den Abschnitt). */
export function BotsAnleitungScreen() {
  const { hash } = useLocation();
  const ziel = hash ? hash.slice(1) : null;
  useEffect(() => {
    if (!ziel) return undefined;
    const timer = window.setTimeout(() => {
      document.getElementById(`bots-hilfe-${ziel}`)?.scrollIntoView({ block: 'start' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [ziel]);
  return (
    <Screen title={ANLEITUNG_TITEL} back="/profil">
      <BotsAnleitung ebene={2} offen={ziel} />
    </Screen>
  );
}
