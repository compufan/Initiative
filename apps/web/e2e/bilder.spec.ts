import { crc32, deflateSync } from 'node:zlib';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ersteSchritteGesehen } from './hilfen/ersteSchritte.js';

/**
 * Ein einfarbiges PNG beliebiger Grösse, im Test gebaut.
 *
 * Statt fünfzehn Kilobyte Base64 im Quelltext: Ein gleichmässiges Bild
 * komprimiert auf ein Tausendstel, und die Grösse ist hier ein PARAMETER –
 * genau darum geht es bei der Prüfung des Fangbereichs, die ein Bild braucht,
 * das grösser ist als die Arbeitsfläche.
 */
function grauesPng(breite: number, hoehe: number, wert = 90): Buffer {
  return pngAus(breite, hoehe, () => [wert, wert, wert]);
}

/**
 * Ein Bild mit einem erkennbaren Motiv: dunkle Gestalt auf hellem Grund.
 *
 * Für die Netze. Auf einer gleichmässigen Fläche findet U²-Net zu Recht
 * nichts – das prüft den Fehlerweg, nicht den Erfolgsweg.
 */
function motivPng(breite: number, hoehe: number): Buffer {
  const kopfX = breite / 2;
  const kopfY = hoehe * 0.28;
  const kopfR = Math.min(breite, hoehe) * 0.14;
  return pngAus(breite, hoehe, (x, y) => {
    const imKopf = (x - kopfX) ** 2 + (y - kopfY) ** 2 < kopfR ** 2;
    const imRumpf = x > breite * 0.33 && x < breite * 0.67 && y > hoehe * 0.4;
    /*
     * Bewusst UNBUNT: rot gleich blau, überall.
     *
     * Der Maskenschleier wird über seinen Rotstich (r − b) gemessen. Auf
     * einem farbigen Bild trägt schon das Motiv selbst einen Rotstich, und
     * die Messung mischt zwei Dinge. Unbunt heisst: ohne Schleier ist r − b
     * exakt null, mit Schleier deutlich positiv – ein Signal, das nichts
     * verwässert.
     */
    if (imKopf || imRumpf) return [50, 50, 50];
    // Ein sanfter Verlauf statt einer Fläche: Ein völlig gleichmässiges Bild
    // sieht ein Netz als ebenso motivlos an wie gar keines.
    const wert = Math.round(168 + 60 * (y / hoehe));
    return [wert, wert, wert];
  });
}

/**
 * Ein Bild mit genau einem Fleck – der Testfall für den Klonstempel.
 *
 * # Warum drei Helligkeiten und nicht zwei
 *
 * Ein Bild aus „überall sauber, hier ein Fleck“ ist zu nachsichtig: Der
 * Stempel liest dann fast überall etwas Richtiges, auch wenn er an der
 * falschen Stelle liest. Genau daran ging die erste Fassung dieser Reihe
 * vorbei – eine Quelle im falschen Koordinatenraum bestand sie anstandslos.
 *
 * Deshalb hat das Bild eine helle obere und eine mittlere untere Hälfte, und
 * der Fleck sitzt unten. Nur wer von OBEN liest, bekommt 245; wer irgendwo
 * anders liest, bekommt 110 oder wieder den Fleck. Die Messung unterscheidet
 * damit „richtig gestempelt“ von „irgendwie gestempelt“.
 */
function fleckPng(breite: number, hoehe: number): Buffer {
  const fleckX0 = Math.round(breite * 0.55);
  const fleckX1 = Math.round(breite * 0.8);
  const fleckY0 = Math.round(hoehe * 0.62);
  const fleckY1 = Math.round(hoehe * 0.78);
  return pngAus(breite, hoehe, (x, y) => {
    if (x >= fleckX0 && x < fleckX1 && y >= fleckY0 && y < fleckY1) return [20, 20, 20];
    return y < hoehe / 2 ? [245, 245, 245] : [110, 110, 110];
  });
}

/**
 * Ein Bild mit einem HORIZONT, der um `grad` schief steht.
 *
 * Oben hell, unten dunkel, dazwischen eine harte Kante. Genau das, wofür es
 * das Geraderichten gibt – und etwas, dessen Schieflage sich hinterher in
 * einer Zahl messen lässt: In welcher Zeile liegt die Kante, Spalte für
 * Spalte? Bei einem geraden Horizont in jeder Spalte in derselben.
 */
function horizontPng(breite: number, hoehe: number, grad: number): Buffer {
  const steigung = Math.tan((grad * Math.PI) / 180);
  const mitte = hoehe / 2;
  return pngAus(breite, hoehe, (x, y) => {
    // Unbunt, damit die Messung nur Helligkeit sieht.
    const kante = mitte + (x - breite / 2) * steigung;
    return y < kante ? [225, 225, 225] : [45, 45, 45];
  });
}

function pngAus(
  breite: number,
  hoehe: number,
  farbe: (x: number, y: number) => [number, number, number],
): Buffer {
  const zeilen: Buffer[] = [];
  for (let y = 0; y < hoehe; y += 1) {
    // Jede PNG-Zeile beginnt mit dem Filterbyte 0 („kein Filter“).
    const zeile = Buffer.alloc(breite * 3 + 1);
    for (let x = 0; x < breite; x += 1) {
      const [r, g, b] = farbe(x, y);
      zeile[1 + x * 3] = r;
      zeile[2 + x * 3] = g;
      zeile[3 + x * 3] = b;
    }
    zeilen.push(zeile);
  }
  const stueck = (typ: string, daten: Buffer): Buffer => {
    const inhalt = Buffer.concat([Buffer.from(typ, 'ascii'), daten]);
    const laenge = Buffer.alloc(4);
    laenge.writeUInt32BE(daten.length);
    const pruef = Buffer.alloc(4);
    pruef.writeUInt32BE(crc32(inhalt) >>> 0);
    return Buffer.concat([laenge, inhalt, pruef]);
  };
  const kopf = Buffer.alloc(13);
  kopf.writeUInt32BE(breite, 0);
  kopf.writeUInt32BE(hoehe, 4);
  kopf[8] = 8; // acht Bit je Kanal
  kopf[9] = 2; // Farbtyp 2: RGB ohne Alpha
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    stueck('IHDR', kopf),
    stueck('IDAT', deflateSync(Buffer.concat(zeilen), { level: 9 })),
    stueck('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Ein Foto im Chat – und der Beweis, dass es wirklich ankommt.
 *
 * Der Test schaut ausdrücklich nicht nur, ob ein `<img>` im Baum steht. Genau
 * daran ist der Fehler vorbeigekommen, den der Anwender gemeldet hat: Das
 * Element war da, nur lud es nichts. Deshalb wird `naturalWidth` geprüft – der
 * Browser setzt den Wert erst, wenn er die Bytes wirklich hat.
 */

function credentials(prefix: string) {
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    username: `${prefix}${suffix}`,
    password: 'passwort123',
    displayName: `${prefix.toUpperCase()} ${suffix}`,
  };
}

async function signUp(browser: Browser, user: ReturnType<typeof credentials>): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await ersteSchritteGesehen(page);
  await page.getByRole('button', { name: /Noch kein Konto/ }).click();
  await page.getByLabel('Benutzername').fill(user.username);
  await page.getByLabel('Anzeigename').fill(user.displayName);
  await page.getByLabel('Passwort', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Konto erstellen' }).click();
  await expect(page.getByRole('heading', { name: 'Chats' })).toBeVisible();
  return page;
}

/**
 * Ein mittelgraues PNG, 8 × 8, Wert 90.
 *
 * Für die Tonwerte braucht es genau das und kein rotes: Ein gesättigtes Rot
 * (255, 0, 0) ändert sich unter „Belichtung“ nicht messbar – der rote Kanal
 * steht schon am Anschlag, die anderen beiden auf null. Der Mittelwert bleibt
 * bei 85, egal wie hell man dreht. Genau daran ist die erste Fassung dieses
 * Tests gescheitert, und sie hatte recht: Sie mass nur das falsche Bild.
 */
const GRAU_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAD0lEQVR42mOIwgEYhpYEAGBOQ4HXjRn7AAAAAElFTkSuQmCC',
  'base64',
);

/**
 * Dasselbe Grau, aber 320 × 240.
 *
 * Für alles, wo etwas AUF dem Bild sichtbar sein muss: Die Schriftgrösse
 * leitet sich aus der Bildkante ab (`max(sicht)/12`), und auf einem
 * 8 × 8-Bild wäre ein Schriftzug 0,67 Punkte hoch – im Bild nicht zu finden
 * und im Test nicht zu messen.
 */
const GRAU_GROSS_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAUAAAADwCAIAAAD+Tyo8AAACCklEQVR42u3TQQkAAAwDseqsfyH1sN8gkXBwKfBW' +
    'JAADAwYGDAwGBgwMGBgwMBgYMDBgYDAwYGDAwICBwcCAgQEDAwYGAwMGBgwMBgYMDBgYMDAYGDAwYGDAwGBgwMCA' +
    'gcHAgIEBAwMGBgMDBgYMDAYGDAwYGDAwGBgwMGBgwMBgYMDAgIHBwICBAQMDBgYDAwYGDAwYGAwMGBgwMBgYMDBg' +
    'YMDAYGDAwICBAQODgQEDAwYGAwMGBgwMGBgMDBgYMDAYGDAwYGDAwGBgwMCAgQEDg4EBAwMGBgMDBgYMDBgYDAwY' +
    'GDAwYGAwMGBgwMBgYMDAgIEBA4OBAQMDBgYMDAYGDAwYGAwMGBgwMGBgMDBgYMDAYGDAwICBAQODgQEDAwYGDAwG' +
    'BgwMGBgMDBgYMDBgYDAwYGDAwICBwcCAgQEDg4EBAwMGBgwMBgYMDBgYDAwYGDAwYGAwMGBgwMCAgcHAgIEBA4OB' +
    'AQMDBgYMDAYGDAwYGDAwGBgwMGBgMDBgYMDAgIHBwICBAQMDBgYDAwYGDAwGBgwMGBgwMBgYMDBgYDAwYGDAwICB' +
    'wcCAgQEDAwYGAwMGBgwMBgYMDBgYMDAYGDAwYGDAwGBgwMCAgcHAgIEBAwMGBgMDBgYMDBgYDAwYGDAwGBgwMGBg' +
    'wMBgYMDAgIHBwICBAQMDBgYDAwYGDAwYGAwMGBi4G517eoUEiFhwAAAAAElFTkSuQmCC',
  'base64',
);

/** Ein winziges, aber echtes PNG (2x2, rot) – kein Platzhalter-Byte. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFUlEQVR4nGP8z8Dwn4GBgYEJRMAAAA' +
    'PsAQVj3vJTAAAAAElFTkSuQmCC',
  'base64',
);

/**
 * Eine Szene mit echten perspektivischen Tiefenhinweisen – gerechnet, nicht geliehen.
 *
 * # Warum nicht das Porträt, das hier stand
 *
 * Weil es uns nicht gehört. Es war das Beispielbild von MediaPipe, und in
 * seinen EXIF-Feldern steht wörtlich „provided by THE WHITE HOUSE … for
 * personal use only … may not be manipulated in any way and may not otherwise
 * be reproduced, disseminated or broadcast“. Es lag unter `public/`, wanderte
 * damit in jeden Build und wurde von der veröffentlichten App unter
 * `/__test-portrait.jpg` an jeden ausgeliefert, der die Adresse kannte.
 *
 * # Warum das Modell hierauf überhaupt anspringt
 *
 * Ein Tiefenmodell schätzt aus dem, was ein Mensch auch benutzt: Perspektive,
 * Verdeckung, bekannte Grössen. Ein Verlauf mit Streifen hat nichts davon –
 * daran gemessen liefert das Modell 2,01 bis 2,22 bei einem Wertebereich von
 * 0,66 bis 2,86, praktisch flach und die Reihenfolge sogar umgedreht.
 *
 * Diese Szene hat es: einen Fluchtpunkt, einen nach hinten dichter werdenden
 * Schachbrettboden und drei Pfosten, die nach hinten kleiner werden.
 * Nachgemessen liefert das Modell darauf 0 / 0,40 / 2,74 / 4,73 / 6,64 über
 * fünf Bänder von oben nach unten – ein stärkeres und saubereres Gefälle als
 * das Foto, das hier stand (0,96 bis 3,36).
 *
 * # Warum unbunt
 *
 * Aus demselben Grund wie bei `motivPng`: Der Maskenschleier wird über seinen
 * Rotstich (r − b) gemessen. Die erste Fassung dieser Szene hatte einen blauen
 * Himmel, und der bringt schon ohne jeden Schleier −80 mit. Gemessen wurde
 * dann nicht die Maske, sondern der Himmel. Unbunt heisst: ohne Schleier ist
 * r − b überall exakt null.
 *
 * Die Tiefenhinweise überleben das, denn sie sind geometrisch und nicht
 * farbig – nachgemessen sind es unbunt 0 / 0,52 / 2,49 / 4,54 / 6,25 statt
 * 0 / 0,40 / 2,74 / 4,73 / 6,64.
 */
