import { MeinMaennchen } from '../games/MeinMaennchen.js';
import { useFreigegebeneSpiele } from '../games/freigabe.js';
import { tr } from '../../lib/sprache.js';
import { KlappKarte } from './KlappKarte.js';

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
    <KlappKarte titelId="prf-spiele-title" titel={tr('Spiele')}>
      <MeinMaennchen eingebettet />
    </KlappKarte>
  );
}
