import type { ConversationDto, ConversationMemberDto } from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

/** Beiname und Titel eines Mitglieds in diesem Chat – hinter dem Namen. */
export function NamensZusatz({ mitglied }: { mitglied: ConversationMemberDto | undefined }) {
  const beiname = mitglied?.beiname?.trim();
  const titel = mitglied?.titel?.trim();
  if (!beiname && !titel) return null;
  return (
    <>
      {beiname && <span className="namens-beiname"> »{beiname}«</span>}
      {titel && (
        <span className="badge namens-titel" data-testid="chat-titel">
          {titel}
        </span>
      )}
    </>
  );
}

export function mitgliedIn(
  chat: ConversationDto | null | undefined,
  userId: string | null | undefined,
): ConversationMemberDto | undefined {
  return userId ? chat?.members.find((m) => m.userId === userId) : undefined;
}

const MONATE = [
  tr('Januar'),
  tr('Februar'),
  tr('März'),
  tr('April'),
  tr('Mai'),
  tr('Juni'),
  tr('Juli'),
  tr('August'),
  tr('September'),
  tr('Oktober'),
  tr('November'),
  tr('Dezember'),
];

/** `MM-TT` → „17. Mai“. */
export function geburtstagText(wert: string): string {
  const monat = Number(wert.slice(0, 2));
  const tag = Number(wert.slice(3, 5));
  const name = MONATE[monat - 1];
  return name && tag > 0 ? `${tag}. ${name}` : wert;
}