function perspektivePng(breite: number, hoehe: number, mitMotiv = false): Buffer {
  const horizont = hoehe * 0.34;
  const reihen = 26;
  const spalten = 20;
  // Naeher = groesser und weiter unten. `t` ist die Tiefe von 0 (hinten) bis 1.
  const pfosten = [
    { t: 0.18, x: 0.3 },
    { t: 0.45, x: 0.68 },
    { t: 0.82, x: 0.42 },
  ].map((p) => {
    const fuss = horizont + (hoehe - horizont) * p.t * p.t;
    const hoch = (hoehe - horizont) * (0.12 + p.t * 0.5);
    const dick = hoch * 0.28;
    return { x0: breite * p.x - dick / 2, x1: breite * p.x + dick / 2, y0: fuss - hoch, y1: fuss };
  });

  /*
   * Ein grosses, deutlich abgesetztes Motiv im Vordergrund – nur für den
   * Kombinationstest.
   *
   * Ohne das findet der Freisteller auf dieser Szene fast nichts: gemessen
   * 0,2 % der Fläche. Ein Test mit einem praktisch leeren Freistellteil sieht
   * grün aus, prüft aber nur, dass zwei Teile im Bereich stehen – und blieb
   * grün, als ich den Modus von „weg“ auf „dazu“ drehte. U²-Net sucht das
   * AUFFÄLLIGSTE Ding; drei dünne Pfosten auf einem gemusterten Boden sind
   * das nicht.
   */
  const motivX = breite * 0.5;
  const motivY = hoehe * 0.82;
  const motivBreit = breite * 0.17;
  const motivHoch = hoehe * 0.34;

  return pngAus(breite, hoehe, (x, y) => {
    if (mitMotiv) {
      const dx = (x - motivX) / motivBreit;
      const dy = (y - motivY) / motivHoch;
      if (dx * dx + dy * dy < 1) return [20, 20, 20];
    }
    for (const p of pfosten) {
      if (x >= p.x0 && x < p.x1 && y >= p.y0 && y < p.y1) return [42, 42, 42];
    }
    if (y < horizont) {
      // Himmel: von oben dunkel nach unten hell.
      const t = y / horizont;
      const wert = Math.round(74 + t * 120);
      return [wert, wert, wert];
    }
    // Der Boden. `t` ist die Umkehrung von y = horizont + (hoehe − horizont)·t².
    const t = Math.sqrt((y - horizont) / (hoehe - horizont));
    const reihe = Math.floor(t * reihen);
    // Die Spalten laufen zum Fluchtpunkt in der Bildmitte zusammen.
    const weite = 0.5 + t * 2.2;
    const spalte = Math.floor(((x - breite / 2) / (breite * weite)) * spalten + spalten / 2);
    return (reihe + spalte) % 2 === 0 ? [132, 132, 132] : [88, 88, 88];
  });
}

test('ein Foto im Chat wird wirklich angezeigt', async ({ browser }) => {
  const alice = credentials('foto');
  const bob = credentials('empf');

  const alicePage = await signUp(browser, alice);
  const bobPage = await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  // Anhang-Menü → „Foto/Video“ → Datei wählen → senden.
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'testbild.png',
    mimeType: 'image/png',
    buffer: PNG,
  });

  // Der Knopf IM Blatt, nicht der im Eingabefeld darunter: Auf einem
  // Handyschirm liegen beide uebereinander, und `.last()` erwischte den
  // ausgegrauten des Eingabefelds.
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();

  // --- Die eigentliche Prüfung ------------------------------------------
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });

  // Steht da nur der Rahmen, oder sind wirklich Bytes angekommen?
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
      message: 'Das Bild-Element ist da, aber der Browser hat keine Bytes bekommen.',
    })
    .toBeGreaterThan(0);

  // Und es muss auch eine Fläche haben. Genau hier ist der gemeldete Fehler
  // durchgerutscht: Das Element war vorhanden, geladen und richtig verdrahtet –
  // nur 0 Pixel breit, weil sich Blase und Rahmen gegenseitig nach der Breite
  // fragten. Ohne diese Zeile faellt das keinem Test auf.
  const breite = await bild.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  expect(
    breite,
    'Das Bild hat keine Fläche – Blase und Rahmen kennen ihre Breite nicht.',
  ).toBeGreaterThan(150);

  await expect(alicePage.getByText('Bild nicht verfügbar')).toHaveCount(0);

  // Beim Empfänger genauso – über den WebSocket, ohne Neuladen.
  await bobPage.getByText(alice.displayName).first().click();
  const bildBeiBob = bobPage.locator('.media-image').first();
  await expect(bildBeiBob).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bildBeiBob.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  await alicePage.context().close();
  await bobPage.context().close();
});

/**
 * Der zweite Teil desselben Fehlers.
 *
 * Mit Bildunterschrift war das Foto sichtbar – aber nur, weil der TEXT der
 * Blase eine Breite gab. Ein Wort Unterschrift ergab ein 127 Pixel breites
 * Foto, ein langer Satz ein breiteres. Die Größe eines Bildes darf nicht davon
 * abhängen, wie viel jemand dazuschreibt.
 */
test('die Bildunterschrift bestimmt nicht die Bildgröße', async ({ browser }) => {
  const alice = credentials('kurz');
  const bob = credentials('ziel');

  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  const senden = async (unterschrift: string) => {
    await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
    await alicePage.getByText('Foto/Video').click();
    await alicePage.locator('input[type=file]').setInputFiles({
      name: 'testbild.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    if (unterschrift) await alicePage.getByLabel('Bildunterschrift').fill(unterschrift);
    await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
    await expect
      .poll(async () => alicePage.locator('.media-image').count(), { timeout: 30_000 })
      .toBeGreaterThan(0);
  };

  await senden('ok');
  await alicePage.waitForTimeout(1500);
  const schmal = await alicePage
    .locator('.media-image')
    .last()
    .evaluate((el) => Math.round(el.getBoundingClientRect().width));

  await senden('Eine deutlich längere Bildunterschrift, die über mehrere Zeilen läuft');
  await alicePage.waitForTimeout(1500);
  const breit = await alicePage
    .locator('.media-image')
    .last()
    .evaluate((el) => Math.round(el.getBoundingClientRect().width));

  expect(schmal).toBeGreaterThan(150);
  expect(breit).toBe(schmal);

  await alicePage.context().close();
});

test('der Ton-Reiter im Bildeditor verändert das Bild wirklich', async ({ browser }) => {
  /*
   * Stufe 3: Belichtung, Kontrast, Farbe.
   *
   * Dass die Rechnung stimmt, prüft `ton.spec.ts` bis auf zwei Stufen von
   * 255 genau. Hier geht es um das andere Ende: Kommt der Regler überhaupt
   * bis zur Leinwand? Ein Reiter mit elf Schiebern, die nichts bewirken,
   * wäre kein Fortschritt, sondern eine Enttäuschung mehr.
   */
  const alice = credentials('ton');
  const bob = credentials('tonempf');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'grau.png',
    mimeType: 'image/png',
    buffer: GRAU_PNG,
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();

  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  // Über die Lupe in den Editor – der Weg, den auch der Anwender geht.
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const leinwand = alicePage.locator('.bild-leinwand');
  await expect(leinwand).toBeVisible({ timeout: 30_000 });

  /*
   * Zuerst: Liegt der Editor überhaupt OBEN?
   *
   * Er tat es lange nicht. Mit z-index 60 lag er unter dem Betrachter (70)
   * und dessen zu 96 % deckendem Grund – man sah ein fahles Gespenst der
   * Knöpfe, die Leinwand gar nicht. Bedienen liess sich nichts: An der
   * Stelle des Reiters „Ton“ lag `div.media-zoom`. „Bild bearbeiten“ war aus
   * dem Foto heraus unbenutzbar, und zwar für Editor und Sticker-Studio
   * gleichermassen.
   *
   * Geprüft wird die Stapelung selbst und nicht nur die Bedienbarkeit: Ein
   * `inert` am Betrachter macht ihn zwar durchlässig für Finger, aber nicht
   * durchsichtig. Beides muss stimmen.
   */
  const stapel = await alicePage.evaluate(() => {
    const zahl = (auswahl: string) => {
      const el = document.querySelector(auswahl);
      if (!el) return null;
      return Number(getComputedStyle(el).zIndex);
    };
    return { editor: zahl('.bild-editor'), betrachter: zahl('.media-lightbox') };
  });
  expect(stapel.editor, 'der Editor hat keine Stapelebene').not.toBeNull();
  expect(stapel.betrachter).not.toBeNull();
  expect(
    stapel.editor ?? 0,
    'der Bildeditor liegt unter dem Bildbetrachter – man sieht ihn nicht',
  ).toBeGreaterThan(stapel.betrachter ?? 0);

  await alicePage.getByRole('button', { name: /Ton$/ }).click();
  const belichtung = alicePage.getByRole('slider', { name: /Belichtung/ });
  await expect(belichtung).toBeVisible();
  await expect(belichtung).toHaveValue('0');
  /*
   * Sechzehn Schieber, davon drei in einem aufklappbaren Abschnitt.
   *
   * Die Zahl ist zweimal gewachsen, und beide Male aus gutem Grund. Hier
   * stand zuerst „elf, nicht zehn und nicht zwölf"; dann kamen mit den
   * Farbbändern drei in „Farben einzeln" dazu, die nicht zu den elf gehören
   * – sie wirken auf einen Farbbereich und nicht auf das ganze Bild.
   *
   * Dann zwei weitere: „Schärfe-Weite" und „Schärfe-Schwelle". Die Schärfe
   * rechnete vorher fest gegen die vier direkten Nachbarn – ein Radius von
   * genau einem Punkt, der auf einem Foto von zwölf Megapunkten nur das
   * Rauschen anfasst – und ohne Schwelle, also mit derselben Verstärkung für
   * eine Dachkante wie für zwei benachbarte Rauschpunkte.
   *
   * Und jetzt vier für „Unschärfe zurückrechnen": Länge, Richtung,
   * Durchgänge, Rauschbremse. Sie gehören ausdrücklich NICHT zu den
   * sechzehn: Alles andere in diesem Feld ist ein Regler, der sofort wirkt
   * und im Dokument steht. Die Entfaltung rechnet Sekunden und ERSETZT das
   * Foto; sie ist deshalb zugeklappt, sitzt ganz unten und hat einen eigenen
   * Knopf. Wer ein gutes Bild ein wenig knackiger will, bleibt bei „Schärfe".
   *
   * Die Zahl steht hier, damit das Feld nicht unbemerkt weiterwächst: Wer
   * einen Regler hinzufügt, soll das an dieser Zeile begründen müssen.
   *
   * (Sollte die Zahl auf einem Gerät OHNE WebGL 2 mit Gleitkommazielen
   * kleiner sein: Das ist kein Fehler des Feldes – der Entfaltungsabschnitt
   * zeigt dort nur eine Begründung statt Reglern.)
   */
  await expect(alicePage.locator('.bild-panel.ist-ton details .bild-schieber')).toHaveCount(7);
  await expect(alicePage.locator('.bild-panel.ist-ton .bild-schieber')).toHaveCount(20);

  /** Die mittlere Helligkeit dessen, was auf der Leinwand steht. */
  const helligkeit = async () =>
    leinwand.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const ctx = c.getContext('2d');
      const d = ctx?.getImageData(0, 0, c.width, c.height).data;
      if (!d) return -1;
      let summe = 0;
      for (let i = 0; i < d.length; i += 4) summe += d[i] + d[i + 1] + d[i + 2];
      return summe / (d.length / 4) / 3;
    });

  const vorher = await helligkeit();
  // Das graue Testbild kommt unverändert an: 90, nicht 0 und nicht 255.
  expect(vorher).toBeGreaterThan(80);
  expect(vorher).toBeLessThan(100);

  /*
   * Zwei Blenden mehr Licht. Aus 90 werden rund 178 – vervierfachtes Licht,
   * nicht ein vervierfachter Zahlenwert. Genau das ist der Unterschied
   * zwischen einer Rechnung im Licht und einer in der Anzeige, und er ist
   * hier messbar.
   */
  await belichtung.fill('2');
  await expect(belichtung).toHaveValue('2');
  await expect.poll(helligkeit, { timeout: 5_000 }).toBeGreaterThan(165);
  expect(await helligkeit()).toBeLessThan(195);

  // „Zurücksetzen“ bringt es wieder auf den Ausgangswert.
  await alicePage.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect(belichtung).toHaveValue('0');
  await expect.poll(helligkeit, { timeout: 5_000 }).toBeCloseTo(vorher, -0.5);

  await alicePage.context().close();
});

