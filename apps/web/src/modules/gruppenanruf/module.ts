import { defineWebModule } from '../types.js';
import { GruppenanrufOberflaeche } from './GruppenanrufOberflaeche.js';
import { verdrahten } from './gruppenanruf.js';
import { klingelnVerdrahten } from './klingeln.js';
import { umzugVerdrahten } from './umzug.js';
import './styles.css';
import { tr } from '../../lib/sprache.js';

/**
 * Gruppenanrufe (Video/Sprache) über einen LiveKit-Medienserver. Die Knöpfe
 * sitzen im Kopf einer Gruppe (`GruppenanrufKnopf`, über `AnrufKnoepfe`), die
 * Karte im Chat ist eine Systemzeile (`GruppenanrufKarte`), die Oberfläche
 * liegt über der ganzen App.
 */
export default defineWebModule({
  key: 'gruppenanruf',
  title: tr('Gruppenanrufe'),
  description: tr('Video- und Sprachanrufe in Gruppen.'),
  overlay: GruppenanrufOberflaeche,
  init: () => {
    const weg = [verdrahten(), klingelnVerdrahten(), umzugVerdrahten()];
    return () => weg.forEach((f) => f());
  },
});
