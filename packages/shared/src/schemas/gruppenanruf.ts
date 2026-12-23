/**
 * Gruppenanrufe über einen LiveKit-Medienserver (SFU). Server:
 * `apps/api/src/services/gruppenanrufe.rs`.
 *
 * Der Server stellt nur Zugangsschlüssel aus und führt Buch, wer dabei ist;
 * Bild und Ton laufen über LiveKit.
 */
export interface GruppenanrufTeilnehmerDto {
  userId: string;
  beigetretenAt: string;
}

export interface GruppenanrufDto {
  id: string;
  conversationId: string;
  gestartetVon: string | null;
  video: boolean;
  /** Gesetzt: Medien Ende-zu-Ende verschlüsselt, Schlüssel aus dieser Epoche. */
  e2eEpoche: number | null;
  begonnenAt: string;
  /** Wer gerade dabei ist. */
  teilnehmer: GruppenanrufTeilnehmerDto[];
}

/** `GET /conversations/{id}/gruppenanruf`. */
export interface GruppenanrufStandDto {
  /** Ob der Server einen Medienserver hat. Nein: `hinweis` zeigen. */
  eingerichtet: boolean;
  hinweis: string | null;
  anruf: GruppenanrufDto | null;
}

/** `POST /conversations/{id}/gruppenanruf` – starten oder beitreten. */
export interface GruppenanrufBeitrittDto {
  anruf: GruppenanrufDto;
  zugang: {
    url: string;
    token: string;
    raum: string;
    identitaet: string;
    iceServers: { urls: string[] | string; username?: string; credential?: string }[] | null;
    pulsS: number;
  };
}

/** Die Karte im Chat: `metadata.gruppenanruf` einer Systemzeile (`kind: 'gruppenanruf'`). */
export interface GruppenanrufKarte {
  id: string;
  status: 'laeuft' | 'beendet';
  video: boolean;
  verschluesselt: boolean;
  gestartetVon: string | null;
  begonnenAt: string;
  beendetAt: string | null;
  dauerS: number | null;
  /** Alle, die je dabei waren. */
  teilnehmer: string[];
}

/** Server → Gerät. `anruf: null` heisst: vorbei. */
export type GruppenanrufServerEreignis = {
  type: 'gruppenanruf.aktualisiert';
  payload: { conversationId: string; anruf: GruppenanrufDto | null };
};