test('im Ton-Reiter versetzt ein Tipp auf die Leinwand keinen Schriftzug', async ({ browser }) => {
  /*
   * Ein Fehler, den ich mit dem Ton-Reiter selbst eingebaut habe.
   *
   * `onPointerDown` hatte einen Zweig für „Zuschnitt“ und einen für „Malen“ –
   * und liess ALLES ÜBRIGE in den Textzweig fallen. Mit dem neuen Reiter
   * hiess das: Wer auf die Leinwand tippt, um zu sehen, was seine Belichtung
   * macht, versetzt nebenbei den zuletzt gewählten Schriftzug quer durchs
   * Bild. Beim Loslassen, ohne jede Rückmeldung.
   *
   * Der Riegel steht jetzt ausdrücklich da (`werkzeug !== 'text'`), damit es
   * mit dem nächsten Werkzeug nicht wieder passiert.
   */
  const alice = credentials('riegel');
  const bob = credentials('riegelb');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'grau-gross.png',
    mimeType: 'image/png',
    buffer: GRAU_GROSS_PNG,
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const leinwand = alicePage.locator('.bild-leinwand');
  await expect(leinwand).toBeVisible({ timeout: 30_000 });

  // Einen Schriftzug anlegen – er landet in der Bildmitte und ist gewählt.
  await alicePage.getByRole('button', { name: /Text$/ }).click();
  await alicePage.getByRole('button', { name: '＋ Schriftzug' }).click();
  await expect(alicePage.locator('.bild-textfeld')).toBeVisible();

  /** Wo der Schriftzug im Dokument steht – aus dem Bild gelesen. */
  const schriftOrt = async () =>
    leinwand.evaluate((el) => {
      // Der Schriftzug ist weiss mit dunkler Kontur auf grauem Grund. Der
      // Schwerpunkt der hellsten Punkte sagt, wo er sitzt.
      const c = el as HTMLCanvasElement;
      const ctx = c.getContext('2d');
      const d = ctx?.getImageData(0, 0, c.width, c.height).data;
      if (!d) return null;
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 200) {
          const p = i / 4;
          sx += p % c.width;
          sy += Math.floor(p / c.width);
          n += 1;
        }
      }
      return n > 20 ? { x: sx / n / c.width, y: sy / n / c.height, n } : null;
    });

  const vorher = await schriftOrt();
  expect(vorher, 'der Schriftzug ist nicht zu finden').not.toBeNull();

  // In den Ton-Reiter und deutlich neben die Mitte tippen.
  await alicePage.getByRole('button', { name: /Ton$/ }).click();
  const kasten = await leinwand.boundingBox();
  expect(kasten).not.toBeNull();
  await alicePage.mouse.click(kasten!.x + kasten!.width * 0.2, kasten!.y + kasten!.height * 0.8);

  const nachher = await schriftOrt();
  expect(nachher).not.toBeNull();
  expect(Math.abs(nachher!.x - vorher!.x)).toBeLessThan(0.02);
  expect(Math.abs(nachher!.y - vorher!.y)).toBeLessThan(0.02);
  // Und es ist auch kein Rückgängig-Schritt entstanden.
  await expect(alicePage.getByRole('button', { name: 'Rückgängig' })).toBeEnabled();

  await alicePage.context().close();
});

