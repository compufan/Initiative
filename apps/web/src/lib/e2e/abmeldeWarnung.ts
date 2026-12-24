import { useEffect, useState } from 'react';
import { lesen } from './schluesselbund.js';
import { tr } from '../sprache.js';

/**
 * Zusatz für den Abmelde-Dialog: Abmelden löscht die Schlüssel dieses
 * Geräts. Ohne notierten Wiederherstellungsschlüssel (und ohne zweites
 * Gerät) wären verschlüsselte Chats danach nicht mehr zu öffnen.
 */
export function useAbmeldeWarnung(): string {
  const [text, setText] = useState('');
  useEffect(() => {
    let aus = false;
    void (async () => {
      const [konto, notiert] = await Promise.all([lesen('konto'), lesen<boolean>('notiert')]);
      if (!aus && konto && !notiert) {
        setText(
          tr(
            ' Achtung: Auch die Schlüssel für verschlüsselte Chats werden gelöscht, und du hast noch keinen Wiederherstellungsschlüssel notiert (Einstellungen → Verschlüsselung).',
          ),
        );
      }
    })().catch(() => undefined);
    return () => {
      aus = true;
    };
  }, []);
  return text;
}
