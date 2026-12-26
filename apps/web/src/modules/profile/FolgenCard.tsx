import { tr } from '../../lib/sprache.js';
import { engineInfo } from '../stickers/engines/index.js';
import { edgetamMoeglich, useEdgetam } from '../video/edgetam.js';
import { FolgerAngebot } from '../video/FolgerAngebot.js';
import { KlappKarte } from './KlappKarte.js';

/** Das Paket „Genauer verfolgen“ für Masken im Videoschnitt – je Gerät. */
export function FolgenCard() {
  const { bereit, schnell } = useEdgetam();
  return (
    <KlappKarte titelId="prf-folgen-title" titel={tr('Masken im Video genauer verfolgen')}>
      <p className="prf-hint">{engineInfo('folgen').description}</p>
      <p className="prf-hint">
        {tr(
          'Gilt nur für dieses Gerät und rechnet auch nur dort – kein Video verlässt es dafür. Ohne das Modell oder auf schwächeren Geräten werden Masken weiter wie bisher verfolgt.',
        )}
      </p>
      {bereit && (
        <p className="prf-hint" role="status">
          {schnell
            ? tr('Eingerichtet.')
            : tr('Eingerichtet. Auf diesem Gerät dauert das Verfolgen damit länger.')}
        </p>
      )}
      {edgetamMoeglich() ? (
        <FolgerAngebot entfernbar />
      ) : (
        <p className="prf-hint">{tr('Dieses Gerät hat dafür zu wenig Arbeitsspeicher.')}</p>
      )}
    </KlappKarte>
  );
}
