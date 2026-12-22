import { expect, test } from '@playwright/test';

/**
 * Die Farbrechnung steht zweimal: in TypeScript (`ton.ts`) und in GLSL
 * (`tonGpu.ts`). Das ist die einzige Verdopplung im ganzen Vorhaben, und sie
 * hat einen Grund – ein Foto mit zwölf Millionen Bildpunkten sechzigmal in
 * der Sekunde durchzurechnen, kann kein Prozessor.
 *
 * Zwei Fassungen derselben Formel driften auseinander, meist an dem Tag, an
 * dem niemand hinsieht. Deshalb dieser Test: ein Testbild aus 4096 Farben
 * durch beide Wege, Bildpunkt für Bildpunkt verglichen. Er ist die
 * Rechtfertigung dafür, dass es die zweite Fassung überhaupt geben darf.
 *
 * Er braucht keinen Anmeldevorgang und keine Datenbank – nur eine Seite, auf
 * der die Bündel der App geladen sind.
 */

/** Elf Einstellungen: einzeln, in Kombination und an den Anschlägen. */
const FAELLE: Record<string, Record<string, number>>[] = [];

test('GLSL und TypeScript rechnen dieselben Farben', async ({ page }) => {
  void FAELLE;
  await page.goto('/');

  const ergebnis = await page.evaluate(async () => {
    /*
     * Über die Adresse und nicht über einen festen Import: Der Test läuft im
     * Browser gegen den Entwicklungsserver, der `/src/...` von sich aus
     * übersetzt. Der Pfad steht in einer Variablen, damit TypeScript ihn
     * nicht aufzulösen versucht – die Typen kommen aus dem `as` daneben.
     */
    const ladeTon = '/src/modules/bild/ton.ts';
    const ladeGpu = '/src/modules/bild/tonGpu.ts';
    const ton = (await import(
      /* @vite-ignore */ ladeTon
    )) as typeof import('../src/modules/bild/ton.js');
    const gpu = (await import(
      /* @vite-ignore */ ladeGpu
    )) as typeof import('../src/modules/bild/tonGpu.js');

    // Ein Testbild, das den Farbwürfel gleichmässig abtastet: 64 × 64
    // Bildpunkte, 4096 Farben, darunter alle acht Ecken.
    const kante = 64;
    const quelle = document.createElement('canvas');
    quelle.width = kante;
    quelle.height = kante;
    /*
     * Quelle UND Ablesen im Arbeitsraum – nicht in sRGB.
     *
     * Geprüft wird die FORMEL, nicht der Farbraum: `tonPunkt` soll genau die
     * Zahlen bekommen, die auch der Schattierer sieht. Läge die Quelle in
     * sRGB und die Kette in Display-P3, rechnete der Browser zweimal um, und
     * der Vergleich mässe die Umrechnung statt der Formel – gemessen 127
     * Stufen von 255, und keine einzige davon wäre ein Fehler in der
     * Rechnung.
     */
    // Der Pfad steht in einer Variablen, damit TypeScript ihn nicht
    // aufzulösen versucht – wie bei den Modulen darüber.
    const ladeRaum = '/src/modules/bild/farbraum.ts';
    const raum = (await import(
      /* @vite-ignore */ ladeRaum
    )) as typeof import('../src/modules/bild/farbraum.js');
    const qctx = raum.flaeche2d(quelle);
    if (!qctx) return { fehler: 'keine Leinwand' };
    const bild = qctx.createImageData(kante, kante);
    for (let i = 0; i < kante * kante; i += 1) {
      // 16 Stufen je Kanal, im Zickzack über die Fläche verteilt.
      const r = (i % 16) * 17;
      const g = (Math.floor(i / 16) % 16) * 17;
      const b = (Math.floor(i / 256) % 16) * 17;
      bild.data[i * 4] = r;
      bild.data[i * 4 + 1] = g;
      bild.data[i * 4 + 2] = b;
      bild.data[i * 4 + 3] = 255;
    }
    qctx.putImageData(bild, 0, 0);

    const faelle: { name: string; a: import('../src/modules/bild/ton.js').Anpassung }[] = [
      { name: 'nur Belichtung +1', a: { ...ton.NEUTRAL, belichtung: 1 } },
      { name: 'nur Belichtung −2', a: { ...ton.NEUTRAL, belichtung: -2 } },
      { name: 'nur Kontrast +0,7', a: { ...ton.NEUTRAL, kontrast: 0.7 } },
      { name: 'nur Kontrast −0,7', a: { ...ton.NEUTRAL, kontrast: -0.7 } },
      { name: 'Lichter −1', a: { ...ton.NEUTRAL, lichter: -1 } },
      { name: 'Tiefen +1', a: { ...ton.NEUTRAL, tiefen: 1 } },
      { name: 'Schwarz +0,8', a: { ...ton.NEUTRAL, schwarz: 0.8 } },
      { name: 'Schwarz −0,8', a: { ...ton.NEUTRAL, schwarz: -0.8 } },
      { name: 'warm', a: { ...ton.NEUTRAL, waerme: 0.8, toenung: -0.4 } },
      { name: 'kühl', a: { ...ton.NEUTRAL, waerme: -0.8, toenung: 0.6 } },
      { name: 'Sättigung ±', a: { ...ton.NEUTRAL, saettigung: -0.6, dynamik: 0.9 } },
      {
        name: 'alles zusammen',
        a: {
          ...ton.NEUTRAL,
          belichtung: 0.6,
          kontrast: 0.35,
          lichter: -0.5,
          tiefen: 0.45,
          schwarz: 0.2,
          waerme: 0.3,
          toenung: -0.2,
          saettigung: 0.25,
          dynamik: 0.4,
        },
      },
      {
        name: 'alle Anschläge',
        a: {
          ...ton.NEUTRAL,
          belichtung: 3,
          kontrast: 1,
          lichter: 1,
          tiefen: 1,
          schwarz: -1,
          waerme: 1,
          toenung: 1,
          saettigung: 1,
          dynamik: 1,
        },
      },
    ];

    const berichte: { name: string; max: number; mittel: number }[] = [];
    const wege = new Set<string>();
    for (const fall of faelle) {
      const flaeche = gpu.getoentesBild(quelle, kante, kante, fall.a);
      wege.add(gpu.letzterWeg);
      if (flaeche === quelle) break;
      const zctx = raum.flaeche2d(document.createElement('canvas'), {
        willReadFrequently: true,
      });
      if (!zctx) return { fehler: 'keine Leinwand' };
      zctx.canvas.width = kante;
      zctx.canvas.height = kante;
      zctx.drawImage(flaeche as CanvasImageSource, 0, 0);
      const raus = zctx.getImageData(0, 0, kante, kante).data;

      let max = 0;
      let summe = 0;
      let n = 0;
      for (let i = 0; i < kante * kante; i += 1) {
        const soll = ton.tonPunkt(
          [bild.data[i * 4] / 255, bild.data[i * 4 + 1] / 255, bild.data[i * 4 + 2] / 255],
          fall.a,
        );
        for (let k = 0; k < 3; k += 1) {
          const fehler = Math.abs(raus[i * 4 + k] - soll[k] * 255);
          max = Math.max(max, fehler);
          summe += fehler;
          n += 1;
        }
      }
      berichte.push({ name: fall.name, max, mittel: summe / n });
    }
    return { wege: [...wege], berichte };
  });

  // Ohne WebGL2 sagt der Test das laut, statt still durchzugehen: Der
  // Rückfallweg würde die Grenze unten zwar ebenfalls reissen, aber die
  // Meldung hiesse dann „Formel weicht ab“ statt „hier gibt es keine
  // Grafikeinheit“.
  expect(ergebnis.fehler).toBeUndefined();
  expect(ergebnis.wege, 'es hat nicht die Grafikeinheit gerechnet').toEqual(['gpu']);
  expect(ergebnis.berichte?.length).toBe(13);

  for (const bericht of ergebnis.berichte ?? []) {
    /*
     * Zwei Stufen von 255 – das ist der Rundungsspielraum zwischen einer
     * Rechnung in `highp float` auf der Grafikeinheit und einer in `double`
     * im Prozessor, plus dem Weg durch acht Bit je Kanal. Alles darüber ist
     * ein echter Unterschied in der Formel.
     */
    expect(bericht.max, `${bericht.name}: grösster Fehler`).toBeLessThanOrEqual(2);
    expect(bericht.mittel, `${bericht.name}: mittlerer Fehler`).toBeLessThan(0.6);
  }
});

