/**
 * Darf ich dieses abgelegte Bild noch zeigen?
 *
 * Der Dienst-Arbeiter legt Medien ab und liefert sie danach aus dem Gerät.
 * Die Rechteprüfung des Servers (`serve` in `modules/media.rs`) erreicht ein
 * abgelegtes Bild deshalb nie wieder: Wer aus einem Gespräch austrat, wem ein
 * Bild aus einer Sammlung genommen oder wer gesperrt wurde, sah es bis zum
 * Abmelden weiter.
 *
 * Hier die Buchführung dazu, ohne Cache-API und ohne Netz – beides reicht
 * `sw.ts` hinein, damit sich das hier ohne Arbeiter prüfen lässt:
 *
 *   * Je Anhang steht, wann der Server zuletzt Ja gesagt hat. Ist das länger
 *     als `PRUEF_ABSTAND_MS` her, wird vor dem Ausliefern gefragt.
 *   * Gefragt wird gebündelt: Was innerhalb von `PRUEF_BUENDEL_MS` anfällt
 *     (ein Chat voller Bilder), geht in EINER Anfrage hinaus.
 *   * Keine Antwort (offline, abgemeldet, Zeitüberschreitung) heisst: nichts
 *     entscheiden. Das Bild bleibt, sonst wäre der Speicher offline wertlos.
 */

/** So lange gilt ein Ja des Servers. */
export const PRUEF_ABSTAND_MS = 5 * 60_000;
/** So lange sammelt der Arbeiter Kennungen, bevor er fragt. */
export const PRUEF_BUENDEL_MS = 30;
/** Länger wartet ein abgelegtes Bild nicht auf die Antwort. */
export const PRUEF_FRIST_MS = 2_500;
/** Wie der Server (`PRUEFEN_HOECHSTENS`). */
export const PRUEF_HOECHSTENS = 200;

const MEDIEN_PFAD = /\/api\/v1\/media\/([0-9a-f-]{36})(?:\/(?:bytes|download))?$/;

/** Die Anhangskennung aus einer Medienadresse – `null`, wenn keine. */
export function anhangAusPfad(pfad: string): string | null {
  return MEDIEN_PFAD.exec(pfad)?.[1] ?? null;
}

/** Fragt den Server; `null` heisst „keine Auskunft“. */
export type EntzugAbfrage = (ids: string[]) => Promise<string[] | null>;

export interface PrueferOptionen {
  abfrage: EntzugAbfrage;
  jetzt?: () => number;
  planen?: (fn: () => void, ms: number) => unknown;
  /** Bekannte Prüfzeitpunkte, etwa aus dem Speicher geladen. */
  geprueft?: Record<string, number>;
}

export interface Pruefer {
  /** Hat der Server vor kurzem Ja gesagt? */
  frisch(id: string): boolean;
  /** Wahr nur, wenn der Server ausdrücklich Nein sagt. */
  entzogen(id: string): Promise<boolean>;
  /** Der Server hat gerade selbst ausgeliefert, also geprüft. */
  vermerken(id: string): void;
  /** Zum Ablegen: nur, was noch gilt. */
  stand(): Record<string, number>;
}

export function medienPruefer(optionen: PrueferOptionen): Pruefer {
  const jetzt = optionen.jetzt ?? (() => Date.now());
  const planen = optionen.planen ?? ((fn, ms) => setTimeout(fn, ms));
  const geprueft = new Map(Object.entries(optionen.geprueft ?? {}));
  let offen = new Map<string, ((weg: boolean) => void)[]>();
  let geplant = false;

  const frisch = (id: string) => {
    const zeit = geprueft.get(id);
    return zeit !== undefined && jetzt() - zeit < PRUEF_ABSTAND_MS && zeit <= jetzt();
  };

  const mitFrist = (frage: Promise<string[] | null>) =>
    Promise.race([
      frage.catch(() => null),
      new Promise<null>((fertig) => planen(() => fertig(null), PRUEF_FRIST_MS)),
    ]);

  async function abschicken(): Promise<void> {
    geplant = false;
    const runde = offen;
    offen = new Map();
    const ids = [...runde.keys()];
    for (let i = 0; i < ids.length; i += PRUEF_HOECHSTENS) {
      const teil = ids.slice(i, i + PRUEF_HOECHSTENS);
      const antwort = await mitFrist(optionen.abfrage(teil));
      const weg = new Set(antwort ?? []);
      for (const id of teil) {
        const nein = antwort !== null && weg.has(id);
        if (antwort !== null) {
          if (nein) geprueft.delete(id);
          else geprueft.set(id, jetzt());
        }
        for (const melden of runde.get(id) ?? []) melden(nein);
      }
    }
  }

  return {
    frisch,
    entzogen(id) {
      if (frisch(id)) return Promise.resolve(false);
      return new Promise<boolean>((fertig) => {
        const warten = offen.get(id);
        if (warten) warten.push(fertig);
        else offen.set(id, [fertig]);
        if (!geplant) {
          geplant = true;
          planen(() => void abschicken(), PRUEF_BUENDEL_MS);
        }
      });
    },
    vermerken(id) {
      geprueft.set(id, jetzt());
    },
    stand() {
      const ergebnis: Record<string, number> = {};
      for (const [id, zeit] of geprueft) if (frisch(id)) ergebnis[id] = zeit;
      return ergebnis;
    },
  };
}
