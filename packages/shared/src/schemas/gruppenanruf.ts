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
  /** Fehlt für Gäste – der Chat geht sie nichts an. */
  conversationId: string | null;
  gestartetVon: string | null;
  video: boolean;
  /** Gesetzt: Medien Ende-zu-Ende verschlüsselt, Schlüssel aus dieser Epoche. */
  e2eEpoche: number | null;
  /**
   * Verschlüsselt mit einem Schlüssel nur für diesen Anruf, je Person verpackt
   * (`GET /gruppenanrufe/{id}/schluessel`) – sobald Gäste dabei sind.
   */
  eigenerSchluessel: boolean;
  /** Aus einem Anruf zu zweit gewachsen. */
  konferenz: boolean;
  begonnenAt: string;
  /** Wer gerade dabei ist. */
  teilnehmer: GruppenanrufTeilnehmerDto[];
  /** Bei wem es noch klingelt (nur Dazugeholte). */
  klingelt: { userId: string; name: string }[];
}

/** Ein Anruf, der bei mir klingelt. */
export interface GruppenanrufKlingeltDto {
  anrufId: string;
  /** Beides fehlt für Gäste. */
  conversationId: string | null;
  titel: string | null;
  von: string | null;
  vonName: string;
  video: boolean;
  verschluesselt: boolean;
  /** Von jemandem dazugeholt (nicht: in der Gruppe begann ein Anruf). */
  persoenlich: boolean;
  /** So viele Sekunden klingelt es noch. */
  nochS: number;
}

/** Öffentliche Schlüssel einer Person (für verpackte Anrufschlüssel). */
export interface AnrufKontoDto {
  userId: string;
  ecdhPublic: string;
  ecdsaPublic: string;
  fingerabdruck: string;
  geaendertAt: string;
}

/** `GET /gruppenanrufe/einladbar?ids=…`. */
export interface EinladbarDto {
  userId: string;
  name: string;
  /** Warum nicht; `null`: geht. */
  grund: string | null;
  konto: AnrufKontoDto | null;
}

/** `POST /gruppenanrufe/{id}/einladen` bzw. `POST /anrufe/{id}/konferenz`. */
export interface EinladungBody {
  personen: string[];
  /** Der Schlüssel ist frisch gewürfelt – der Anruf hatte noch keinen eigenen. */
  neuerSchluessel?: boolean;
  schluessel?: { userId: string; verpackt: string; signatur: string }[];
}

export interface EinladungErgebnisDto {
  anruf: GruppenanrufDto;
  /** Namen derer, die gerade telefonieren – dort klingelt es nicht. */
  besetzt: string[];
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
  konferenz?: boolean;
  /** Dazugeholte, die nicht im Chat sind. */
  gaeste?: { id: string; name: string }[];
}

/** Server → Gerät. `anruf: null` heisst: vorbei. */
export type GruppenanrufServerEreignis =
  | {
      type: 'gruppenanruf.aktualisiert';
      payload: { conversationId: string; anruf: GruppenanrufDto | null };
    }
  /** Dasselbe für Gäste, die im Anruf sind. */
  | {
      type: 'gruppenanruf.gast';
      payload: { anrufId: string; anruf: GruppenanrufDto | null };
    }
  | { type: 'gruppenanruf.klingelt'; payload: { anruf: GruppenanrufKlingeltDto } }
  /** Bei mir hört es auf: angenommen, abgelehnt (auch anderswo) oder vorbei. */
  | { type: 'gruppenanruf.klingelt_aus'; payload: { anrufId: string } }
  /** Was aus jemandem wurde, den ich dazuholen wollte. */
  | {
      type: 'gruppenanruf.antwort';
      payload: {
        anrufId: string;
        userId: string;
        name: string;
        ausgang: 'angenommen' | 'abgelehnt' | 'verpasst';
      };
    };