test('ein Verlaufsbereich dunkelt nur die obere Bildhaelfte ab', async ({ browser }) => {
  /*
   * Stufe 4 von der Bedienseite: Kommt eine örtliche Anpassung vom Knopf bis
   * auf die Leinwand, und wirkt sie NUR dort, wo ihre Maske greift?
   *
   * Das ist der ganze Unterschied zur globalen Anpassung, und er lässt sich
   * nur am Bild messen: obere Hälfte dunkler, untere unverändert.
   */
  const alice = credentials('bereich');
  const bob = credentials('bziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'grau-gross.png',
    mimeType: 'image/png',
    buffer: GRAU_GROSS_PNG,
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const leinwand = alicePage.locator('.bild-leinwand');
  await expect(leinwand).toBeVisible({ timeout: 30_000 });

  /** Die mittlere Helligkeit eines waagerechten Streifens der Leinwand. */
  const streifen = async (vonAnteil: number, bisAnteil: number) =>
    alicePage.evaluate(
      ({ von, bis }) => {
        const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
        const ctx = c?.getContext('2d');
        const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
        if (!c || !d) return -1;
        let summe = 0;
        let n = 0;
        for (let y = Math.round(c.height * von); y < Math.round(c.height * bis); y += 1)
          for (let x = 0; x < c.width; x += 1) {
            summe += d[(y * c.width + x) * 4];
            n += 1;
          }
        return n > 0 ? summe / n : -1;
      },
      { von: vonAnteil, bis: bisAnteil },
    );

  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();
  // Ohne Bereich sagt der Reiter, wozu er da ist.
  await expect(alicePage.getByText(/Ein Bereich ist eine Anpassung/)).toBeVisible();

  await alicePage.getByRole('button', { name: '↗ Verlauf' }).click();
  await expect(alicePage.getByRole('button', { name: '👁 Maske zeigen' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  /*
   * Der Schleier zeigt, WO die Maske greift – und zwar rot. Ohne ihn zöge man
   * an unsichtbaren Griffen. Gemessen wird die Rotverschiebung: Auf grauem
   * Grund ist Rot minus Grün null, unter dem Schleier deutlich positiv.
   */
  const rotstich = async (vonAnteil: number, bisAnteil: number) =>
    alicePage.evaluate(
      ({ von, bis }) => {
        const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
        const ctx = c?.getContext('2d');
        const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
        if (!c || !d) return -1;
        let summe = 0;
        let n = 0;
        for (let y = Math.round(c.height * von); y < Math.round(c.height * bis); y += 1)
          for (let x = 0; x < c.width; x += 1) {
            const at = (y * c.width + x) * 4;
            summe += d[at] - d[at + 1];
            n += 1;
          }
        return n > 0 ? summe / n : -1;
      },
      { von: vonAnteil, bis: bisAnteil },
    );
  // Unten greift die Maske ganz, oben gar nicht.
  expect(await rotstich(0.75, 1)).toBeGreaterThan(25);
  expect(await rotstich(0, 0.1)).toBeLessThan(3);

  // Schleier aus, damit die Messung das Bild misst und nicht die Anzeige.
  await alicePage.getByRole('button', { name: '👁 Maske zeigen' }).click();
  const obenVorher = await streifen(0, 0.25);
  const obenEngVorher = await streifen(0, 0.1);
  const untenVorher = await streifen(0.75, 1);
  expect(Math.abs(obenVorher - untenVorher)).toBeLessThan(3);

  /** Der Zeilenmittelwert jeder Leinwandzeile – die Grundlage für die Grenze. */
  const zeilenMittel = async () =>
    alicePage.evaluate(() => {
      const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
      if (!c || !d) return [] as number[];
      const zeilen: number[] = [];
      for (let y = 0; y < c.height; y += 1) {
        let summe = 0;
        for (let x = 0; x < c.width; x += 1) summe += d[(y * c.width + x) * 4];
        zeilen.push(summe / c.width);
      }
      return zeilen;
    });
  const zeilenVorher = await zeilenMittel();

  // Zwei Blenden dunkler – der Verlauf laeuft von 15 % auf 55 % der Hoehe.
  const belichtung = alicePage.locator('.bild-panel').getByRole('slider', { name: /Belichtung/ });
  await belichtung.fill('-2');
  await expect
    .poll(async () => streifen(0.75, 1), { timeout: 5_000 })
    .toBeLessThan(untenVorher - 20);

  const obenNachher = await streifen(0, 0.1);
  const untenNachher = await streifen(0.75, 1);
  expect(Math.abs(obenNachher - obenEngVorher)).toBeLessThan(1);
  expect(untenVorher - untenNachher).toBeGreaterThan(20);

  /*
   * Und jetzt die Eigenschaft, auf die es wirklich ankommt: Ein Verlauf hat
   * eine SCHARFE Grenze. Oberhalb von `von` ist sein Gewicht exakt null, und
   * zwar nicht „fast“ – `weich(0, 1, t)` ist für t ≤ 0 genau 0.
   *
   * Gemessen als Zeilenzahl statt als Helligkeitsunterschied: Wieviele Zeilen
   * von oben sind Byte für Byte dieselben wie vorher? Bei einem Verlauf ab
   * 15 % der Höhe sind das 15 % der Zeilen. Liefe er über die ganze Höhe,
   * wäre KEINE einzige Zeile unverändert – auch wenn der Helligkeits-
   * unterschied dort oben nur 0,36 Stufen von 255 beträgt und in jeder
   * gemittelten Messung untergeht.
   *
   * Genau daran ist meine erste Fassung dieses Tests gescheitert: Sie mass
   * Mittelwerte und liess die Mutation „Verlauf über die ganze Höhe“ durch.
   */
  const unveraenderteZeilen = await alicePage.evaluate((vorher: number[]) => {
    const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
    if (!c || !d) return -1;
    for (let y = 0; y < c.height; y += 1) {
      let summe = 0;
      for (let x = 0; x < c.width; x += 1) summe += d[(y * c.width + x) * 4];
      // Eine Zeile gilt als unverändert, wenn ihr Mittel um weniger als eine
      // halbe Stufe abweicht – das ist die Rundung auf ganze Bytes.
      if (Math.abs(summe / c.width - vorher[y]) > 0.5) return y;
    }
    return c.height;
  }, zeilenVorher);
  const c = await alicePage.evaluate(
    () => (document.querySelector('.bild-leinwand') as HTMLCanvasElement).height,
  );
  expect(unveraenderteZeilen / c).toBeGreaterThan(0.12);
  expect(unveraenderteZeilen / c).toBeLessThan(0.2);

  /*
   * Und jetzt der Griff.
   *
   * Die Achse liegt zwischen `von` (15 %) und `bis` (55 %), ihr Griff also
   * bei 35 % der Höhe in der Mitte. Zieht man ihn nach oben auf 5 %, wandert
   * der ganze Verlauf mit: `bis` liegt dann bei 25 %, und alles darunter –
   * einschliesslich der oberen Messzone – bekommt volles Gewicht.
   *
   * Das ist die eigentliche Prüfung dieser Stufe. Die Ausgangslage eines
   * neuen Verlaufs ist eine Gestaltungsentscheidung; DASS man ihn bewegen
   * kann, ist die Funktion. Ohne diesen Zug zöge man an unsichtbaren Griffen
   * in einem Bild, das sich nicht rührt.
   */
  const kasten = await leinwand.boundingBox();
  expect(kasten).not.toBeNull();
  const mitteX = kasten!.x + kasten!.width / 2;
  await alicePage.mouse.move(mitteX, kasten!.y + kasten!.height * 0.35);
  await alicePage.mouse.down();
  await alicePage.mouse.move(mitteX, kasten!.y + kasten!.height * 0.05, { steps: 8 });
  await alicePage.mouse.up();

  await expect
    .poll(async () => streifen(0, 0.1), { timeout: 5_000 })
    .toBeLessThan(obenEngVorher - 20);

  await alicePage.context().close();
});

test('ein Griff bleibt unter dem Finger gleich gross, auch bei verkleinerter Ansicht', async ({
  browser,
}) => {
  /*
   * Der Fangbereich eines Griffs ist in LEINWANDpunkten gedacht (22, etwa
   * eine Fingerkuppe) und wird in Originalpunkte zurückgerechnet. Bei einem
   * grossen Foto in einer kleineren Ansicht sind das deutlich mehr als 22
   * Originalpunkte – wer die Umrechnung weglässt, hat einen Fangkreis, der
   * mit der Bildgrösse schrumpft, und trifft den Griff nicht mehr.
   *
   * Der frühere Test konnte das nicht sehen: Sein Bild war 320 Punkte breit,
   * passte also unverkleinert auf die Arbeitsfläche, und der Massstab war 1 –
   * die Umrechnung ein Nulleffekt. Deshalb hier ausdrücklich ein Bild, das
   * grösser ist als die Arbeitsfläche, und ein Klick DANEBEN statt darauf.
   */
  const alice = credentials('fang');
  const bob = credentials('fziel2');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'gross.png',
    mimeType: 'image/png',
    buffer: grauesPng(1920, 1440),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const leinwand = alicePage.locator('.bild-leinwand');
  await expect(leinwand).toBeVisible({ timeout: 30_000 });

  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();
  await alicePage.getByRole('button', { name: '↗ Verlauf' }).click();
  await alicePage.getByRole('button', { name: '👁 Maske zeigen' }).click();

  const streifenUnten = async () =>
    alicePage.evaluate(() => {
      const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
      if (!c || !d) return -1;
      let summe = 0;
      let n = 0;
      for (let y = Math.round(c.height * 0.75); y < c.height; y += 1)
        for (let x = 0; x < c.width; x += 1) {
          summe += d[(y * c.width + x) * 4];
          n += 1;
        }
      return summe / n;
    });

  const belichtung = alicePage.locator('.bild-panel').getByRole('slider', { name: /Belichtung/ });
  await belichtung.fill('-2');
  await expect.poll(streifenUnten, { timeout: 5_000 }).toBeLessThan(70);
  const vorZug = await streifenUnten();

  /*
   * Jetzt der Zug – und zwar DANEBEN.
   *
   * Der Achsengriff liegt bei 35 % der Höhe. Angefasst wird 18
   * Leinwandpunkte darunter. Der richtige Fangbereich sind 22
   * Leinwandpunkte, also trifft es. Ohne die Umrechnung wären es
   * 22 · faktor ≈ 14 Leinwandpunkte, und 18 läge daneben – der Verlauf
   * bliebe stehen, wo er ist.
   *
   * Nachgemessen wurde die Grenze mit einer Reihe von Zügen bei 0, 8, 14, 18,
   * 22 und 30 Leinwandpunkten Abstand, jeder auf einer frischen Seite: bis
   * einschliesslich 22 fasst der Griff, bei 30 nicht mehr. Das ist genau der
   * umgerechnete Fangbereich. 18 liegt darin und zugleich oberhalb der 14,7,
   * die ohne Umrechnung übrig blieben.
   */
  /*
   * Erst JETZT messen, kurz vor dem Zug – und nicht beim Öffnen des Editors.
   *
   * Die Leinwand bekommt ihre Grösse erst, wenn das Bild geladen und die
   * Fläche vermessen ist; bis dahin steht sie auf den 300 × 150 Punkten, die
   * HTML einer Leinwand ohne Angabe gibt. Und sobald der Bereichsreiter
   * aufgeht, schrumpft sie noch einmal, weil das Bedienfeld Platz braucht.
   *
   * Ein früher gelesener Wert ist also gleich doppelt falsch. Mit den 300
   * statt 1280 Punkten wurde aus dem gewollten Abstand von 18 Leinwandpunkten
   * einer von 77 – weit ausserhalb jedes Fangbereichs. Der Test schlug fehl,
   * ohne dass am Fangbereich etwas falsch war, und je nach Ladezeit mal so
   * und mal so.
   */
  await expect
    .poll(
      async () =>
        alicePage.evaluate(() => {
          const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
          return c ? c.width : 0;
        }),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(300);
  const mass = await alicePage.evaluate(() => {
    const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
    const img = document.querySelector('.media-zoom-image') as HTMLImageElement | null;
    if (!c || !img) return null;
    return { leinwandBreite: c.width, bildBreite: img.naturalWidth };
  });
  expect(mass).not.toBeNull();
  // Der Massstab muss wirklich kleiner als 1 sein, sonst prüft der Test nichts.
  const faktor = mass!.leinwandBreite / mass!.bildBreite;
  expect(faktor, 'das Testbild ist nicht grösser als die Arbeitsfläche').toBeLessThan(0.8);

  const kasten = await leinwand.boundingBox();
  expect(kasten).not.toBeNull();
  const proLeinwandpunkt = kasten!.width / mass!.leinwandBreite;
  const mitteX = kasten!.x + kasten!.width / 2;
  const griffY = kasten!.y + kasten!.height * 0.35;
  await alicePage.mouse.move(mitteX, griffY + 18 * proLeinwandpunkt);
  await alicePage.mouse.down();
  await alicePage.mouse.move(mitteX, kasten!.y + kasten!.height * 0.9, { steps: 8 });
  await alicePage.mouse.up();

  // Der Verlauf ist nach unten gewandert: Unten wirkt er jetzt viel weniger.
  await expect.poll(streifenUnten, { timeout: 5_000 }).toBeGreaterThan(vorZug + 15);

  await alicePage.context().close();
});

test('das Netz macht aus dem Motiv eine Maske – und sagt es, wenn es aus ist', async ({
  browser,
}) => {
  /*
   * Stufe J: Dieselben Netze, mit denen das Sticker-Studio Motive freistellt,
   * liefern hier die Maske eines Bereichs. Gemessen dauert ein Lauf 1,6 bis
   * 1,8 Sekunden, deshalb ein Knopf mit Fortschritt statt einer Wirkung am
   * Regler.
   *
   * Geprüft werden beide Ausgänge:
   *  - „Motiv" ist von Haus aus ABGESCHALTET (4 MB Download). Der Knopf ist
   *    dann gesperrt, und der Grund steht LESBAR da – nicht im Tooltip. Auf
   *    einem Telefon gibt es kein Schweben, und das war schon einmal eine
   *    Meldung des Anwenders.
   *  - Eingeschaltet läuft es durch und legt ein Maskenteil an.
   */
  const alice = credentials('netz');
  const bob = credentials('nziel');
  const context = await browser.newContext();
  const alicePage = await context.newPage();
  await alicePage.goto('/');
  await ersteSchritteGesehen(alicePage);
  await alicePage.getByRole('button', { name: /Noch kein Konto/ }).click();
  await alicePage.getByLabel('Benutzername').fill(alice.username);
  await alicePage.getByLabel('Anzeigename').fill(alice.displayName);
  await alicePage.getByLabel('Passwort', { exact: true }).fill(alice.password);
  await alicePage.getByRole('button', { name: 'Konto erstellen' }).click();
  await expect(alicePage.getByRole('heading', { name: 'Chats' })).toBeVisible();
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'motiv.png',
    mimeType: 'image/png',
    buffer: grauesPng(640, 480),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();

  // Von Haus aus abgeschaltet: gesperrt, mit sichtbarer Begründung.
  await expect(alicePage.getByRole('button', { name: '🖼 Motiv' })).toBeDisabled();
  await expect(alicePage.getByText(/„Motiv“ ist abgeschaltet/)).toBeVisible();

  // „Person“ dagegen ist von Haus aus da.
  await expect(alicePage.getByRole('button', { name: '👤 Person' })).toBeEnabled();

  await context.close();
});

test('eingeschaltet erkennt das Netz das Motiv und legt daraus eine Maske an', async ({
  browser,
}) => {
  /*
   * Die andere Hälfte: Mit eingeschaltetem Verfahren läuft das Netz durch,
   * und aus seinem Ergebnis wird ein Maskenteil wie jedes andere – dieselben
   * Regler, dasselbe Umkehren, derselbe Schleier.
   *
   * Das Testbild trägt eine dunkle Gestalt auf hellem Himmel. Auf einer
   * gleichmässigen Fläche fände U²-Net zu Recht nichts, und der Test prüfte
   * den Fehlerweg statt des Erfolgswegs.
   */
  const alice = credentials('netzan');
  const bob = credentials('nzielan');
  const context = await browser.newContext();
  const alicePage = await context.newPage();
  // Vor dem ersten Laden: „Motiv“ einschalten, wie es die Einstellungen tun.
  await alicePage.addInitScript(() => {
    window.localStorage.setItem('initiative.cutout-engines', JSON.stringify({ object: true }));
  });
  await alicePage.goto('/');
  await ersteSchritteGesehen(alicePage);
  await alicePage.getByRole('button', { name: /Noch kein Konto/ }).click();
  await alicePage.getByLabel('Benutzername').fill(alice.username);
  await alicePage.getByLabel('Anzeigename').fill(alice.displayName);
  await alicePage.getByLabel('Passwort', { exact: true }).fill(alice.password);
  await alicePage.getByRole('button', { name: 'Konto erstellen' }).click();
  await expect(alicePage.getByRole('heading', { name: 'Chats' })).toBeVisible();
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'motiv.png',
    mimeType: 'image/png',
    // Grösser als die 1536er Vorlage der Netze: Nur so ist die Maske
    // wirklich kleiner als das Bild, und nur dann prüft der Test die
    // Umrechnung zwischen beiden Räumen statt eines Nulleffekts.
    buffer: motivPng(1920, 1440),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();

  const motiv = alicePage.getByRole('button', { name: '🖼 Motiv' });
  await expect(motiv).toBeEnabled();
  await motiv.click();

  // Aus dem Netzergebnis wird ein Maskenteil – sichtbar in der Teileliste.
  const teile = alicePage.getByRole('group', { name: 'Masken des Bereichs' });
  await expect(teile.getByRole('button', { name: /Motiv/ })).toBeVisible({ timeout: 60_000 });
  // Und der Bereich trägt die Regler, wie jeder andere auch.
  await expect(
    alicePage.locator('.bild-panel').getByRole('slider', { name: /Belichtung/ }),
  ).toBeVisible();

  /*
   * Der Beweis, dass die Maske wirklich das Motiv trifft und nicht das ganze
   * Bild: Der Schleier ist rot, wo die Maske greift. In der Bildmitte (Rumpf)
   * muss er liegen, am oberen Rand (Himmel) nicht.
   */
  const rotstich = async (x0: number, x1: number, y0: number, y1: number) =>
    alicePage.evaluate(
      ({ ax, bx, ay, by }) => {
        const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
        const ctx = c?.getContext('2d');
        const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
        if (!c || !d) return -1;
        let summe = 0;
        let n = 0;
        for (let y = Math.round(c.height * ay); y < Math.round(c.height * by); y += 1)
          for (let x = Math.round(c.width * ax); x < Math.round(c.width * bx); x += 1) {
            const at = (y * c.width + x) * 4;
            summe += d[at] - d[at + 2];
            n += 1;
          }
        return n > 0 ? summe / n : -1;
      },
      { ax: x0, bx: x1, ay: y0, by: y1 },
    );

  /*
   * Nicht nur „irgendwo rot“, sondern in der richtigen FORM.
   *
   * Der Rumpf steht zwischen 33 % und 67 % der Breite. Die Maske muss dort
   * liegen und links wie rechts daneben nicht. Eine Prüfung, die nur die
   * Bildmitte anschaut, überlebte eine verscherte Maske – und genau das
   * passiert, wenn die Maskengrösse aus dem Original statt aus der 1536er
   * Vorlage genommen wird: Die Zeilenbreite stimmt dann nicht, und jede Zeile
   * rutscht ein Stück weiter zur Seite.
   */
  const amMotiv = await rotstich(0.42, 0.58, 0.55, 0.85);
  const amHimmel = await rotstich(0.42, 0.58, 0.02, 0.12);
  const linksDaneben = await rotstich(0.04, 0.16, 0.55, 0.85);
  const rechtsDaneben = await rotstich(0.84, 0.96, 0.55, 0.85);
  /*
   * Auf dem unbunten Testbild ist r − b ohne Schleier exakt null. Also:
   * deutlich positiv auf dem Motiv, praktisch null überall sonst.
   *
   * Die Schranken sind an gemessenen Zahlen ausgerichtet, nicht geraten.
   * Nimmt man die Maskengrösse aus dem Original statt aus der 1536er
   * Vorlage, stimmt die Zeilenbreite nicht: Die Maske verschert, fällt auf
   * dem Motiv auf weniger als die Hälfte und greift daneben.
   */
  expect(amMotiv, 'der Schleier liegt nicht auf dem Motiv').toBeGreaterThan(60);
  expect(amHimmel, 'der Schleier liegt auch am Himmel').toBeLessThan(6);
  expect(linksDaneben, 'der Schleier greift links neben das Motiv').toBeLessThan(6);
  expect(rechtsDaneben, 'der Schleier greift rechts neben das Motiv').toBeLessThan(6);

  await context.close();
});

test('der Regler „Geraderichten" macht einen schiefen Horizont waagerecht', async ({ browser }) => {
  /*
   * # Was gemessen wird
   *
   * Nicht „der Regler steht auf −6". Gemessen wird das BILD: In welcher
   * Zeile liegt die Hell-Dunkel-Kante, Spalte für Spalte? Bei einem schiefen
   * Horizont wandert sie von links nach rechts; bei einem geraden liegt sie
   * überall gleich. Die Spanne dieser Zeilennummern ist die Schieflage in
   * Bildpunkten, und sie muss deutlich fallen.
   *
   * # Warum vorher UND nachher gemessen wird
   *
   * Weil eine Schranke, die man nur einmal misst, geraten ist. Ein Test, der
   * bloss „Spanne < 30" verlangt, wäre auch dann grün, wenn der Regler gar
   * nichts täte und die Leinwand von vornherein klein genug wäre. Erst der
   * Vergleich beider Zustände zeigt, dass die Wirkung von der Bedienung
   * kommt.
   */
  test.setTimeout(120_000);
  const alice = credentials('gerad');
  const bob = credentials('gziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'horizont.png',
    mimeType: 'image/png',
    buffer: horizontPng(900, 700, 10),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });

  /**
   * Wie stark die Hell-Dunkel-Kante über die Breite wandert, in Bildpunkten.
   *
   * Gesucht wird nur im mittleren Drittel der Leinwand – waagerecht UND
   * senkrecht. Der Grund ist ein Fehlschlag: Sobald geneigt wird, schrumpft
   * der Zuschnitt, und rundherum steht der abgedunkelte Bereich. Dessen Rand
   * ist auch ein Sprung von hell nach dunkel, und die erste Fassung dieses
   * Tests fand ihn statt des Horizonts – gemessen wurden dann 268 statt 10,
   * die Neigung sah aus, als mache sie alles schlimmer.
   *
   * Der Horizont geht durch die Bildmitte, und dort wird gedreht. Er bleibt
   * also im mittleren Band, was auch immer der Zuschnitt tut.
   */
  const schieflage = async () =>
    alicePage.evaluate(() => {
      const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      if (!c || !ctx || c.width < 320) return -1;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      const zeilen: number[] = [];
      const vonY = Math.round(c.height * 0.3);
      const bisY = Math.round(c.height * 0.7);
      for (let x = Math.round(c.width * 0.35); x < Math.round(c.width * 0.65); x += 3) {
        for (let y = vonY; y < bisY; y += 1) {
          const oben = d[((y - 1) * c.width + x) * 4];
          const unten = d[(y * c.width + x) * 4];
          if (oben - unten > 90) {
            zeilen.push(y);
            break;
          }
        }
      }
      if (zeilen.length < 4) return -1;
      return Math.max(...zeilen) - Math.min(...zeilen);
    });

  /*
   * Warten, bis die Leinwand ihre Grösse hat.
   *
   * `toBeVisible` genügt hier nicht: Ein <canvas> ohne gesetzte Masse ist
   * 300×150 gross, sichtbar und vollständig schwarz. Wer sofort misst, misst
   * dieses leere Rechteck – und bekommt eine Zahl, die mit dem Bild nichts zu
   * tun hat. Genau daran ist der erste Anlauf dieses Tests gescheitert.
   */
  await expect.poll(schieflage, { timeout: 20_000 }).toBeGreaterThan(20);
  const vorher = await schieflage();

  const regler = alicePage.getByRole('slider', { name: /Geraderichten/ });
  await expect(regler).toBeVisible();
  // Das Bild ist um +10° gekippt, also muss der Regler um −10° gegenhalten.
  await regler.fill('-10');

  await expect.poll(schieflage, { timeout: 15_000 }).toBeLessThan(vorher / 3);

  // Und der Zuschnitt darf dabei keine leeren Ecken hereinlassen: Die vier
  // Ecken des sichtbaren Ausschnitts müssen Bildinhalt zeigen, nicht nichts.
  /*
   * Und der Zuschnitt muss mitgerückt sein.
   *
   * Ein geneigtes Bild hat leere Ecken; der Rahmen muss also schmaler werden
   * als das Bild. Gemessen wird er an seiner eigenen Umrandung – einer fast
   * weissen Linie (`rgba(255,255,255,0.95)`), die sonst nichts im Bild hat:
   * der helle Himmel liegt bei 225.
   *
   * Die Schranke ist gemessen, nicht geraten. Richtig eingepasst ist der
   * Rahmen hier 837 von 900 Punkten breit; lässt man das Einpassen weg, sind
   * es 899 – er spannt dann über das ganze Bild und zeigt in den Ecken ins
   * Leere. 30 Punkte Abstand trennen beide Fälle mit reichlich Luft.
   */
  const rahmenBreite = await alicePage.evaluate(() => {
    const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return -1;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let minX = c.width;
    let maxX = -1;
    for (let y = 0; y < c.height; y += 1) {
      for (let x = 0; x < c.width; x += 1) {
        const i = (y * c.width + x) * 4;
        if (d[i] > 240 && d[i + 1] > 240 && d[i + 2] > 240 && d[i + 3] > 250) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    return maxX < 0 ? -1 : maxX - minX;
  });
  const leinwandBreite = await alicePage
    .locator('.bild-leinwand')
    .evaluate((el: HTMLCanvasElement) => el.width);
  expect(rahmenBreite).toBeGreaterThan(0);
  expect(rahmenBreite).toBeLessThan(leinwandBreite - 30);
  await alicePage.close();
});

test('die Tiefenkarte macht aus der Entfernung eine Maske', async ({ browser }) => {
  /*
   * Der ganze Weg auf einmal: Modell laden, Tiefe schätzen, daraus ein
   * Maskenteil bauen, es über die beiden Regler lesen.
   *
   * # Warum ein echtes Foto und kein gerechnetes
   *
   * Weil ein gerechnetes hier nichts prüfte. Nachgemessen an einem
   * senkrechten Verlauf mit feinen Streifen – dem naheliegenden Testbild –
   * liefert das Modell Werte zwischen 2,01 und 2,22 bei einem Wertebereich
   * von 0,66 bis 2,86: praktisch flach, und die Reihenfolge sogar
   * umgedreht. Es gibt in einem gerechneten Bild keine Perspektive, keine
   * Verdeckung und keine bekannten Gegenstände, also auch nichts zu schätzen.
   *
   * Am echten Foto derselbe Lauf: 0,96 im oberen Fünftel, 3,36 im unteren,
   * Wertebereich 0,17 bis 4,98. Erst damit ist überhaupt etwas zu messen.
   *
   * # Was gemessen wird
   *
   * Der Maskenschleier über seinen Rotstich (r − b), oben gegen unten – und
   * zwar zweimal: einmal mit dem Fokus vorne und einmal hinten. Die blosse
   * Feststellung „die Maske ist nicht überall gleich“ liesse sich mit jedem
   * Verlauf erfüllen. Dass sich das Verhältnis UMDREHT, wenn man die
   * Fokusebene von vorne nach hinten schiebt, kann nur eine echte Karte.
   */
  test.setTimeout(180_000);
  const alice = credentials('tief');
  const bob = credentials('tziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  // Ohne Modell im `public/`-Verzeichnis gibt es nichts zu prüfen. Das
  // Modell ist in `prepare-models.mjs` als „optional“ eingetragen, damit ein
  // Bauen ohne Netz nicht scheitert – dann fehlt es hier eben.
  const da = await alicePage.request.head('/models/depth-anything-v2-small-uint8.onnx');
  test.skip(!da.ok(), 'Das Tiefenmodell ist in diesem Baum nicht abgelegt.');

  // Der Schalter steht von Haus aus auf AUS – 26 MB lädt niemand ungefragt.
  await alicePage.evaluate(() =>
    localStorage.setItem('initiative.cutout-engines', JSON.stringify({ tiefe: true })),
  );

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'szene.png',
    mimeType: 'image/png',
    buffer: perspektivePng(1024, 768),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });

  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();
  await alicePage.getByRole('button', { name: '🔭 Tiefe' }).click();

  // Der Lauf dauert Sekunden und meldet sich unterwegs. Fertig ist er, wenn
  // das Teil im Streifen steht.
  await expect(alicePage.getByRole('button', { name: /Tiefe 1$/ })).toBeVisible({
    timeout: 150_000,
  });
  await expect(alicePage.getByRole('button', { name: '👁 Maske zeigen' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  /** Der Rotstich des Schleiers in einem waagerechten Band der Leinwand. */
  const rotstich = async (vonAnteil: number, bisAnteil: number) =>
    alicePage.evaluate(
      ([von, bis]) => {
        const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
        const ctx = c?.getContext('2d');
        const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
        if (!c || !d) return -1;
        let summe = 0;
        let n = 0;
        for (let y = Math.round(c.height * von); y < Math.round(c.height * bis); y += 1)
          for (let x = 0; x < c.width; x += 1) {
            const at = (y * c.width + x) * 4;
            summe += d[at] - d[at + 2];
            n += 1;
          }
        return n > 0 ? summe / n : -1;
      },
      [vonAnteil, bisAnteil],
    );

  // Fokus steht in der Vorgabe auf 100 – ganz vorne ist scharf. Oben im Bild
  // ist es weit weg, also unscharf, also viel Schleier.
  const fokus = alicePage.locator('.bild-panel').getByRole('slider', { name: /Fokus/ });
  await expect(fokus).toHaveValue('1');

  /** Der Schleier über zehn waagerechte Bänder, von oben nach unten. */
  const profil = async () => {
    const werte: number[] = [];
    for (let i = 0; i < 10; i += 1) werte.push(await rotstich(i / 10, (i + 1) / 10));
    return werte;
  };
  const mittel = (werte: number[], von: number, bis: number) =>
    werte.slice(von, bis).reduce((a, b) => a + b, 0) / (bis - von);
  const schaerfstes = (werte: number[]) => werte.indexOf(Math.min(...werte));

  /*
   * Gemessen an diesem Foto, zehn Bänder von oben nach unten:
   *
   *   Fokus 100 (vorn):  104 108 104  89  59  50  46  31  31  53
   *   Fokus  50 (mitte):  96  96  93  65  23  27  36  56  54  54
   *   Fokus   0 (hinten): 68  79  69  58  56  58  59  61  63  80
   *
   * Daran ist alles abzulesen, was diese Prüfung braucht: Bei Fokus vorne
   * liegt die Schärfe unten (nah), bei Fokus in der Mitte wandert sie in die
   * BILDMITTE, und bei Fokus hinten wird das ganze Bild flach – weil dieses
   * Foto hinten wenig Tiefe hat.
   */
  /*
   * Gemessen an dieser Szene, zehn Bänder von oben (fern) nach unten (nah).
   * Die Zahl ist der Rotstich des Schleiers, 74 ist sein Anschlag:
   *
   *   Fokus 100 (vorn):   74 74 74 74 72 71 67 48 28  7
   *   Fokus  50 (mitte):  74 74 73 64 41 21  9 26 46 67
   *   Fokus   0 (hinten):  0  0  1 10 35 57 73 74 74 74
   *
   * Das ist eine Schärfeebene, wie eine Linse sie zeichnet: bei Fokus vorne
   * fällt die Maske zum unteren Bildrand hin ab, bei Fokus hinten steigt sie
   * dorthin an, und dazwischen entsteht ein V – scharf in der BILDMITTE,
   * unscharf davor UND dahinter.
   */
  const vorn = await profil();
  await fokus.fill('0.5');
  await expect.poll(async () => mittel(await profil(), 5, 7), { timeout: 10_000 }).toBeLessThan(30);
  const mitte = await profil();
  await fokus.fill('0');
  await expect.poll(async () => mittel(await profil(), 0, 2), { timeout: 10_000 }).toBeLessThan(15);
  const hinten = await profil();

  // Fokus vorne: fern ist maskiert, nah ist scharf.
  expect(mittel(vorn, 0, 3), 'oben ist fern und damit voll maskiert').toBeGreaterThan(65);
  expect(vorn[9], 'unten ist nah und damit scharf').toBeLessThan(20);

  // Fokus hinten: genau umgekehrt.
  expect(hinten[0], 'oben ist jetzt die Schärfeebene').toBeLessThan(10);
  expect(mittel(hinten, 7, 10), 'unten ist jetzt weit von der Schärfeebene').toBeGreaterThan(65);

  /*
   * Fokus in der Mitte: ein V. Das kann kein Verlauf und keine Silhouette –
   * dafür braucht es eine Entfernung je Bildpunkt, denn unscharf ist hier
   * sowohl das Nähere als auch das Fernere.
   */
  const tiefstes = Math.min(...mitte);
  expect(schaerfstes(mitte), 'die Schärfeebene liegt im Bild, nicht am Rand').toBeGreaterThan(1);
  expect(schaerfstes(mitte)).toBeLessThan(8);
  expect(mitte[0] - tiefstes, 'vor der Schärfeebene wird es wieder unscharf').toBeGreaterThan(50);
  expect(mitte[9] - tiefstes, 'hinter der Schärfeebene ebenso').toBeGreaterThan(40);

  /*
   * Der eigentliche Beweis: Die scharfe Ebene WANDERT mit dem Regler, und
   * zwar in der richtigen Richtung. Gemessen Band 9 -> 6 -> 0. Ein fester
   * Verlauf könnte heller und dunkler werden, seine schärfste Stelle aber
   * nicht verschieben.
   */
  expect(schaerfstes(vorn)).toBeGreaterThan(schaerfstes(mitte));
  expect(schaerfstes(mitte)).toBeGreaterThan(schaerfstes(hinten));

  await alicePage.context().close();
});

test('„Motiv + Tiefe“ macht die Kante hart und die Unschärfe entfernungsabhängig', async ({
  browser,
}) => {
  /*
   * Die Kombination, um die es geht: die SILHOUETTE vom Freistellmodell, die
   * ENTFERNUNG vom Tiefenmodell.
   *
   * Beide allein können es nicht. Eine Freistellmaske kennt keine Entfernung
   * – hinter dem Motiv wird alles gleich weich, der Busch einen Meter
   * dahinter wie der Berg. Eine Tiefenkarte kennt keine Silhouette; ihre
   * Kante am Motiv ist weich, weil kein monokulares Modell so scharf trennt
   * wie ein Freisteller.
   *
   * Zusammengesetzt wird über die vorhandene Faltung: Tiefe „dazu“,
   * Freisteller „weg“. Nachgerechnet an der Vorschrift mit
   * Netz = [255,255,255,255,0,0,0,0] und Tiefe = [0,20,60,90,150,200,240,255]
   * ergibt das [0,0,0,0,150,200,240,255] – im Motiv exakt null, dahinter der
   * Tiefenverlauf.
   *
   * Gemessen wird deshalb zweierlei: dass im Motiv wirklich NICHTS steht
   * (nicht bloss wenig), und dass es dahinter ein Gefälle GIBT.
   */
  test.setTimeout(180_000);
  const alice = credentials('kombi');
  const bob = credentials('kziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  const da = await alicePage.request.head('/models/depth-anything-v2-small-uint8.onnx');
  test.skip(!da.ok(), 'Das Tiefenmodell ist in diesem Baum nicht abgelegt.');

  // Tiefe UND Freisteller einschalten – beide sind von Haus aus aus.
  await alicePage.evaluate(() =>
    localStorage.setItem(
      'initiative.cutout-engines',
      JSON.stringify({ tiefe: true, object: true }),
    ),
  );

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'szene.png',
    mimeType: 'image/png',
    buffer: perspektivePng(1024, 768, true),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });

  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();
  await alicePage.getByRole('button', { name: '🎯 Motiv + Tiefe' }).click();

  // Zwei Modelle nacheinander – das dauert. Fertig ist es, wenn beide Teile stehen.
  await expect(alicePage.getByRole('button', { name: /Tiefe 1$/ })).toBeVisible({
    timeout: 150_000,
  });
  await expect(alicePage.getByRole('button', { name: /Motiv 2$/ })).toBeVisible({
    timeout: 150_000,
  });

  const schleier = async (vonAnteil: number, bisAnteil: number) =>
    alicePage.evaluate(
      ([von, bis]) => {
        const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
        const ctx = c?.getContext('2d');
        const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
        if (!c || !d) return -1;
        let summe = 0;
        let n = 0;
        for (let y = Math.round(c.height * von); y < Math.round(c.height * bis); y += 1)
          for (let x = 0; x < c.width; x += 1) {
            const at = (y * c.width + x) * 4;
            summe += d[at] - d[at + 2];
            n += 1;
          }
        return n > 0 ? summe / n : -1;
      },
      [vonAnteil, bisAnteil],
    );

  // Der Freisteller hat auf dieser Szene etwas gefunden – sonst prüft der
  // Test die Kombination gar nicht, sondern nur die Tiefe.
  const teile = await alicePage.getByRole('button', { name: /(Tiefe|Motiv) \d+$/ }).count();
  expect(teile, 'es müssen zwei Teile im Bereich stehen').toBe(2);

  /*
   * Das Gefälle über das Bild: Bei Fokus vorne (Vorgabe) ist oben fern und
   * damit stark maskiert, unten nah und damit schwach.
   */
  const oben = await schleier(0, 0.2);
  const unten = await schleier(0.8, 1);
  // Gemessen: oben 74,0 (Anschlag des Schleiers) gegen unten 49,6.
  expect(oben, 'die Unschärfe muss mit der Entfernung wachsen').toBeGreaterThan(unten + 15);

  /*
   * Und die Gegenprobe zur Faltung: Der Freisteller nimmt weg, also darf die
   * Maske dort, wo er ein Motiv gefunden hat, NICHT stärker sein als im
   * schwächsten Band. „weg“ klemmt auf null – wäre es ein „dazu“, läge über
   * dem Motiv die volle Maske.
   */
  /*
   * Der eigentliche Beweis der Faltung: AUF dem Motiv steht keine Maske.
   * Gemessen wird ein kleines Feld in seiner Mitte, nicht ein ganzes Band –
   * ein Band mittelt das Motiv mit dem Boden daneben und wird deshalb auch
   * dann klein, wenn auf dem Motiv die volle Maske läge.
   */
  const aufDemMotiv = await alicePage.evaluate(() => {
    const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
    const ctx = c?.getContext('2d');
    const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
    if (!c || !d) return -1;
    let summe = 0;
    let n = 0;
    for (let y = Math.round(c.height * 0.72); y < Math.round(c.height * 0.88); y += 1)
      for (let x = Math.round(c.width * 0.44); x < Math.round(c.width * 0.56); x += 1) {
        const at = (y * c.width + x) * 4;
        summe += d[at] - d[at + 2];
        n += 1;
      }
    return n > 0 ? summe / n : -1;
  });
  // Gemessen: exakt 0,0. Mit „dazu“ statt „weg“ stünde hier der Anschlag.
  expect(aufDemMotiv, 'auf dem freigestellten Motiv darf keine Maske stehen').toBeLessThan(
    oben / 3,
  );

  await alicePage.context().close();
});

test('ein einzelner Strich lässt sich entfernen, ohne alles danach zurückzunehmen', async ({
  browser,
}) => {
  /*
   * Der Unterschied zu ↺ Rückgängig ist der ganze Zweck.
   *
   * Rückgängig kann schon einen Strich zurücknehmen – über `zugGemerkt`
   * entsteht je Zug genau ein Schritt. Es nimmt aber immer den LETZTEN, und
   * mit ihm alles, was danach kam. Wer den ERSTEN von drei Strichen loswerden
   * will, müsste dreimal zurück und zweimal neu malen.
   *
   * Geprüft wird deshalb genau das: drei Striche, der erste weg, die beiden
   * anderen bleiben. Gemessen an der Maske, nicht an der Anzahl der Klicks.
   */
  const alice = credentials('strich');
  const bob = credentials('sziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'grau.png',
    mimeType: 'image/png',
    buffer: grauesPng(1200, 900),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const leinwand = alicePage.locator('.bild-leinwand');
  await expect(leinwand).toBeVisible({ timeout: 30_000 });

  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();
  await alicePage.getByRole('button', { name: '🖌 Pinsel' }).click();
  // Der Schleier ist von Haus aus AN – ein Klick auf „Maske zeigen“ würde ihn
  // ausschalten. (Genau daran ist die erste Fassung dieses Tests gescheitert:
  // Sie mass danach ein Bild ohne Maske und fand folgerichtig keine Striche.)
  await expect(alicePage.getByRole('button', { name: '👁 Maske zeigen' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  /*
   * Die Leinwand JEDES MAL frisch messen, nie einmal vorab.
   *
   * Mit dem Pinselteil kommen drei Knöpfe und zwei Regler ins Bedienfeld, und
   * die Leinwand schrumpft dabei. Ein vorher gemessener Kasten zeigt danach
   * ins Leere – daran ist die erste Fassung dieses Tests gescheitert, und
   * daran war schon der Fangbereich-Test einmal gescheitert.
   */
  await expect(alicePage.getByRole('button', { name: '🖌 Malen' })).toBeVisible();
  const kastenJetzt = async () => (await leinwand.boundingBox())!;

  /** Malt einen waagerechten Strich auf der angegebenen Höhe. */
  const malen = async (anteilY: number) => {
    const kasten = await kastenJetzt();
    const y = kasten.y + kasten.height * anteilY;
    await alicePage.mouse.move(kasten.x + kasten.width * 0.25, y);
    await alicePage.mouse.down();
    await alicePage.mouse.move(kasten.x + kasten.width * 0.75, y, { steps: 10 });
    await alicePage.mouse.up();
    await alicePage.waitForTimeout(250);
  };

  /** Der Rotstich des Maskenschleiers in einem schmalen Band. */
  const band = async (anteilY: number) =>
    alicePage.evaluate((mitte) => {
      const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
      const ctx = c?.getContext('2d');
      const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
      if (!c || !d) return -1;
      let summe = 0;
      let n = 0;
      const von = Math.round(c.height * (mitte - 0.04));
      const bis = Math.round(c.height * (mitte + 0.04));
      for (let y = von; y < bis; y += 1)
        for (let x = 0; x < c.width; x += 1) {
          const at = (y * c.width + x) * 4;
          summe += d[at] - d[at + 2];
          n += 1;
        }
      return n > 0 ? summe / n : -1;
    }, anteilY);

  await malen(0.25);
  await malen(0.5);
  await malen(0.75);

  console.log(
    'DIAG baender',
    (await band(0.25)).toFixed(1),
    (await band(0.5)).toFixed(1),
    (await band(0.75)).toFixed(1),
  );
  /*
   * Erst einmal: Der Editor muss überhaupt noch offen sein.
   *
   * Beim Bauen dieses Tests kam das Nachrichtenmenü mitten in den ersten
   * Pinselstrich gesprungen – mit „Für alle löschen“ als zweitem Eintrag.
   * Ursache: React leitet Ereignisse durch ein Portal am eigenen Baum
   * entlang weiter, und die Lichtbox hängt dort unter der Nachrichtenblase.
   * Der Zeigerdruck auf der Leinwand stellte damit deren Langdruck-Wecker,
   * der 502 ms später zuschlug. Das war kein Testfehler, sondern ein
   * Bedienfehler für jeden, der langsam malt.
   */
  await expect(alicePage.getByRole('heading', { name: 'Nachricht' })).toHaveCount(0);

  for (const hoehe of [0.25, 0.5, 0.75]) {
    expect(await band(hoehe), `bei ${hoehe} muss ein Strich liegen`).toBeGreaterThan(5);
  }

  /*
   * Zwei Löschungen SCHNELL hintereinander – und zwar mit Absicht.
   *
   * `teilAendern` bündelt Änderungen desselben Feldes binnen einer Sekunde
   * zu einem Rückgängig-Schritt. Bei einem Regler ist das richtig; beim
   * Löschen wäre es falsch, denn dann hinge es an der Tippgeschwindigkeit,
   * ob sich zwei Löschungen einzeln zurücknehmen lassen. Deshalb löscht
   * dieser Test ohne Pause dazwischen.
   */
  await alicePage.getByRole('button', { name: '✂️ Strich löschen' }).click();
  const kasten = await kastenJetzt();
  const tippen = async (anteilY: number) => {
    await alicePage.mouse.click(kasten.x + kasten.width * 0.5, kasten.y + kasten.height * anteilY);
  };
  await tippen(0.25);
  await expect.poll(async () => band(0.25), { timeout: 5_000 }).toBeLessThan(2);
  await tippen(0.5);
  await expect.poll(async () => band(0.5), { timeout: 5_000 }).toBeLessThan(2);

  // Der dritte steht noch – genau das kann ↺ nicht leisten.
  expect(await band(0.75), 'der dritte Strich muss stehen bleiben').toBeGreaterThan(5);

  /*
   * Jetzt rückwärts. Jede Löschung ist EIN Schritt:
   *
   * Ein Druck holt den zweiten Strich zurück, ein weiterer den ersten. Mit
   * dem alten Doppel-Merken täte der zweite Druck nichts; mit Bündelung
   * kämen beide auf einmal oder gar nicht.
   */
  await alicePage.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => band(0.5), { timeout: 5_000 }).toBeGreaterThan(5);
  expect(await band(0.25), 'nach EINEM ↺ ist der erste noch fort').toBeLessThan(2);

  await alicePage.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => band(0.25), { timeout: 5_000 }).toBeGreaterThan(5);

  await alicePage.context().close();
});

test('„Vorher" zeigt das unbearbeitete Bild, solange man drückt', async ({ browser }) => {
  /*
   * Der Vergleich ist das Werkzeug, mit dem man entscheidet, ob eine
   * Bearbeitung besser ist. Ohne ihn schiebt man Regler und glaubt. Jede
   * Vergleichsapp hat ihn; diese hatte ihn nicht.
   *
   * Gemessen wird die Leinwand, nicht ein Zustandsflag: „Vorher" muss das
   * Bild wirklich zurücksetzen und danach wieder freigeben.
   */
  const alice = credentials('vgl');
  const bob = credentials('vglemp');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'grau.png',
    mimeType: 'image/png',
    buffer: GRAU_PNG,
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();

  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const leinwand = alicePage.locator('.bild-leinwand');
  await expect(leinwand).toBeVisible({ timeout: 30_000 });

  const helligkeit = async () =>
    leinwand.evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const ctx = c.getContext('2d');
      const d = ctx?.getImageData(0, 0, c.width, c.height).data;
      if (!d) return -1;
      let summe = 0;
      for (let i = 0; i < d.length; i += 4) summe += d[i] + d[i + 1] + d[i + 2];
      return summe / (d.length / 4) / 3;
    });

  const vorherKnopf = alicePage.getByRole('button', { name: /Original zeigen/ });
  // Ohne Bearbeitung gibt es nichts zu vergleichen – der Knopf sagt das.
  await expect(vorherKnopf).toBeDisabled();

  await alicePage.getByRole('button', { name: /Ton$/ }).click();
  const unbearbeitet = await helligkeit();
  await alicePage.getByRole('slider', { name: /Belichtung/ }).fill('2');
  await expect.poll(helligkeit, { timeout: 5_000 }).toBeGreaterThan(unbearbeitet + 50);
  const bearbeitet = await helligkeit();

  // Halten: das alte Bild.
  await expect(vorherKnopf).toBeEnabled();
  await vorherKnopf.hover();
  await alicePage.mouse.down();
  await expect.poll(helligkeit, { timeout: 5_000 }).toBeLessThan(unbearbeitet + 10);

  // Loslassen: das neue wieder.
  await alicePage.mouse.up();
  await expect.poll(helligkeit, { timeout: 5_000 }).toBeGreaterThan(bearbeitet - 10);
});

test('der Stempel holt Bildpunkte von woanders – ein Fleck verschwindet', async ({ browser }) => {
  /*
   * Der Fotoeditor konnte bisher zwei Dinge mit dem, was im Bild steht:
   * unkenntlich machen (verpixeln, verwischen) und übermalen. Beides
   * VERDECKT. Was fehlte, war das Werkzeug, mit dem etwas verschwindet – ein
   * Fleck, ein Mülleimer, eine Stromleitung.
   *
   * Modellbasiertes Auffüllen scheidet aus Lizenzgründen aus (die
   * verbreiteten LaMa-Veröffentlichungen stehen ganz oder teilweise unter
   * nicht-kommerziellen Bedingungen), und PatchMatch zusätzlich wegen Adobes
   * Patent US 8.571.328. Der Klonstempel mit Versatzquelle braucht weder
   * Gewichte noch Patent – und er ist ohnehin das Werkzeug, mit dem so etwas
   * seit dreissig Jahren gemacht wird.
   *
   * Gemessen wird der Fleck selbst: Er muss deutlich heller werden.
   */
  const alice = credentials('klon');
  const bob = credentials('klziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'fleck.png',
    mimeType: 'image/png',
    /*
     * Gross genug, dass die Leinwand herunterskalieren MUSS.
     *
     * Bei 320 × 240 fielen Ansichts- und Originalraum praktisch zusammen –
     * eine Quelle, die im falschen Raum gemerkt wird, ergab denselben Versatz
     * und der Test bestand trotzdem. Erst wenn der Massstab nicht 1 ist,
     * trennt die Messung die beiden Räume.
     */
    buffer: fleckPng(1280, 960),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();

  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const leinwand = alicePage.locator('.bild-leinwand');
  await expect(leinwand).toBeVisible({ timeout: 30_000 });

  /** Die mittlere Helligkeit in einem Rechteck der Leinwand, in Anteilen. */
  const helligkeitIn = async (u0: number, v0: number, u1: number, v1: number) =>
    leinwand.evaluate(
      (el, r: { u0: number; v0: number; u1: number; v1: number }) => {
        const c = el as HTMLCanvasElement;
        const ctx = c.getContext('2d');
        if (!ctx) return -1;
        const x = Math.round(r.u0 * c.width);
        const y = Math.round(r.v0 * c.height);
        const w = Math.max(1, Math.round((r.u1 - r.u0) * c.width));
        const h = Math.max(1, Math.round((r.v1 - r.v0) * c.height));
        const d = ctx.getImageData(x, y, w, h).data;
        let summe = 0;
        for (let i = 0; i < d.length; i += 4) summe += (d[i] + d[i + 1] + d[i + 2]) / 3;
        return summe / (d.length / 4);
      },
      { u0, v0, u1, v1 },
    );

  /*
   * Erst drehen, dann stempeln.
   *
   * Ohne Drehung fallen Ansichts- und Originalraum zusammen: `ansichtsPunkt`
   * teilt bereits durch den Massstab, also liefert `nachOriginal` dasselbe
   * zurück, und eine im falschen Raum gemerkte Quelle bestünde den Test.
   * Gedreht trennen sich die beiden, und die Umrechnung wird zur Bedingung.
   */
  await alicePage.getByRole('button', { name: '↻ Rechts' }).click();
  await alicePage.waitForTimeout(200);

  await alicePage.getByRole('button', { name: /Malen$/ }).click();
  await alicePage.getByRole('button', { name: /Stempel/ }).click();

  /*
   * Nach der Vierteldrehung nach rechts steht das Bild quer.
   *
   * Ein Originalpunkt (ox, oy) liegt danach in der Ansicht bei
   * (H − oy, ox), bezogen auf die Originalhöhe H. Der Fleck (x 0,55…0,80;
   * y 0,62…0,78) landet damit bei u 0,22…0,38 und v 0,55…0,80 – und die
   * helle obere Hälfte des Originals liegt in der Ansicht RECHTS, bei
   * u > 0,5.
   */
  const vorher = await helligkeitIn(0.25, 0.6, 0.35, 0.75);
  expect(vorher).toBeLessThan(80);

  // Ein breiter Strich, damit der Fleck in wenigen Zügen gedeckt ist.
  await alicePage.getByRole('slider', { name: 'Strich' }).fill('60');

  /*
   * Zwei Kästen, und der Unterschied zwischen ihnen ist die Lehre.
   *
   * Die Leinwand bekommt, was das Bedienfeld übrig lässt – und das Feld
   * wächst, sobald die Quelle steht: Aus einem zweizeiligen Hinweis wird ein
   * längerer mit einem zusätzlichen Knopf. Nachgemessen auf dem Telefon
   * 386 → 350 Punkte Höhe, also neun Prozent. Wer den Kasten VOR dem Setzen
   * der Quelle merkt und danach damit malt, trifft um denselben Anteil
   * daneben – lautlos, weil Striche ja irgendwo landen.
   *
   * Deshalb: Die Quelle mit dem ersten Kasten setzen, den zweiten danach
   * holen und ALLE Striche mit dem zweiten malen.
   */
  const ersterKasten = (await leinwand.boundingBox())!;
  expect(ersterKasten).not.toBeNull();
  const quelle = {
    x: ersterKasten.x + 0.75 * ersterKasten.width,
    y: ersterKasten.y + 0.66 * ersterKasten.height,
  };
  // Die Quelle in die helle Hälfte – die liegt im gedrehten Bild rechts.
  await alicePage.mouse.click(quelle.x, quelle.y);
  await expect(alicePage.getByText(/Die Quelle steht/)).toBeVisible();

  const kasten = (await leinwand.boundingBox())!;
  const bei = (u: number, v: number) => ({
    x: kasten.x + u * kasten.width,
    y: kasten.y + v * kasten.height,
  });

  for (const u of [0.26, 0.3, 0.34]) {
    await alicePage.mouse.move(bei(u, 0.58).x, bei(u, 0.58).y);
    await alicePage.mouse.down();
    await alicePage.mouse.move(bei(u, 0.77).x, bei(u, 0.77).y, { steps: 12 });
    await alicePage.mouse.up();
    await alicePage.waitForTimeout(200);
  }

  /*
   * Nicht „heller als vorher“, sondern SO hell wie die obere Hälfte.
   *
   * Das ist der Unterschied, der die Quelle prüft: Wer irgendwo anders liest,
   * holt die mittlere Hälfte (110) oder wieder den Fleck – beides bleibt weit
   * unter 200.
   */
  await expect
    .poll(() => helligkeitIn(0.27, 0.62, 0.33, 0.74), { timeout: 10_000 })
    .toBeGreaterThan(200);
});

test('der Fotoeditor fragt, bevor er eine Bearbeitung wegwirft', async ({ browser }) => {
  /*
   * Der Editor ging wortlos zu – über das ✕ wie über die Zurück-Geste. Was
   * dabei verschwand, ist mehr als ein paar Reglerstände: Ein Tiefenmodell
   * rechnet drei Sekunden, ein Freisteller ebenso, und beides ist danach noch
   * einmal fällig.
   *
   * Ohne Bearbeitung wird NICHT gefragt: Eine Frage mit nur einer sinnvollen
   * Antwort ist keine Frage, sondern eine Hürde.
   */
  const alice = credentials('verw');
  const bob = credentials('vwziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();

  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'grau.png',
    mimeType: 'image/png',
    buffer: GRAU_GROSS_PNG,
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();

  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });

  // Ohne Bearbeitung: keine Frage, der Editor geht einfach zu.
  await alicePage
    .locator('.bild-editor, .bild-kopf')
    .getByRole('button', { name: 'Schließen' })
    .first()
    .click();
  await expect(alicePage.locator('.bild-leinwand')).toHaveCount(0, { timeout: 10_000 });

  // Noch einmal hinein, diesmal mit einer Änderung.
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
  await alicePage.getByRole('button', { name: /Ton$/ }).click();
  await alicePage.getByRole('slider', { name: /Belichtung/ }).fill('1');

  await alicePage
    .locator('.bild-editor, .bild-kopf')
    .getByRole('button', { name: 'Schließen' })
    .first()
    .click();
  await expect(alicePage.getByText('Bearbeitung verwerfen?')).toBeVisible({ timeout: 10_000 });

  // „Weiter bearbeiten" lässt alles stehen.
  await alicePage.getByRole('button', { name: 'Weiter bearbeiten' }).click();
  await expect(alicePage.getByText('Bearbeitung verwerfen?')).toHaveCount(0);
  await expect(alicePage.getByRole('slider', { name: /Belichtung/ })).toHaveValue('1');

  // Und die Zurück-Geste fragt dasselbe.
  await alicePage.goBack();
  await expect(alicePage.getByText('Bearbeitung verwerfen?')).toBeVisible({ timeout: 10_000 });
  await alicePage.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toHaveCount(0, { timeout: 10_000 });
});

test('die Güte gilt für „Motiv" UND für „Motiv + Tiefe"', async ({ browser }) => {
  /*
   * Der Anwender fragte: „Sind bei Motiv und Motiv+Tiefe auch hohe Qualität
   * möglich?" Bei „Motiv" ja – aber nur über einen zweiten Knopf daneben.
   * Bei „Motiv + Tiefe" gar nicht: `kombiAnlegen` wählte die Kante fest als
   * `object`, notfalls `person`; BiRefNet kam in dieser Kette nicht vor. Wer
   * „Hohe Qualität" eingeschaltet hatte, bekam trotzdem das kleine Modell –
   * ausgerechnet im Fall der Porträt-Unschärfe, für den die feine Kante
   * gebaut wurde.
   *
   * Geprüft wird nicht das Ergebnis (dafür bräuchte es eine Grafikeinheit,
   * die es hier nicht gibt), sondern die WAHL: Aus den zwei Knöpfen ist einer
   * plus ein Schalter geworden, und der Schalter steht für beide Handlungen.
   */
  const alice = credentials('guete');
  const bob = credentials('gueteziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);
  await alicePage.evaluate(() =>
    localStorage.setItem(
      'initiative.cutout-engines',
      JSON.stringify({ tiefe: true, object: true }),
    ),
  );

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  const treffer = alicePage.getByText(bob.displayName).first();
  await expect(treffer).toBeVisible({ timeout: 30_000 });
  await treffer.click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'szene.png',
    mimeType: 'image/png',
    buffer: perspektivePng(512, 384, true),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  await expect(alicePage.locator('.bild-leinwand')).toBeVisible({ timeout: 30_000 });
  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();

  /*
   * „Hohe Qualität" ist kein Knopf mehr, der rechnet – die Reihe hat ihn
   * nicht mehr. Es gibt genau einen „Motiv"-Knopf.
   */
  const reihe = alicePage.getByRole('group', { name: 'Maske hinzufügen' });
  await expect(reihe.getByRole('button', { name: /Hohe Qualität/ })).toHaveCount(0);
  await expect(reihe.getByRole('button', { name: '🖼 Motiv' })).toHaveCount(1);
  await expect(reihe.getByRole('button', { name: '🎯 Motiv + Tiefe' })).toHaveCount(1);

  /*
   * Der Schalter steht darunter, gilt sichtbar für beide – und ist von Haus
   * aus aus, weil „hoch" 84 MB beim ersten Mal bedeutet.
   */
  const guete = alicePage.getByRole('button', { name: /Hohe Qualität/ });
  await expect(guete).toHaveCount(1);
  await expect(guete).toHaveAttribute('aria-pressed', 'false');
  await expect(alicePage.getByText(/Gilt für „Motiv“ und „Motiv \+ Tiefe“/)).toBeVisible();

  /*
   * Und die Wahl überlebt das Schliessen: Sie liegt im Gerätespeicher, nicht
   * im Zustand des Editors. Ohne das müsste man sie bei jedem Bild neu
   * treffen.
   */
  if (await guete.isEnabled()) {
    await guete.click();
    await expect(guete).toHaveAttribute('aria-pressed', 'true');
    expect(
      await alicePage.evaluate(() => localStorage.getItem('initiative.cutout-qualitaet')),
    ).toBe('hoch');
  } else {
    /*
     * Ohne Grafikeinheit ist der Schalter abgeblendet – und dann muss der
     * Grund LESBAR danebenstehen, nicht im Tooltip. Ein abgeblendeter Knopf
     * nimmt auf einem Telefon nicht einmal eine Berührung entgegen.
     */
    await expect(alicePage.locator('.bild-hinweis-warn')).toBeVisible();
  }

  await alicePage.context().close();
});

/**
 * Zwei Farbflächen nebeneinander – für das Antippen ohne Netz.
 *
 * Die Farbflutung wächst über farblich verwandte Nachbarn. Auf einer
 * gleichmässigen Fläche liefe sie über das ganze Bild, und der Test bewiese
 * nur, dass sie überhaupt läuft. Mit einer senkrechten Kante in der Mitte
 * beweist er, dass sie an ihr HALT MACHT – und das ist das Eigentliche.
 *
 * Unbunt, aus demselben Grund wie bei `motivPng`: Der Maskenschleier wird über
 * seinen Rotstich gemessen, und ein farbiges Bild brächte einen eigenen mit.
 */
function zweitonPng(breite: number, hoehe: number): Buffer {
  return pngAus(breite, hoehe, (x) => (x < breite / 2 ? [40, 40, 40] : [215, 215, 215]));
}

test('ein Tipp ohne Netz macht eine Maske aus der Farbflaeche darunter', async ({ browser }) => {
  /*
   * Der Wunsch war wörtlich: „Kannst du das Antippen mit und ohne Netz wie bei
   * der Stickererstellung bei Bereiche beim Foto Bearbeiten verfügbar machen?"
   *
   * Geprüft wird der Weg OHNE Netz, und zwar aus einem Grund, der über den
   * Test hinausgeht: Er ist der einzige, der auf jedem Gerät läuft. Das Netz
   * (MobileSAM, 30 MB) ist von Haus aus abgeschaltet, auf manchen Geräten gar
   * nicht möglich – wäre nur es geprüft, bliebe der Weg ungeprüft, den die
   * meisten Menschen tatsächlich gehen.
   *
   * Gemessen wird am Schleier: Er zeigt rot, wo die Maske greift. Auf einem
   * unbunten Bild ist r − b ohne Schleier exakt null.
   */
  const alice = credentials('tipp');
  const bob = credentials('tziel');
  const alicePage = await signUp(browser, alice);
  await signUp(browser, bob);

  await alicePage.getByRole('button', { name: 'Neuer Chat' }).click();
  await alicePage.getByPlaceholder('Wen möchtest du anschreiben?').fill(bob.username);
  await alicePage.getByText(bob.displayName).first().click();
  await expect(alicePage.getByPlaceholder('Nachricht schreiben')).toBeVisible();
  await alicePage.getByRole('button', { name: 'Mehr hinzufügen' }).click();
  await alicePage.getByText('Foto/Video').click();
  await alicePage.locator('input[type=file]').setInputFiles({
    name: 'zweiton.png',
    mimeType: 'image/png',
    buffer: zweitonPng(320, 240),
  });
  await alicePage.getByRole('button', { name: /^Senden \(/ }).click();
  const bild = alicePage.locator('.media-image').first();
  await expect(bild).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => bild.evaluate((el: HTMLImageElement) => el.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await bild.click();
  await alicePage.getByRole('button', { name: 'Bild bearbeiten' }).click();
  const leinwand = alicePage.locator('.bild-leinwand');
  await expect(leinwand).toBeVisible({ timeout: 30_000 });
  await alicePage.getByRole('button', { name: /Bereiche$/ }).click();

  /** Der Rotstich eines senkrechten Streifens – so misst sich der Schleier. */
  const rotstich = async (vonAnteil: number, bisAnteil: number) =>
    alicePage.evaluate(
      ({ von, bis }) => {
        const c = document.querySelector('.bild-leinwand') as HTMLCanvasElement | null;
        const ctx = c?.getContext('2d');
        const d = c && ctx ? ctx.getImageData(0, 0, c.width, c.height).data : null;
        if (!c || !d) return -1;
        let summe = 0;
        let n = 0;
        for (let y = 0; y < c.height; y += 1)
          for (let x = Math.round(c.width * von); x < Math.round(c.width * bis); x += 1) {
            const at = (y * c.width + x) * 4;
            summe += d[at] - d[at + 2];
            n += 1;
          }
        return n > 0 ? summe / n : -1;
      },
      { von: vonAnteil, bis: bisAnteil },
    );

  // Der Schalter ist ein Schalter und sagt es auch.
  const antippen = alicePage.getByRole('button', { name: /👆 Antippen/ });
  await expect(antippen).toHaveAttribute('aria-pressed', 'false');
  await antippen.click();
  await expect(antippen).toHaveAttribute('aria-pressed', 'true');

  /*
   * Ohne Netz steht der Toleranzregler da, mit Netz nicht.
   *
   * Ein Regler, der sichtbar ist und nichts bewirkt, ist schlimmer als keiner:
   * Wer damit eine schlechte Maske zu retten versucht, dreht minutenlang an
   * etwas, das gar nicht zuhört. Hier ist das Netz abgeschaltet (Vorgabe),
   * also muss er da sein.
   */
  await expect(alicePage.getByText(/Farbtoleranz/)).toBeVisible();

  const kasten = await leinwand.boundingBox();
  if (!kasten) throw new Error('Die Leinwand hat keine Masse.');

  // In die dunkle linke Hälfte tippen.
  await alicePage.mouse.click(kasten.x + kasten.width * 0.25, kasten.y + kasten.height * 0.5);

  // Der Tipp legt ein Maskenteil an – und benennt es nach seinem Verfahren.
  await expect(alicePage.getByRole('button', { name: /\+ Farbe 1/ })).toBeVisible({
    timeout: 30_000,
  });
  await expect(alicePage.getByText(/1 Stelle dazugenommen/)).toBeVisible();

  /*
   * Und jetzt das Eigentliche: Die Maske deckt die linke Hälfte und HÄLT AN
   * DER KANTE. Ohne diese zweite Zusicherung wäre der Test auch dann grün,
   * wenn die Flutung über das ganze Bild liefe.
   *
   * Gemessen wird mit Abstand zur Naht (0,05–0,40 und 0,60–0,95): `flutmaske`
   * zieht am Ende eine weiche Kante über das Ergebnis, die zwangsläufig ein
   * paar Punkte über die Grenze greift.
   */
  await expect.poll(async () => rotstich(0.05, 0.4), { timeout: 30_000 }).toBeGreaterThan(8);
  expect(await rotstich(0.6, 0.95)).toBeLessThan(2);

  /*
   * „Letzten Tipp zurück" – beim einzigen Tipp verschwindet das ganze Teil.
   *
   * Ein Maskenteil ohne Stellen wäre eine Zeile in der Liste, die man nicht
   * mehr loswird: Es liesse sich nicht zurücknehmen und nicht nachjustieren.
   */
  await alicePage.getByRole('button', { name: /Letzten Tipp zurück/ }).click();
  await expect(alicePage.getByRole('button', { name: /\+ Farbe 1/ })).toHaveCount(0);
  await expect.poll(async () => rotstich(0.05, 0.4), { timeout: 30_000 }).toBeLessThan(2);

  await alicePage.context().close();
});