test('ohne Grafikeinheit rechnet der Prozessor dasselbe', async ({ page }) => {
  /*
   * Der Rückfallweg. Er benutzt die Farbtabelle aus `ton.ts` und ist damit
   * etwas ungenauer als die Rechnung selbst – nachgemessen unter sechs
   * Stufen von 255 im schlimmsten Fall, im Mittel unter einer halben. Der
   * Test hält ihn dort fest: Wer die Tabelle verkleinert oder die Achse
   * begradigt, sieht es hier.
   */
  await page.goto('/');
  const ergebnis = await page.evaluate(async () => {
    const ladeTon = '/src/modules/bild/ton.ts';
    const ton = (await import(
      /* @vite-ignore */ ladeTon
    )) as typeof import('../src/modules/bild/ton.js');
    const a = { ...ton.NEUTRAL, belichtung: 0.6, kontrast: 0.35, tiefen: 0.45, saettigung: 0.25 };
    const lut = ton.lutBauen(a);
    let max = 0;
    let summe = 0;
    let n = 0;
    for (let r = 0; r <= 255; r += 15) {
      for (let g = 0; g <= 255; g += 15) {
        for (let b = 0; b <= 255; b += 15) {
          const soll = ton.tonPunkt([r / 255, g / 255, b / 255], a);
          const ist = ton.lutAnwenden(lut, r, g, b);
          for (let k = 0; k < 3; k += 1) {
            const fehler = Math.abs(ist[k] - soll[k] * 255);
            max = Math.max(max, fehler);
            summe += fehler;
            n += 1;
          }
        }
      }
    }
    return { max, mittel: summe / n };
  });
  expect(ergebnis.max).toBeLessThan(6);
  expect(ergebnis.mittel).toBeLessThan(0.5);
});

