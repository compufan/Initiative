/* Läuft im Ton-Faden: sammelt das eigene Mikrofon in Häppchen für die Seite. */
/* global AudioWorkletProcessor, registerProcessor */
class Mikrofon extends AudioWorkletProcessor {
  constructor() {
    super();
    this.puffer = new Float32Array(4096);
    this.pos = 0;
  }

  process(eingaenge) {
    const spuren = eingaenge[0];
    if (!spuren || spuren.length === 0) return true;
    for (let i = 0; i < spuren[0].length; i++) {
      let summe = 0;
      for (const spur of spuren) summe += spur[i];
      this.puffer[this.pos++] = summe / spuren.length;
      if (this.pos === this.puffer.length) {
        this.port.postMessage(this.puffer, [this.puffer.buffer]);
        this.puffer = new Float32Array(4096);
        this.pos = 0;
      }
    }
    return true;
  }
}
registerProcessor('initiative-mikrofon', Mikrofon);
