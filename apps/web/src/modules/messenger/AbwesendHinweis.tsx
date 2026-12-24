import type { UserDto } from '@initiative/shared';
import './abwesenheit.css';
import { abwesenheitText, laeuft } from './abwesenheit.js';
import { tr } from '../../lib/sprache.js';

/**
 * „🌴 Im Urlaub bis 3.1.“ – am Profil, im Kopf eines Direktchats und in
 * Mitgliederlisten. `kurz` zeigt nur das Zeichen (mit dem Text als Hinweis),
 * für enge Zeilen.
 */
export function AbwesendHinweis({
  user,
  kurz = false,
}: {
  user: Pick<UserDto, 'abwesenheit'> | null | undefined;
  kurz?: boolean;
}) {
  const a = user?.abwesenheit;
  if (!a || !laeuft(a)) return null;
  const text = abwesenheitText(a);
  if (kurz)
    return (
      <span
        className="badge abwesend-marke"
        title={text}
        aria-label={tr('Abwesend: {text}', { text })}
        data-testid="abwesend-marke"
      >
        <span aria-hidden="true">🌴</span>
      </span>
    );
  return (
    <span className="abwesend-hinweis" data-testid="abwesend-hinweis">
      <span aria-hidden="true">🌴 </span>
      {text}
    </span>
  );
}