test('die Tonwerte kommen im fertigen Bild an – auch unter einem Verpixel-Strich', async ({
  page,
}) => {
  /*
   * Der Weg vom Regler bis ins Ergebnis, ohne Bedienoberfläche.
   *
   * Drei Fallen stecken darin, und alle drei sind schon zugeschnappt:
   *
   * 1. Die Tonwerte müssen im fertigen Bild landen, nicht nur in der Vorschau.
   * 2. `unkenntlich` liest einen Ausschnitt aus dem Quellbild. Seit dort das
   *    getönte Bild steht – und das in Arbeitsgrösse, nicht in voller – muss
   *    der Ausschnitt umgerechnet werden. Deshalb ist das Testbild 4000
   *    Punkte breit: Die Ausgabe deckelt bei 2560, der Massstab ist also
   *    0,64, und ein nicht umgerechneter Ausschnitt läse anderthalb mal zu
   *    weit rechts – hier mitten in der hellen Hälfte.
   * 3. Der Weichzeichner merkt sich sein Ergebnis je Strich. Deshalb wird
   *    hier DERSELBE Strich zweimal gezeichnet, einmal ohne und einmal mit
   *    Belichtung. Fiele der Merkzettel nicht, verpixelte der zweite Durchgang
   *    weiter das dunkle Foto von vorhin.
   */
  await page.goto('/');
  const ergebnis = await page.evaluate(async () => {
    const ladeTon = '/src/modules/bild/ton.ts';
    const ladeDoc = '/src/modules/bild/doc.ts';
    const ladeZeichnen = '/src/modules/bild/zeichnen.ts';
    const ton = (await import(
      /* @vite-ignore */ ladeTon
    )) as typeof import('../src/modules/bild/ton.js');
    const doc = (await import(
      /* @vite-ignore */ ladeDoc
    )) as typeof import('../src/modules/bild/doc.js');
    const zeichnen = (await import(
      /* @vite-ignore */ ladeZeichnen
    )) as typeof import('../src/modules/bild/zeichnen.js');

    // Zwei klar getrennte Hälften: links dunkel, rechts hell. Breit genug,
    // dass die Ausgabe verkleinert – genau dann greift `quellSkala`.
    const W = 4000;
    const H = 1000;
    const quelle = document.createElement('canvas');
    quelle.width = W;
    quelle.height = H;
    const qctx = quelle.getContext('2d');
    if (!qctx) return { fehler: 'keine Leinwand' };
    qctx.fillStyle = 'rgb(60, 60, 60)';
    qctx.fillRect(0, 0, W / 2, H);
    qctx.fillStyle = 'rgb(200, 200, 200)';
    qctx.fillRect(W / 2, 0, W / 2, H);

    const lesen = (leinwand: HTMLCanvasElement, anteilX: number) => {
      const ctx = leinwand.getContext('2d', { willReadFrequently: true });
      const x = Math.round(leinwand.width * anteilX);
      const y = Math.round(leinwand.height / 2);
      const d = ctx?.getImageData(x, y, 1, 1).data;
      return d ? [d[0], d[1], d[2]] : [-1, -1, -1];
    };

    // EIN Strichobjekt, das in beiden Durchgängen dasselbe bleibt – nur so
    // wird der Merkzettel überhaupt befragt.
    const strich = {
      farbe: '#000000',
      breite: 300,
      punkte: [1200, 500, 1700, 500],
      art: 'pixel' as const,
    };

    const grund = { ...doc.neuesDoc(W, H), striche: [strich] };
    const ohne = zeichnen.zeichneAusgabe(quelle, W, H, grund);
    const hell = { ...grund, anpassung: { ...ton.NEUTRAL, belichtung: 1 } };
    const mit = zeichnen.zeichneAusgabe(quelle, W, H, hell);

    const sollDunkel = ton.tonPunkt([60 / 255, 60 / 255, 60 / 255], hell.anpassung);
    return {
      massstab: ohne.width / W,
      // 0,35 der Breite ist Quellpunkt 1400 – mitten im Strich (1050 … 1850)
      // und noch weit von der hellen Hälfte (ab 2000) entfernt. Wer den
      // Ausschnitt nicht umrechnet, liest bei 1400 / 0,64 = 2188 und damit
      // schon im Hellen.
      ohneUnterStrich: lesen(ohne, 0.35),
      ohneNeben: lesen(ohne, 0.8),
      mitUnterStrich: lesen(mit, 0.35),
      mitNeben: lesen(mit, 0.8),
      sollDunkel: sollDunkel.map((v) => Math.round(v * 255)),
    };
  });

  expect(ergebnis.fehler).toBeUndefined();
  // Die Ausgabe ist wirklich verkleinert – sonst prüfte Falle 2 nichts.
  expect(ergebnis.massstab).toBeLessThan(0.7);

  // Ohne Regler bleibt unter dem Strich das dunkle Grau stehen: Eine
  // gleichmässige Fläche bleibt beim Verpixeln gleichmässig.
  expect(Math.abs((ergebnis.ohneUnterStrich?.[0] ?? 0) - 60)).toBeLessThanOrEqual(3);
  expect(Math.abs((ergebnis.ohneNeben?.[0] ?? 0) - 200)).toBeLessThanOrEqual(3);

  // Mit einer Blende mehr steht dort der getönte Wert – rund 85, nicht 60
  // und nicht 120. Eine Blende ist doppeltes Licht, kein doppelter Zahlenwert.
  expect(ergebnis.sollDunkel?.[0]).toBeGreaterThan(80);
  expect(ergebnis.sollDunkel?.[0]).toBeLessThan(90);
  expect(
    Math.abs((ergebnis.mitUnterStrich?.[0] ?? 0) - (ergebnis.sollDunkel?.[0] ?? 0)),
  ).toBeLessThanOrEqual(3);
  expect(ergebnis.mitNeben?.[0]).toBeGreaterThan(230);
});

