import type { ReactNode } from 'react';
import { suchAnfrage, trefferStellen, type Suchbegriff } from '@initiative/shared';

/**
 * Suchtreffer markieren – mit derselben Regel wie der Server
 * (`@initiative/shared` `suche/token.ts`): „geh“ markiert in „Ausgehen“ genau
 * „geh“, „strasse“ in „Straße“ das ganze Wort, zwei Zeichen nur am Wortanfang.
 * Kein regulärer Ausdruck aus Nutzereingabe.
 */
export function mitTreffern(
  text: string,
  begriff: string | Suchbegriff[] | null,
  schluessel: string,
): ReactNode[] {
  if (!begriff || !text) return [text];
  const anfrage = typeof begriff === 'string' ? suchAnfrage(begriff) : begriff;
  const stellen = trefferStellen(text, anfrage);
  if (stellen.length === 0) return [text];
  const aus: ReactNode[] = [];
  let ab = 0;
  for (const [anfang, ende] of stellen) {
    if (anfang > ab) aus.push(text.slice(ab, anfang));
    aus.push(
      <mark key={`${schluessel}-${anfang}`} className="msg-treffer">
        {text.slice(anfang, ende)}
      </mark>,
    );
    ab = ende;
  }
  if (ab < text.length) aus.push(text.slice(ab));
  return aus;
}
