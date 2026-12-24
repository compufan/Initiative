/**
 * Einstellungen → E-Mails: „E-Mails von Bots“ (`settings.mail.bots`,
 * Standard an). WARUM eine eigene kleine Datei: Die Bot-Aktion „E-Mail
 * senden“ liest genau diesen Schalter; er gehört fachlich zu den Bots und
 * lässt sich so in jede Einstellungskarte setzen.
 */
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { errorMessage, patchMe } from '../profile/helpers.js';
import { Toggle } from '../profile/Toggle.js';
import { tr } from '../../lib/sprache.js';

export function BotMailSchalter() {
  const an = useSession(
    (state) =>
      (state.user?.settings as { mail?: { bots?: boolean } } | undefined)?.mail?.bots !== false,
  );
  function setzen(neu: boolean) {
    patchMe({ settings: { mail: { bots: neu } } })
      .then(() => toast(neu ? tr('E-Mails von Bots an') : tr('E-Mails von Bots aus'), 'success'))
      .catch((error: unknown) =>
        toast(errorMessage(error, tr('Speichern fehlgeschlagen')), 'error'),
      );
  }
  return (
    <Toggle
      label={tr('E-Mails von Bots')}
      description={tr(
        'Bots in deinen Chats dürfen dir eine E-Mail schicken (höchstens 3 am Tag), wenn deine Adresse bestätigt ist.',
      )}
      checked={an}
      onChange={setzen}
    />
  );
}
