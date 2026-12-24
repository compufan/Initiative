/**
 * `/bytes`, `/download` und `/miniatur` zu einer Dateiadresse.
 *
 * Der Weg gehört in den PFAD, vor die Abfrage. In einer weiteren Instanz
 * endet jede Dateiadresse auf `?instanz=<slug>`; einfach angehängt entstand
 * `…?instanz=orden/bytes` – eine Instanz, die es nicht gibt. Das Foto war zu
 * sehen, liess sich aber nicht bearbeiten.
 *
 * Verschlüsselte Dateien (`/e2e-medien/…`) und Dateien im Gerät (`blob:`,
 * `data:`) kennen keine Unterwege: Dort ist die Adresse selbst schon die Datei.
 */
export function medienWeg(
  adresse: string,
  weg: 'bytes' | 'download' | 'miniatur',
  abfrage?: string,
): string {
  if (/^(blob|data):/i.test(adresse) || adresse.startsWith('/e2e-medien/')) return adresse;
  const stelle = adresse.indexOf('?');
  const pfad = stelle < 0 ? adresse : adresse.slice(0, stelle);
  const teile = [stelle < 0 ? '' : adresse.slice(stelle + 1), abfrage ?? ''].filter(Boolean);
  return `${pfad}/${weg}${teile.length ? `?${teile.join('&')}` : ''}`;
}