test('das Foto geht einmal auf die Grafikeinheit, nicht bei jeder Reglerraste', async ({
  page,
}) => {
  /*
   * Ein Bestandsfehler, gefunden beim Entwurf von Stufe 4.
   *
   * `aufGpu` lud bei JEDEM Bild das ganze Foto neu in die Textur. Bei
   * 4000 × 3000 sind das zwölf Megapixel, also rund 48 MB über den Bus – je
   * Reglerraste, und ein Reglerzug macht davon Dutzende. Der Merkzettel eine
   * Ebene darüber half nicht: Er verfehlt ja gerade dann, wenn sich der
   * Regler bewegt.
   *
   * Gezählt statt gemessen: Eine Zeitmessung an dieser Stelle wäre auf einem
   * ausgelasteten Bauserver launisch, ein Zähler ist es nie.
   */
  await page.goto('/');
  const ergebnis = await page.evaluate(async () => {
    const ladeTon = '/src/modules/bild/ton.ts';
    const ladeGpu = '/src/modules/bild/tonGpu.ts';
    const ton = (await import(
      /* @vite-ignore */ ladeTon
    )) as typeof import('../src/modules/bild/ton.js');
    const gpu = (await import(
      /* @vite-ignore */ ladeGpu
    )) as typeof import('../src/modules/bild/tonGpu.js');

    const quelle = document.createElement('canvas');
    quelle.width = 4000;
    quelle.height = 3000;
    const qctx = quelle.getContext('2d');
    if (!qctx) return { fehler: 'keine Leinwand' };
    qctx.fillStyle = '#5a5a5a';
    qctx.fillRect(0, 0, 4000, 3000);

    // Arbeitsgrösse wie in der Ansicht: 1200 lange Kante.
    const bw = 1200;
    const bh = 900;
    // Einmal vorweg, damit der Zähler nur den Reglerzug misst.
    gpu.getoentesBild(quelle, bw, bh, { ...ton.NEUTRAL, belichtung: 0.01 });
    const vorher = gpu.zaehler.quellHochladen;
    for (let i = 1; i <= 20; i += 1) {
      gpu.getoentesBild(quelle, bw, bh, { ...ton.NEUTRAL, belichtung: i / 20 });
    }
    const nachRegler = gpu.zaehler.quellHochladen - vorher;

    // Eine andere Arbeitsgrösse (das Speichern) muss dagegen neu hochladen.
    gpu.getoentesBild(quelle, 2560, 1920, { ...ton.NEUTRAL, belichtung: 0.5 });
    const nachGroesse = gpu.zaehler.quellHochladen - vorher - nachRegler;

    return { weg: gpu.letzterWeg, nachRegler, nachGroesse };
  });

  expect(ergebnis.fehler).toBeUndefined();
  expect(ergebnis.weg, 'ohne Grafikeinheit zählt der Test nichts').toBe('gpu');
  // Zwanzig Reglerrasten, ein Hochladen.
  expect(ergebnis.nachRegler).toBe(0);
  // Aber eine neue Arbeitsgrösse braucht wirklich eine neue Textur.
  expect(ergebnis.nachGroesse).toBe(1);
});

