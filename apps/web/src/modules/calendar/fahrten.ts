import type { FahrtAnfrageDto, FahrtAngebotDto, FahrtenDto } from '@initiative/shared';
import { tr } from '../../lib/sprache.js';

/** Was ich bei den Fahrten eines Termins gerade bin. */
export interface MeinStand {
  angebot: FahrtAngebotDto | null;
  gesuchId: string | null;
  /** Meine offene oder bestätigte Anfrage – und bei wem. */
  anfrage: { anfrage: FahrtAnfrageDto; angebot: FahrtAngebotDto } | null;
}

export function meinStand(fahrten: FahrtenDto, ich: string): MeinStand {
  let anfrage: MeinStand['anfrage'] = null;
  for (const angebot of fahrten.angebote) {
    const meine = angebot.anfragen.find((a) => a.userId === ich && a.status !== 'abgelehnt');
    if (meine) anfrage = { anfrage: meine, angebot };
  }
  return {
    angebot: fahrten.angebote.find((a) => a.userId === ich) ?? null,
    gesuchId: fahrten.gesuche.find((g) => g.userId === ich)?.id ?? null,
    anfrage,
  };
}

/** Darf ich bei diesem Angebot anfragen? (Der Server prüft dasselbe.) */
export function kannAnfragen(angebot: FahrtAngebotDto, ich: string, stand: MeinStand): boolean {
  return angebot.userId !== ich && angebot.frei > 0 && stand.anfrage === null;
}

export function plaetzeText(angebot: Pick<FahrtAngebotDto, 'plaetze' | 'frei'>): string {
  if (angebot.frei === 0) return 'voll';
  return angebot.frei === 1
    ? tr('1 von {plaetze} Plätzen frei', { plaetze: angebot.plaetze })
    : tr('{frei} von {plaetze} Plätzen frei', { frei: angebot.frei, plaetze: angebot.plaetze });
}

/** Wer fährt mit wem – nur bestätigte Mitfahrten. */
export function werMitWem(fahrten: FahrtenDto): { fahrer: string; mitfahrer: string[] }[] {
  return fahrten.angebote.map((a) => ({
    fahrer: a.userId,
    mitfahrer: a.anfragen.filter((x) => x.status === 'bestaetigt').map((x) => x.userId),
  }));
}
