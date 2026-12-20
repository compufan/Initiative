import { useEffect } from 'react';
import { useSession } from '../../state/session.js';
import type { ComposerKnopfProps } from '../types.js';
import { gifEinstellungenLaden, gifsGewuenscht, useGifs } from './giphy.js';

/**
 * Der GIF-Knopf in der Eingabezeile – nur, wenn der Server GIPHY eingerichtet
 * hat und die Person die GIF-Suche nicht abgeschaltet hat. Ein Knopf, der
 * dann nur „nicht eingerichtet“ sagt, wäre Platz, den das Textfeld braucht.
 */
export function GifKnopf({ oeffnen }: ComposerKnopfProps) {
  const an = useGifs((s) => s.einstellungen?.an === true);
  const gewuenscht = useSession((s) => gifsGewuenscht(s.user));

  useEffect(() => {
    void gifEinstellungenLaden();
  }, []);

  if (!an || !gewuenscht) return null;
  return (
    <button
      type="button"
      className="icon-btn msg-composer-pinned gif-knopf"
      aria-label="GIF senden"
      data-tipp="GIF suchen und senden (GIPHY)"
      title="GIF senden"
      onClick={oeffnen}
    >
      <span aria-hidden="true">GIF</span>
    </button>
  );
}