test('nach dem Freigeben der Puffer rechnet die Grafikeinheit dasselbe wie vorher', async ({
  page,
}) => {
  /*
   * Beim Schliessen des Editors gibt `gpuSpeicherFreigeben` Quelltextur,
   * Zeichenfläche und Zettel frei. Danach darf nichts Altes mehr gereicht
   * werden: Das nächste Bild muss neu hochgeladen und genauso gerechnet
   * werden – auf der Grafikeinheit, nicht still auf dem Prozessor.
   */
  await page.goto('/');
  const ergebnis = await page.evaluate(async () => {
    const ladeTon = '/src/modules/bild/ton.ts';
    const ladeGpu = '/src/modules/bild/tonGpu.ts';
    const ton = (await import(
      /* @vite-ignore */ ladeTon
    )) as typeof import('../src/modules/bild/ton.js');
    const gpu = (await import(
      /* @vite-ignore */ ladeGpu
    )) as typeof import('../src/modules/bild/tonGpu.js');

    const quelle = document.createElement('canvas');
    quelle.width = 64;
    quelle.height = 48;
    const qctx = quelle.getContext('2d');
    if (!qctx) return { fehler: 'keine Leinwand' };
    const verlauf = qctx.createLinearGradient(0, 0, 64, 48);
    verlauf.addColorStop(0, '#203040');
    verlauf.addColorStop(1, '#e0c080');
    qctx.fillStyle = verlauf;
    qctx.fillRect(0, 0, 64, 48);

    const lesen = (bild: CanvasImageSource) => {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 48;
      const ctx = c.getContext('2d');
      ctx?.drawImage(bild, 0, 0);
      return Array.from(ctx?.getImageData(0, 0, 64, 48).data ?? []);
    };
    const a = { ...ton.NEUTRAL, belichtung: 0.4, kontrast: 0.3 };
    const vorher = lesen(gpu.getoentesBild(quelle, 64, 48, a));
    const hochVorher = gpu.zaehler.quellHochladen;
    gpu.gpuSpeicherFreigeben();
    const nachher = lesen(gpu.getoentesBild(quelle, 64, 48, a));
    return {
      weg: gpu.letzterWeg,
      gleich: vorher.every((wert, i) => wert === nachher[i]),
      neuHochgeladen: gpu.zaehler.quellHochladen - hochVorher,
    };
  });

  expect(ergebnis.fehler).toBeUndefined();
  expect(ergebnis.weg).toBe('gpu');
  expect(ergebnis.neuHochgeladen).toBe(1);
  expect(ergebnis.gleich).toBe(true);
});

/**
 * Dieselbe Prüfung für den Feinschliff: Kurven und Farbbänder.
 *
 * Eine eigene Prüfung und keine weiteren Fälle in der oberen: Dort wird gegen
 * `tonPunkt` gehalten, und der Feinschliff steht ausdrücklich NACH der Kette –
 * er gehört nicht in `tonPunkt`, weil eine Kurve keine Zahl ist und nicht in
 * die Farbtabelle je Bereich passt.
 *
 * Was hier auseinanderlaufen kann, ist mehr als bei den elf Reglern: Die
 * Kurve wird auf beiden Wegen aus DERSELBEN Tabelle gelesen (das ist der
 * Zweck der Tabelle), aber die HSL-Rechnung der Bänder steht zweimal – einmal
 * in TypeScript, einmal in GLSL, mit Verzweigungen über `max` und `==`. Genau
 * dort driftet es, wenn jemand eine Zeile ändert.
 */
