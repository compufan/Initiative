import { DateiSuche } from '../files/DateiSuche.js';
import { Kachelbild } from '../files/Kachelbild.js';
import '../files/styles.css';

/** Die Treffer von „Nach Inhalt“ in der Suche im Chat (nachgeladen). */
export default function InhaltsTreffer({
  begriff,
  sammlung,
  onSprung,
}: {
  begriff: string;
  sammlung: string;
  onSprung: (messageId: string, strangId?: string) => void;
}) {
  return (
    <DateiSuche
      suche={begriff}
      sammlung={sammlung}
      zurNachricht={onSprung}
      bild={(anhang, kaesten) => <Kachelbild attachment={anhang} kaesten={kaesten} />}
    />
  );
}
