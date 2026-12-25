/**
 * Laufenden Ton in Sprechabschnitte teilen – für Live-Untertitel.
 *
 * Whisper rechnet stückweise, nicht fortlaufend. Geschnitten wird deshalb
 * dort, wo eine Pause ist; redet jemand ohne Punkt und Komma, spätestens nach
 * {@link LAENGSTENS_S} Sekunden, und zwar an der leisesten Stelle kurz davor –
 * am ehesten zwischen zwei Wörtern. Stille kommt gar nicht erst heraus: Dann
 * rechnet nichts, und das Modell kann nichts erfinden.
 *
 * Rein, ohne Browser (`segmente.test.ts`).
 */

/** Ein Rahmen: 20 ms. */
const RAHMEN_S = 0.02;
/** So lange still, dann ist der Abschnitt zu Ende. */
const PAUSE_S = 0.6;
/** So viel bleibt vor dem ersten Laut stehen (leise Anlaute). */
const VORLAUF_S = 0.3;
/** Whisper rechnet je Aufruf gleich lang – längere Stücke sind günstiger, kürzere schneller da. */
export const LAENGSTENS_S = 8;
/** So weit zurück wird beim Zwangsschnitt die leiseste Stelle gesucht. */
const SCHNITT_S = 1.5;
/** Weniger Stimme als das ist ein Klick oder Räuspern. */
const MINDESTENS_S = 0.2;
/** Darunter ist es Stille, egal wie ruhig der Raum ist (dBFS). */
const LEISESTENS_DB = -52;
/** So weit muss die Stimme über dem Grundrauschen liegen. */
const ABSTAND_DB = 9;

export interface Abschnitt {
  /** Mono, in der Rate, in der eingespeist wurde. */
  ton: Float32Array;
  /** Wann der Abschnitt begann (dieselbe Uhr wie `jetzt` beim Einspeisen). */
  beginn: number;
  dauerS: number;
}

export class Segmentierer {
  private readonly rahmen: number;
  private rest: Float32Array = new Float32Array(0);
  /** Vorlauf bzw. laufender Abschnitt, rahmenweise. */
  private puffer: { ton: Float32Array; db: number; stimme: boolean }[] = [];
  private imAbschnitt = false;
  private stille = 0;
  private boden = -60;
  /** Beim Zwangsschnitt sprach jemand schon: Der Rest zählt auch, wenn er kurz ist. */
  private fortsetzung = false;

  constructor(private readonly rate: number) {
    this.rahmen = Math.round(rate * RAHMEN_S);
  }

  /** `jetzt`: Zeit am ENDE von `ton`, in ms. */
  einspeisen(ton: Float32Array, jetzt: number): Abschnitt[] {
    const fertig: Abschnitt[] = [];
    const alles = new Float32Array(this.rest.length + ton.length);
    alles.set(this.rest);
    alles.set(ton, this.rest.length);
    let ab = 0;
    for (; ab + this.rahmen <= alles.length; ab += this.rahmen) {
      const ende = jetzt - ((alles.length - ab - this.rahmen) / this.rate) * 1000;
      const a = this.rahmenDazu(alles.slice(ab, ab + this.rahmen), ende);
      if (a) fertig.push(a);
    }
    this.rest = alles.slice(ab);
    return fertig;
  }

  /** Was gerade läuft, abschliessen (stumm geschaltet, ausgeschaltet). */
  abschliessen(jetzt: number): Abschnitt | null {
    const a = this.imAbschnitt ? this.ausgeben(this.puffer.length, jetzt) : null;
    this.verwerfen();
    return a;
  }

  /** Alles vergessen, was noch nicht herausgegeben ist. */
  verwerfen(): void {
    this.rest = new Float32Array(0);
    this.puffer = [];
    this.imAbschnitt = false;
    this.fortsetzung = false;
    this.stille = 0;
  }

  private rahmenDazu(ton: Float32Array, ende: number): Abschnitt | null {
    let summe = 0;
    for (const x of ton) summe += x * x;
    const db = 10 * Math.log10(summe / ton.length + 1e-10);
    const stimme = db > Math.max(this.boden + ABSTAND_DB, LEISESTENS_DB);
    // Das Grundrauschen fällt schnell und steigt langsam: Es folgt einem
    // Lüfter, aber nicht einem Satz.
    if (db < this.boden) this.boden = Math.max(-80, this.boden + (db - this.boden) * 0.3);
    else this.boden += Math.min(db - this.boden, stimme ? 0.02 : 0.1);

    this.puffer.push({ ton, db, stimme });
    if (!this.imAbschnitt) {
      if (stimme) {
        this.imAbschnitt = true;
        this.stille = 0;
      } else if (this.puffer.length > VORLAUF_S / RAHMEN_S) {
        this.puffer.shift();
      }
      return null;
    }
    this.stille = stimme ? 0 : this.stille + 1;
    if (this.stille * RAHMEN_S >= PAUSE_S) {
      const a = this.ausgeben(this.puffer.length, ende);
      this.puffer = [];
      this.imAbschnitt = false;
      this.fortsetzung = false;
      this.stille = 0;
      return a;
    }
    if (this.puffer.length * RAHMEN_S >= LAENGSTENS_S) {
      const von = this.puffer.length - Math.round(SCHNITT_S / RAHMEN_S);
      let schnitt = von;
      for (let i = von; i < this.puffer.length; i++) {
        if (this.puffer[i].db <= this.puffer[schnitt].db) schnitt = i;
      }
      const a = this.ausgeben(schnitt, ende);
      this.puffer = this.puffer.slice(schnitt);
      this.fortsetzung = true;
      return a;
    }
    return null;
  }

  private ausgeben(anzahl: number, ende: number): Abschnitt | null {
    const teil = this.puffer.slice(0, anzahl);
    const stimme = teil.filter((r) => r.stimme).length * RAHMEN_S;
    if (stimme < MINDESTENS_S && !(this.fortsetzung && stimme > 0)) return null;
    const ton = new Float32Array(teil.length * this.rahmen);
    teil.forEach((r, i) => ton.set(r.ton, i * this.rahmen));
    return {
      ton,
      beginn: ende - this.puffer.length * RAHMEN_S * 1000,
      dauerS: ton.length / this.rate,
    };
  }
}
