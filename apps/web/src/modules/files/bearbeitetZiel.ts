import {
  allowsLevel,
  type CollectionDto,
  type CollectionItemDto,
  type BearbeitungDto,
} from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

/**
 * Wo eine bearbeitete Fassung hingehört – reine Logik, ohne Netz.
 *
 * Die Regeln (Migration 0113):
 *
 * * Ging der Editor in einer Sammlung auf, kommt die Fassung dorthin – wenn
 *   man dort ablegen darf. Sonst bleibt sie in „Bearbeitete Dateien“ und
 *   „Meine Uploads“, und der Hinweis sagt das.
 * * „Meine Uploads“ und „Bearbeitete Dateien“ zeigen sie ohnehin von selbst.
 * * Ging er in einem Chat oder dessen Sammlung auf, wird NICHT gesendet: Die
 *   Fassung steht in der Sammlung des Chats nur bei mir, bis ich sie dort
 *   teile.
 */
export interface AblageOrt {
  /** Die Sammlung, in der der Editor aufging. */
  sammlung?: Pick<CollectionDto, 'id' | 'art' | 'myLevel' | 'conversationId' | 'name'> | null;
  /** Der Chat, in dem der Editor aufging. */
  chatId?: string | null;
}

export type AblageZiel =
  | { art: 'sammlung'; sammlungId: string; name: string }
  | { art: 'chat'; chatId: string }
  | { art: 'keins'; ohneRecht?: string };

export function ablageZiel(ort: AblageOrt): AblageZiel {
  const sammlung = ort.sammlung;
  if (sammlung) {
    if (sammlung.art === 'chat') {
      return sammlung.conversationId
        ? { art: 'chat', chatId: sammlung.conversationId }
        : { art: 'keins' };
    }
    if (sammlung.art === 'eigene' || sammlung.art === 'bearbeitet') return { art: 'keins' };
    return allowsLevel(sammlung.myLevel, 'edit')
      ? { art: 'sammlung', sammlungId: sammlung.id, name: sammlung.name }
      : { art: 'keins', ohneRecht: sammlung.name };
  }
  if (ort.chatId) return { art: 'chat', chatId: ort.chatId };
  return { art: 'keins' };
}

/** Was nach dem Speichern dasteht – sagt, wo die Fassung jetzt liegt. */
export function ablageSatz(ziel: AblageZiel): string {
  switch (ziel.art) {
    case 'sammlung':
      return tr('Bearbeitete Version liegt in „{name}“ – mit Verweis auf die Ausgangsdatei.', {
        name: ziel.name,
      });
    case 'chat':
      return tr(
        'Gespeichert, aber noch nicht im Chat geteilt. Sie steht – nur für dich – in der Sammlung des Chats und in „Bearbeitete Dateien“.',
      );
    default:
      return ziel.ohneRecht
        ? tr(
            'In „{ohneRecht}“ darfst du nichts ablegen – die bearbeitete Version liegt in „Bearbeitete Dateien“ und „Meine Uploads“.',
            { ohneRecht: ziel.ohneRecht },
          )
        : tr('Gespeichert in „Bearbeitete Dateien“ und „Meine Uploads“.');
  }
}

/** Die Kacheln von „Bearbeitete Dateien“ als Gruppen (Ausgangsdatei vorn). */
export function gruppieren(
  items: CollectionItemDto[],
): { gruppe: string; eintraege: CollectionItemDto[] }[] {
  const raus: { gruppe: string; eintraege: CollectionItemDto[] }[] = [];
  const stelle = new Map<string, number>();
  for (const item of items) {
    const gruppe = item.attachment.bearbeitungGruppe ?? item.id;
    let i = stelle.get(gruppe);
    if (i === undefined) {
      i = raus.length;
      stelle.set(gruppe, i);
      raus.push({ gruppe, eintraege: [] });
    }
    raus[i]!.eintraege.push(item);
  }
  for (const g of raus) {
    g.eintraege.sort(
      (a, b) =>
        Number(b.attachment.bearbeitungRolle === 'quelle') -
          Number(a.attachment.bearbeitungRolle === 'quelle') || a.sortKey - b.sortKey,
    );
  }
  return raus;
}

/** „Paar“, „Triplett“, … – wie viele Dateien eine Gruppe zusammenhält. */
export function gruppenWort(anzahl: number): string {
  const worte: Record<number, string> = {
    2: tr('Paar'),
    3: tr('Triplett'),
    4: tr('Quartett'),
    5: tr('Quintett'),
  };
  return worte[anzahl] ?? tr('{anzahl} Dateien', { anzahl });
}

/** Die Zeile im Betrachter: woher die Fassung stammt, was daraus wurde. */
export function bearbeitungsZeilen(auskunft: BearbeitungDto | null): {
  quelle: string | null;
  versionen: string | null;
} {
  if (!auskunft) return { quelle: null, versionen: null };
  const q = auskunft.quelle;
  const quelle = !q
    ? null
    : q.sichtbar && q.anhang
      ? tr('Bearbeitete Version von {fileName}', {
          fileName: q.anhang.fileName ?? tr('einer Datei'),
        })
      : q.mitgesperrt
        ? tr('Bearbeitete Version – die Ausgangsdatei ist gesperrt, nur du siehst diese Fassung')
        : tr('Bearbeitete Version einer Datei, die du nicht (mehr) siehst');
  const n = auskunft.versionen.length;
  const versionen =
    n === 0 ? null : n === 1 ? tr('1 bearbeitete Version') : tr('{n} bearbeitete Versionen', { n });
  return { quelle, versionen };
}
