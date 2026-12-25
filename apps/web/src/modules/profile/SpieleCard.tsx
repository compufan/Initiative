import { MeinMaennchen } from '../games/MeinMaennchen.js';
import { useFreigegebeneSpiele } from '../games/freigabe.js';
import { tr } from '../../lib/sprache.js';

/**
 * Spiele in den Einstellungen: das eigene Strichmännchen für Pressen.
 *
 * Es gehört zum Konto, nicht zu einer Partie – darum auch hier erreichbar, ohne
 * dass man einen Gegner oder eine laufende Runde braucht. Nur, wo diese
 * Instanz Pressen eingeschaltet hat.
 */
export function SpieleCard() {
  const pressen = useFreigegebeneSpiele().games.some((spiel) => spiel.key === 'pressen');
  if (!pressen) return null;
  return (
    <section className="card stack" aria-labelledby="prf-spiele-title">
      <h2 className="prf-block-title" id="prf-spiele-title">
        {tr('Spiele')}
      </h2>
      <MeinMaennchen eingebettet />
    </section>
  );
}
