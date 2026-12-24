import { accentFor, initialsFor } from '@initiative/shared';
import { tr } from '../lib/sprache.js';

interface AvatarProps {
  name: string;
  id?: string;
  url?: string | null;
  size?: number;
  online?: boolean;
  emoji?: string;
}

export function Avatar({ name, id, url, size = 44, online, emoji }: AvatarProps) {
  const background = emoji ? 'var(--surface-2)' : accentFor(id ?? name);
  return (
    <span style={{ position: 'relative', display: 'inline-block', flex: 'none' }}>
      {url ? (
        <img
          className="avatar"
          src={url}
          alt={name}
          width={size}
          height={size}
          style={{ width: size, height: size }}
          loading="lazy"
        />
      ) : (
        /*
         * Die Initialen als Inhalt eines Pseudoelements, nicht als Text.
         *
         * Sie sind reiner Schmuck (der Name steht daneben oder im Namen des
         * Knopfes). Als Textknoten zählten sie trotz `aria-hidden` zum
         * sichtbaren Text eines umgebenden Knopfes – „Profil von Ben“ mit
         * sichtbarem „BZ“ ist für Sprachsteuerung ein Widerspruch (WCAG 2.5.3).
         */
        <span
          className="avatar"
          aria-hidden="true"
          data-initialen={emoji ?? initialsFor(name)}
          style={{ width: size, height: size, background, fontSize: size * 0.38 }}
        />
      )}
      {/*
          Der Punkt sagt, was er bedeutet.

          Der einzige Unterschied zwischen „da" und „nicht da" war die Farbe –
          grün gegen grau. Wer die Bedeutung nicht kennt oder die beiden Töne
          nicht trennen kann, bekam keinerlei Auskunft, und die Vorlesehilfe
          übersprang ihn ganz.
      */}
      {online != null && (
        <span
          role="img"
          /*
              „Zuletzt nicht gesehen" statt „nicht da".
              Der Zustand kommt aus `presence[...]?.online ?? false` – ein
              unbekannter Zustand ist dort nicht von einem abwesenden zu
              unterscheiden. „Gerade nicht in der App" wäre also eine Tatsache,
              die niemand geprüft hat; kurz nach dem Start der App gilt sie für
              jeden.
          */
          aria-label={online ? tr('Gerade in der App') : tr('Gerade nicht zu sehen')}
          data-tipp={online ? tr('Gerade in der App') : tr('Gerade nicht zu sehen')}
          style={{
            position: 'absolute',
            right: 0,
            bottom: 0,
            width: Math.max(9, size * 0.24),
            height: Math.max(9, size * 0.24),
            borderRadius: '50%',
            background: online ? 'var(--success)' : 'var(--text-faint)',
            border: '2px solid var(--bg)',
          }}
        />
      )}
    </span>
  );
}
