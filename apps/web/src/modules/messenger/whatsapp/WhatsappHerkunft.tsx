import { useEffect, useState } from 'react';
import { herkunftText, zuordnungApi, type Herkunft } from './zuordnung.js';

/**
 * „Importiert aus WhatsApp von Anna am 12.3.2025 · dort „Bodo WA“ · …“ – an
 * einer Datei, die mit einem WhatsApp-Chat hereinkam. Sonst nichts.
 */
export function WhatsappHerkunft({ anhangId }: { anhangId: string }) {
  const [herkunft, setHerkunft] = useState<Herkunft | null>(null);
  useEffect(() => {
    let aktiv = true;
    setHerkunft(null);
    zuordnungApi
      .herkunft(anhangId)
      .then((h) => aktiv && setHerkunft(h))
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [anhangId]);
  if (!herkunft) return null;
  return (
    <p className="fil-meta" data-testid="whatsapp-herkunft">
      💬 {herkunftText(herkunft)}
    </p>
  );
}
