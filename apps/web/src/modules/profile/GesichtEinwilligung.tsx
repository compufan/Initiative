import { tr } from '../../lib/sprache.js';
import { ConfirmDialog } from './ConfirmDialog.js';

/**
 * Der Einwilligungstext zur Gesichtserkennung – EINER für alle Stellen, an
 * denen man zustimmen kann (Einstellungen und „Erste Schritte“).
 *
 * Ändert sich sein Sinn, `gesicht::FASSUNG` hochzählen.
 */
const EINWILLIGUNG = () =>
  tr(
    'Der Server berechnet aus Fotos von dir eine Zahlenreihe, die dein Gesicht beschreibt (biometrische Daten, Art. 9 DSGVO), und vergleicht damit die Gesichter auf allen nicht verschlüsselten Fotos und Videos dieser Instanz. Findet er dich, steht dein Name dort als Vermutung, bis du sie bestätigst oder ablehnst; sehen und suchen können ihn alle, die die Datei öffnen dürfen. Nichts davon verlässt unseren Server. Zeig nur dein eigenes Gesicht. Die Einwilligung ist freiwillig, ohne sie fehlt dir sonst nichts, und du kannst sie hier jederzeit widerrufen – dann wird alles sofort gelöscht.',
  );

/**
 * Die zweite, gesonderte Einwilligung: Andere dürfen mich zuordnen. Ändert
 * sich ihr Sinn, `gesicht::FASSUNG_DURCH_ANDERE` hochzählen.
 */
export function AndereEinwilligung({
  open,
  busy,
  onNein,
  onJa,
}: {
  open: boolean;
  busy: boolean;
  onNein: () => void;
  onJa: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      title={tr('Dürfen andere dich auf Fotos zuordnen?')}
      description={tr(
        'Andere Mitglieder dieser Instanz können dann auf Fotos, die sie öffnen dürfen, dein Gesicht antippen und deinem Konto zuordnen (biometrische Daten, Art. 9 DSGVO). Das ist zunächst nur ein Vorschlag: Er steht mit deinem Namen am Foto, und die Suche findet dich dort. Du siehst, wer dich zugeordnet hat, und kannst jederzeit ablehnen. Erst wenn du selbst bestätigst, lernt der Server aus dem Foto dazu. Auch das ist freiwillig und jederzeit widerrufbar; unbestätigte Zuordnungen verschwinden dann sofort.',
      )}
      confirmLabel={tr('Ich willige ein')}
      busy={busy}
      onCancel={onNein}
      onConfirm={onJa}
    />
  );
}

export function GesichtEinwilligung({
  open,
  busy,
  onNein,
  onJa,
}: {
  open: boolean;
  busy: boolean;
  onNein: () => void;
  onJa: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      title={tr('Gesichtserkennung für dein Konto einschalten?')}
      description={EINWILLIGUNG()}
      confirmLabel={tr('Ich willige ein')}
      busy={busy}
      onCancel={onNein}
      onConfirm={onJa}
    />
  );
}
