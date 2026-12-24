import { useEffect, useState } from 'react';
import type { UserDto } from '@initiative/shared';
import { api } from '../lib/api.js';

/** Alle Mitglieder der Instanz, sobald `an` ist; bis dahin (und offline) leer. */
export function useMitglieder(an: boolean): UserDto[] {
  const [alle, setAlle] = useState<UserDto[]>([]);
  useEffect(() => {
    if (!an) return undefined;
    let abgebrochen = false;
    api.users.mitglieder().then(
      (liste) => {
        if (!abgebrochen) setAlle(liste);
      },
      () => {
        /* offline: Die Suche und die Bekannten bleiben */
      },
    );
    return () => {
      abgebrochen = true;
    };
  }, [an]);
  return alle;
}
