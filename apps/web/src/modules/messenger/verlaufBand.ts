/**
 * Was der Verlaufsstreifen anzeigen soll – als reine Rechnung.
 *
 * Die Regel selbst steht im Server (`services/verlauf.rs`): Wer neu dazukommt,
 * sieht ab seinem Beitritt; alles davor gibt es auf Antrag, über den
 * **ein** Admin des Chats entscheidet. Hier wird nur entschieden, welcher Satz daraus für
 * mich gerade gilt.
 *
 * Zwei getrennte Fragen, deshalb zwei getrennte Funktionen: „Was ist meine
 * Lage?" gehört an den Anfang des Verlaufs, wo er aufhört – „Wer wartet auf
 * meine Stimme?" gehört unter die Kopfzeile, weil es eine Handlung von mir
 * verlangt. Zusammengelegt gäbe das einen Zustand mit sechs Ausprägungen, von
 * denen die Hälfte gleichzeitig zutreffen kann.
 */
import type { ConversationDto, VerlaufsantragDto } from '@initiative/shared';

/** Ein Admin – oder, wenn es ausser mir keinen gibt, irgendein Mitglied. */
export type Entscheider = 'admin' | 'mitglied';

export type EigeneLage =
  /** Ich sehe den ganzen Verlauf – es gibt nichts zu beantragen. */
  | { art: 'sieht-alles' }
  /** Ich sehe erst ab meinem Beitritt und kann den Rest beantragen. */
  | { art: 'kann-beantragen'; seit: string; fragt: Entscheider }
  /** Mein Antrag läuft. */
  | { art: 'beantragt'; antrag: VerlaufsantragDto; fragt: Entscheider }
  /**
   * Ich sehe erst ab meinem Beitritt, aber es ist niemand mehr da, der
   * zustimmen könnte. Ein Antrag wäre eine Abstimmung ohne Wähler; der Server
   * lehnt ihn ab. Die Auskunft ist trotzdem fällig – sonst stünde da ein
   * abgeschnittener Verlauf ohne Erklärung.
   */
  | { art: 'niemand-da'; seit: string };

export function eigeneLage(
  conversation: ConversationDto | null,
  antraege: VerlaufsantragDto[],
  myId: string,
): EigeneLage {
  /*
   * Gefragt wird, ob etwas verdeckt IST – nicht, ob eine Grenze gesetzt ist.
   * Eine Grenze bekommt auch, wer das Gespräch gründet; ihm einen Antrag auf
   * den Verlauf anzubieten, hiesse ihn nach etwas fragen zu lassen, das es
   * nicht gibt.
   */
  const ich = conversation?.members.find((mitglied) => mitglied.userId === myId);
  if (!conversation || !conversation.verdeckterVerlauf || !ich || ich.siehtAb == null) {
    return { art: 'sieht-alles' };
  }

  const meiner = antraege.find(
    (antrag) => antrag.antragsteller === myId && antrag.status === 'offen',
  );
  const andere = conversation.members.filter((mitglied) => mitglied.userId !== myId);
  const fragt = andere.some((m) => m.role === 'owner' || m.role === 'admin') ? 'admin' : 'mitglied';
  if (meiner) return { art: 'beantragt', antrag: meiner, fragt };
  if (andere.length < 1) return { art: 'niemand-da', seit: ich.siehtAb };
  return { art: 'kann-beantragen', seit: ich.siehtAb, fragt };
}

/** Offene Anträge anderer, über die ich entscheiden darf (sagt der Server). */
export function fremdeAntraege(antraege: VerlaufsantragDto[], myId: string): VerlaufsantragDto[] {
  return antraege.filter(
    (antrag) =>
      antrag.status === 'offen' && antrag.antragsteller !== myId && antrag.offenBei.includes(myId),
  );
}