test('Kurven und Farbbänder rechnen auf beiden Wegen dasselbe', async ({ page }) => {
  await page.goto('/');

  const ergebnis = await page.evaluate(async () => {
    const ladeTon = '/src/modules/bild/ton.ts';
    const ladeFein = '/src/modules/bild/fein.ts';
    const ladeGpu = '/src/modules/bild/tonGpu.ts';
    const ton = (await import(
      /* @vite-ignore */ ladeTon
    )) as typeof import('../src/modules/bild/ton.js');
    const fein = (await import(
      /* @vite-ignore */ ladeFein
    )) as typeof import('../src/modules/bild/fein.js');
    const gpu = (await import(
      /* @vite-ignore */ ladeGpu
    )) as typeof import('../src/modules/bild/tonGpu.js');

    const kante = 64;
    const quelle = document.createElement('canvas');
    quelle.width = kante;
    quelle.height = kante;
    // Der Pfad steht in einer Variablen, damit TypeScript ihn nicht
    // aufzulösen versucht – wie bei den Modulen darüber.
    const ladeRaum = '/src/modules/bild/farbraum.ts';
    const raum = (await import(
      /* @vite-ignore */ ladeRaum
    )) as typeof import('../src/modules/bild/farbraum.js');
    const qctx = raum.flaeche2d(quelle);
    if (!qctx) return { fehler: 'keine Leinwand' };
    const bild = qctx.createImageData(kante, kante);
    for (let i = 0; i < kante * kante; i += 1) {
      bild.data[i * 4] = (i % 16) * 17;
      bild.data[i * 4 + 1] = (Math.floor(i / 16) % 16) * 17;
      bild.data[i * 4 + 2] = (Math.floor(i / 256) % 16) * 17;
      bild.data[i * 4 + 3] = 255;
    }
    qctx.putImageData(bild, 0, 0);

    const band = (index: number, werte: Partial<import('../src/modules/bild/fein.js').Farbband>) =>
      fein.BAENDER.map((_, i) =>
        i === index
          ? { farbton: 0, saettigung: 0, helligkeit: 0, ...werte }
          : { farbton: 0, saettigung: 0, helligkeit: 0 },
      );

    const sKurve = [
      { x: 0, y: 0 },
      { x: 0.25, y: 0.16 },
      { x: 0.75, y: 0.86 },
      { x: 1, y: 1 },
    ];

    const faelle: { name: string; a: import('../src/modules/bild/ton.js').Anpassung }[] = [
      {
        name: 'S-Kurve gesamt',
        a: { ...ton.NEUTRAL, kurven: { ...fein.KURVEN_NEUTRAL, gesamt: sKurve } },
      },
      {
        name: 'Blaukurve angehoben',
        a: {
          ...ton.NEUTRAL,
          kurven: {
            ...fein.KURVEN_NEUTRAL,
            blau: [
              { x: 0, y: 0.12 },
              { x: 1, y: 0.94 },
            ],
          },
        },
      },
      {
        name: 'alle vier Kurven',
        a: {
          ...ton.NEUTRAL,
          kurven: {
            gesamt: sKurve,
            rot: [{ x: 0.5, y: 0.58 }],
            gruen: [{ x: 0.5, y: 0.44 }],
            blau: [{ x: 0.25, y: 0.33 }],
          },
        },
      },
      { name: 'Grün kräftiger', a: { ...ton.NEUTRAL, baender: band(3, { saettigung: 0.8 }) } },
      { name: 'Blau dunkler', a: { ...ton.NEUTRAL, baender: band(5, { helligkeit: -0.6 }) } },
      { name: 'Orange gedreht', a: { ...ton.NEUTRAL, baender: band(1, { farbton: -0.9 }) } },
      {
        name: 'alle Bänder an den Anschlägen',
        a: {
          ...ton.NEUTRAL,
          baender: fein.BAENDER.map((_, i) => ({
            farbton: i % 2 === 0 ? 1 : -1,
            saettigung: i % 3 === 0 ? 1 : -0.7,
            helligkeit: i % 2 === 0 ? -0.5 : 0.5,
          })),
        },
      },
      {
        name: 'Regler, Kurve und Bänder zusammen',
        a: {
          ...ton.NEUTRAL,
          belichtung: 0.5,
          kontrast: 0.3,
          saettigung: 0.2,
          kurven: { ...fein.KURVEN_NEUTRAL, gesamt: sKurve },
          baender: band(4, { saettigung: -0.8, helligkeit: 0.4 }),
        },
      },
    ];

    const berichte: { name: string; weg: string; max: number; mittel: number }[] = [];
    const wege = new Set<string>();
    /*
     * BEIDE Wege, in einem Durchgang.
     *
     * Der Rückfallweg wendet den Feinschliff an einer anderen Stelle an – im
     * Prozessorcode, nach der Bereichsschleife. Ein Fehler dort (gar nicht
     * angewandt, oder vor den Bereichen statt danach) stünde in keiner
     * anderen Prüfung, weil alle anderen auf der Grafikeinheit rechnen.
     */
    for (const ohneGpu of [false, true]) {
      gpu.gpuAbschalten(ohneGpu);
      for (const fall of faelle) {
        const flaeche = gpu.getoentesBild(quelle, kante, kante, fall.a);
        wege.add(gpu.letzterWeg);
        if (flaeche === quelle) return { fehler: `${fall.name}: nichts gerechnet` };
        const zctx = raum.flaeche2d(document.createElement('canvas'), {
          willReadFrequently: true,
        });
        if (!zctx) return { fehler: 'keine Leinwand' };
        zctx.canvas.width = kante;
        zctx.canvas.height = kante;
        zctx.drawImage(flaeche as CanvasImageSource, 0, 0);
        const raus = zctx.getImageData(0, 0, kante, kante).data;

        const feld = fein.kurvenFeld(fall.a.kurven);
        let max = 0;
        let summe = 0;
        let n = 0;
        for (let i = 0; i < kante * kante; i += 1) {
          const roh: [number, number, number] = [
            bild.data[i * 4] / 255,
            bild.data[i * 4 + 1] / 255,
            bild.data[i * 4 + 2] / 255,
          ];
          const soll = fein.feinPunkt(ton.tonPunkt(roh, fall.a), feld, fall.a.baender);
          for (let k = 0; k < 3; k += 1) {
            const fehler = Math.abs(raus[i * 4 + k] - soll[k] * 255);
            max = Math.max(max, fehler);
            summe += fehler;
            n += 1;
          }
        }
        berichte.push({ name: fall.name, weg: gpu.letzterWeg, max, mittel: summe / n });
      }
    }
    gpu.gpuAbschalten(false);
    return { wege: [...wege], berichte };
  });

  expect(ergebnis.fehler).toBeUndefined();
  expect(ergebnis.wege, 'es wurden nicht beide Wege genommen').toEqual(['gpu', 'leinwand']);
  expect(ergebnis.berichte?.length).toBe(16);

  for (const bericht of ergebnis.berichte ?? []) {
    /*
     * Auf der Grafikeinheit zwei Stufen von 255, auf dem Rückfallweg sechs.
     *
     * Die zwei sind nicht grosszügiger, obwohl die HSL-Rechnung mehr
     * Gelegenheiten zum Abweichen hat als die elf Regler – gerade deshalb.
     * Wäre die Grenze weit, ginge genau der Fehler durch, den es zu finden
     * gilt: eine Zeile, die nur auf einem der beiden Wege geändert wurde.
     *
     * Die sechs auf dem Rückfallweg sind keine Nachlässigkeit, sondern die
     * Farbtabelle: Sie steht vor dem Feinschliff und bringt ihre eigenen
     * Stufen mit – dieselbe Zahl, die schon die Prüfung „ohne Grafikeinheit
     * rechnet der Prozessor dasselbe“ festhält.
     */
    const grenze = bericht.weg === 'gpu' ? 2 : 6;
    expect(bericht.max, `${bericht.name} (${bericht.weg}): grösster Fehler`).toBeLessThanOrEqual(
      grenze,
    );
    expect(bericht.mittel, `${bericht.name} (${bericht.weg}): mittlerer Fehler`).toBeLessThan(0.6);
  }
});

