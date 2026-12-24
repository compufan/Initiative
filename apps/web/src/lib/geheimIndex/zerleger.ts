/**
 * Der Zerleger (SentencePiece Unigram) des Textmodells – klein und nur für
 * dieses eine: NFKC, Leerzeichen als „▁“, Viterbi über die Bewertungen aus
 * `tokenizer.json`. Geprüft gegen die Bibliothek des Servers
 * (`zerleger.test.ts`, Referenzwerte).
 */
const ANFANG = 0;
const ENDE = 2;
const UNBEKANNT = 3;
/** Abzug für ein Zeichen, das es im Wortschatz nicht gibt (wie SentencePiece). */
const UNK_ABZUG = 10;

export class Zerleger {
  private readonly nummern = new Map<string, number>();
  private readonly werte: Float64Array;
  private readonly laengste: number;
  private readonly schlecht: number;

  constructor(vocab: [string, number][]) {
    this.werte = new Float64Array(vocab.length);
    let laengste = 1;
    let min = 0;
    vocab.forEach(([stueck, wert], i) => {
      this.nummern.set(stueck, i);
      this.werte[i] = wert;
      if (stueck.length > laengste) laengste = stueck.length;
      if (wert < min) min = wert;
    });
    this.laengste = Math.min(laengste, 64);
    this.schlecht = min - UNK_ABZUG;
  }

  static ausDatei(json: string): Zerleger {
    const t = JSON.parse(json) as { model: { vocab: [string, number][] } };
    return new Zerleger(t.model.vocab);
  }

  /** Token-Nummern mit Anfang und Ende, höchstens `max`. */
  zerlegen(text: string, max = 256): number[] {
    const norm = text
      .normalize('NFKC')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f\u200b-\u200f\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const raus = [ANFANG];
    for (const wort of norm ? norm.split(' ') : []) {
      for (const n of this.wort(`▁${wort}`)) {
        if (raus.length >= max - 1) break;
        raus.push(n);
      }
    }
    raus.push(ENDE);
    return raus;
  }

  private wort(w: string): number[] {
    const n = w.length;
    const beste = new Float64Array(n + 1).fill(-Infinity);
    const von = new Int32Array(n + 1);
    const wer = new Int32Array(n + 1);
    beste[0] = 0;
    for (let i = 0; i < n; i += 1) {
      if (beste[i] === -Infinity) continue;
      const zeichen = w.codePointAt(i)! > 0xffff ? 2 : 1;
      let einzeln = false;
      for (let l = 1; l <= this.laengste && i + l <= n; l += 1) {
        const nr = this.nummern.get(w.slice(i, i + l));
        if (nr === undefined) continue;
        if (l === zeichen) einzeln = true;
        const wert = beste[i]! + this.werte[nr]!;
        if (wert > beste[i + l]!) {
          beste[i + l] = wert;
          von[i + l] = i;
          wer[i + l] = nr;
        }
      }
      if (!einzeln) {
        const wert = beste[i]! + this.schlecht;
        if (wert > beste[i + zeichen]!) {
          beste[i + zeichen] = wert;
          von[i + zeichen] = i;
          wer[i + zeichen] = UNBEKANNT;
        }
      }
    }
    const raus: number[] = [];
    for (let i = n; i > 0; i = von[i]!) {
      // Mehrere Unbekannte hintereinander sind eines.
      if (wer[i] === UNBEKANNT && raus[raus.length - 1] === UNBEKANNT) continue;
      raus.push(wer[i]!);
    }
    return raus.reverse();
  }
}
