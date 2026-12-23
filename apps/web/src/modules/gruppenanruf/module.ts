import { defineWebModule } from '../types.js';
import { GruppenanrufOberflaeche } from './GruppenanrufOberflaeche.js';
import { verdrahten } from './gruppenanruf.js';
import './styles.css';

/**
 * Gruppenanrufe (Video/Sprache) über einen LiveKit-Medienserver. Die Knöpfe
 * sitzen im Kopf einer Gruppe (`GruppenanrufKnopf`, über `AnrufKnoepfe`), die
 * Karte im Chat ist eine Systemzeile (`GruppenanrufKarte`), die Oberfläche
 * liegt über der ganzen App.
 */
export default defineWebModule({
  key: 'gruppenanruf',
  title: 'Gruppenanrufe',
  description: 'Video- und Sprachanrufe in Gruppen.',
  overlay: GruppenanrufOberflaeche,
  init: () => verdrahten(),
});