test('die Unschärfemaske sieht auf beiden Wegen gleich aus', async ({ page }) => {
  /*
   * Die Schärfe steht als Einzige nicht in der Farbtabelle: Sie braucht die
   * NACHBARN eines Bildpunktes, und eine Tabelle kennt nur den Punkt selbst.
   * Deshalb fällt sie aus dem Gleichstandstest darüber heraus – und deshalb
   * braucht sie einen eigenen.
   *
   * Der Schattierer und der Prozessorweg rechnen dasselbe Muster aus
   * fünfundzwanzig Stellen; wer eines von beiden ändert, muss das andere
   * mitziehen. Vorher war das nicht geprüft, und die beiden Wege hätten
   * beliebig auseinanderlaufen können – sichtbar erst an einem Foto, das auf
   * einem Gerät ohne Grafikeinheit anders aussieht.
   */
  await page.goto('/');

  const ergebnis = await page.evaluate(async () => {
    const ladeGpu = '/src/modules/bild/tonGpu.ts';
    const ladeTon = '/src/modules/bild/ton.ts';
    const gpu = (await import(
      /* @vite-ignore */ ladeGpu
    )) as typeof import('../src/modules/bild/tonGpu.js');
    const ton = (await import(
      /* @vite-ignore */ ladeTon
    )) as typeof import('../src/modules/bild/ton.js');

    const kante = 96;
    const quelle = document.createElement('canvas');
    quelle.width = kante;
    quelle.height = kante;
    const qctx = quelle.getContext('2d', { willReadFrequently: true });
    if (!qctx) return { fehler: 'keine Leinwand' };
    /*
     * Ein Motiv mit Kanten in beiden Richtungen und mit Flächen dazwischen –
     * sonst misst man nur eine Sorte Stelle.
     */
    const bild = qctx.createImageData(kante, kante);
    for (let y = 0; y < kante; y += 1) {
      for (let x = 0; x < kante; x += 1) {
        const streifen = x > 30 && x < 40 ? 200 : 60;
        const balken = y > 55 && y < 70 ? 220 : streifen;
        const at = (y * kante + x) * 4;
        bild.data[at] = balken;
        bild.data[at + 1] = Math.min(255, balken + 20);
        bild.data[at + 2] = Math.max(0, balken - 30);
        bild.data[at + 3] = 255;
      }
    }
    qctx.putImageData(bild, 0, 0);

    const lesen = (bild2: CanvasImageSource) => {
      const c = document.createElement('canvas');
      c.width = kante;
      c.height = kante;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(bild2, 0, 0);
      return ctx.getImageData(0, 0, kante, kante).data;
    };

    /*
     * Ein Hauch Belichtung, und zwar für jeden Weg ein anderer.
     *
     * `bildRechnen` hat einen Merkzettel: Gleiche Einstellung, gleiche
     * Grösse, gleiche Quelle – dann kommt das Ergebnis von vorhin zurück, und
     * der zweite Aufruf liefe gar nicht. Ein Zehntausendstel ändert den
     * Schlüssel und liegt im Ergebnis weit unter einer Stufe von 255.
     * Dasselbe Mittel benutzt `farbraum.spec.ts` aus demselben Grund.
     */
    const grund = { ...ton.NEUTRAL, schaerfe: 0.8, schaerfeRadius: 3, schaerfeSchwelle: 0.02 };

    const aufGpu = lesen(
      gpu.getoentesBild(quelle, kante, kante, {
        ...grund,
        belichtung: 0.0001,
      }) as CanvasImageSource,
    );
    const wegGpu = gpu.letzterWeg;
    gpu.gpuAbschalten(true);
    const aufCpu = lesen(
      gpu.getoentesBild(quelle, kante, kante, {
        ...grund,
        belichtung: 0.0002,
      }) as CanvasImageSource,
    );
    const wegCpu = gpu.letzterWeg;
    gpu.gpuAbschalten(false);
    if (!aufGpu || !aufCpu) return { fehler: 'kein Ergebnis' };

    // Und zum Vergleich: das UNGESCHÄRFTE Bild. Ohne diesen Bezug hiesse
    // „beide gleich" womöglich nur „beide haben nichts getan".
    const roh = lesen(quelle);
    let max = 0;
    let summe = 0;
    let wirkung = 0;
    let n = 0;
    for (let i = 0; i < aufGpu.length; i += 4) {
      for (let k = 0; k < 3; k += 1) {
        const fehler = Math.abs(aufGpu[i + k] - aufCpu[i + k]);
        max = Math.max(max, fehler);
        summe += fehler;
        wirkung = Math.max(wirkung, Math.abs(aufGpu[i + k] - (roh?.[i + k] ?? 0)));
        n += 1;
      }
    }
    /*
     * Und zusätzlich: Tut der Radius im SCHATTIERER überhaupt etwas?
     *
     * Der Vergleich der beiden Wege allein beantwortet das nicht. Läse der
     * Schattierer den Radius gar nicht, wäre er bei einem Motiv mit groben
     * Flächen von der richtigen Fassung kaum zu unterscheiden – der
     * Unterschied verschwände in derselben Grössenordnung, in der die
     * bilineare Abtastung ohnehin von der ganzzahligen abweicht. Zwei Läufe
     * mit weit auseinanderliegenden Radien sind eindeutig.
     */
    const eng = lesen(
      gpu.getoentesBild(quelle, kante, kante, {
        ...grund,
        schaerfeRadius: 1,
        belichtung: 0.0003,
      }) as CanvasImageSource,
    );
    const weit = lesen(
      gpu.getoentesBild(quelle, kante, kante, {
        ...grund,
        schaerfeRadius: 8,
        belichtung: 0.0004,
      }) as CanvasImageSource,
    );
    let radiusWirkung = 0;
    if (eng && weit) {
      for (let i = 0; i < eng.length; i += 4) {
        for (let k = 0; k < 3; k += 1) {
          radiusWirkung = Math.max(radiusWirkung, Math.abs(eng[i + k] - weit[i + k]));
        }
      }
    }

    return { max, mittel: summe / n, wirkung, radiusWirkung, wegGpu, wegCpu };
  });

  expect(ergebnis.fehler).toBeUndefined();
  expect(ergebnis.wegGpu, 'es hat nicht die Grafikeinheit gerechnet').toBe('gpu');
  expect(ergebnis.wegCpu, 'der Rückfallweg wurde nicht genommen').toBe('leinwand');

  /*
   * Erst der Beweis, dass überhaupt geschärft wurde: Ein Test, der zwei
   * unveränderte Bilder vergleicht, besteht immer.
   */
  expect(ergebnis.wirkung, 'die Schärfe hat gar nichts getan').toBeGreaterThan(8);

  /*
   * Und dann der Gleichstand. Ganz genau kann er nicht sein: Der Schattierer
   * tastet mit bilinearer Filterung zwischen den Punkten ab, der Prozessor
   * rundet auf den nächsten – das sind an einer harten Kante ein paar Stufen.
   */
  /*
   * Gemessen: im Gleichstand 18 Stufen im schlimmsten Punkt und 0,012 im
   * Mittel. Die achtzehn stehen an harten Kanten und sind nicht wegzubekommen
   * – dort tastet der Schattierer bilinear zwischen zwei Punkten ab, der
   * Prozessor auf den nächsten. Das MITTEL ist die Zahl, die etwas sagt.
   */
  expect(ergebnis.max, 'die beiden Wege schärfen verschieden').toBeLessThan(24);
  expect(ergebnis.mittel).toBeLessThan(0.02);

  /*
   * Und der Radius wirkt im Schattierer. Zwischen Weite 1 und Weite 8 liegen
   * gemessen über vierzig Stufen; wäre der Regler nicht angeschlossen, wären
   * es null.
   */
  expect(ergebnis.radiusWirkung, 'der Radius kommt im Schattierer nicht an').toBeGreaterThan(10);
});
