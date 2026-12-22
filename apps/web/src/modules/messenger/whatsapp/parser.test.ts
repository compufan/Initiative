import { describe, expect, it } from 'vitest';
import { anhangArt, chatNameAusDatei, datumsReihenfolge, exportLesen } from './parser.js';
import { zipBauen } from './testZip.js';
import { grundname, zipAuspacken, zipVerzeichnis } from './zip.js';

const LRM = '\u200e';
const NNBSP = '\u202f';

function ortszeit(j: number, m: number, t: number, h: number, mi: number, s = 0): number {
  return new Date(j, m - 1, t, h, mi, s).getTime();
}

describe('Android, deutsch', () => {
  const vorlage = [
    '12.03.24, 18:40 - Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt. Niemand außerhalb dieses Chats kann sie lesen.',
    '12.03.24, 18:41 - Max hat die Gruppe „Verein: Vorstand“ erstellt',
    '12.03.24, 18:45 - Max Mustermann: Hallo zusammen',
    'zweite Zeile',
    '',
    'dritte Zeile nach Leerzeile',
    '12.03.24, 18:46 - Anna: IMG-20240312-WA0001.jpg (Datei angehängt)',
    'Das Foto vom Fest',
    '12.03.24, 18:47 - Anna: <Medien ausgelassen>',
    '12.03.24, 18:48 - Max Mustermann: Diese Nachricht wurde gelöscht',
    '12.03.24, 18:49 - Anna: Treffen um 19 Uhr <Diese Nachricht wurde bearbeitet>',
    '13.03.24, 07:05 - +49 170 1234567: Wer bin ich?',
  ].join('\n');

  const verlauf = exportLesen(vorlage);

  it('liest Zeiten, Absender und Systemzeilen', () => {
    expect(verlauf.format).toBe('android');
    expect(verlauf.nachrichten).toHaveLength(8);
    const [verschl, erstellt, hallo] = verlauf.nachrichten;
    expect(verschl!.art).toBe('system');
    expect(verschl!.absender).toBeNull();
    expect(erstellt!.art).toBe('system');
    expect(erstellt!.text).toContain('Verein: Vorstand');
    expect(hallo!.absender).toBe('Max Mustermann');
    expect(hallo!.zeit.getTime()).toBe(ortszeit(2024, 3, 12, 18, 45));
    expect(verlauf.absender).toEqual(['Max Mustermann', 'Anna', '+49 170 1234567']);
  });

  it('hält mehrzeilige Nachrichten zusammen', () => {
    expect(verlauf.nachrichten[2]!.text).toBe(
      'Hallo zusammen\nzweite Zeile\n\ndritte Zeile nach Leerzeile',
    );
  });

  it('erkennt Anhang mit Bildunterschrift, Ausgelassenes, Gelöschtes, Bearbeitetes', () => {
    const [, , , foto, weg, geloescht, bearbeitet] = verlauf.nachrichten;
    expect(foto!.anhang).toBe('IMG-20240312-WA0001.jpg');
    expect(foto!.text).toBe('Das Foto vom Fest');
    expect(weg!.art).toBe('medienFehlen');
    expect(geloescht!.art).toBe('geloescht');
    expect(bearbeitet!.bearbeitet).toBe(true);
    expect(bearbeitet!.text).toBe('Treffen um 19 Uhr');
  });

  it('nummeriert die Stellen fortlaufend', () => {
    expect(verlauf.nachrichten.map((n) => n.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('Android, englisch mit 12-Stunden-Uhr', () => {
  it('US: Monat zuerst, PM mit schmalem Leerzeichen', () => {
    const verlauf = exportLesen(
      [
        `3/12/24, 6:45${NNBSP}PM - Max: Hello`,
        `3/12/24, 12:05${NNBSP}AM - Anna: Midnight`,
        `3/12/24, 12:30${NNBSP}PM - Anna: <Media omitted>`,
        '3/13/24, 9:00 AM - Anna: This message was deleted',
        '3/13/24, 9:01 AM - Max: IMG-20240313-WA0002.jpg (file attached)',
        '3/13/24, 9:02 AM - Max changed the subject from "a" to "b: c"',
        '3/13/24, 9:03 AM - Max: fixed <This message was edited>',
      ].join('\n'),
    );
    const n = verlauf.nachrichten;
    expect(n[0]!.zeit.getTime()).toBe(ortszeit(2024, 3, 12, 18, 45));
    expect(n[1]!.zeit.getTime()).toBe(ortszeit(2024, 3, 12, 0, 5));
    expect(n[2]!.zeit.getTime()).toBe(ortszeit(2024, 3, 12, 12, 30));
    expect(n[2]!.art).toBe('medienFehlen');
    expect(n[3]!.art).toBe('geloescht');
    expect(n[4]!.anhang).toBe('IMG-20240313-WA0002.jpg');
    expect(n[5]!.art).toBe('system');
    expect(n[6]!.bearbeitet).toBe(true);
  });

  it('UK: Tag zuerst, wenn ein Tag über 12 vorkommt', () => {
    const verlauf = exportLesen(
      ['01/02/2024, 18:45 - Max: a', '25/02/2024, 18:46 - Max: b'].join('\n'),
    );
    expect(verlauf.nachrichten[0]!.zeit.getTime()).toBe(ortszeit(2024, 2, 1, 18, 45));
    expect(verlauf.nachrichten[1]!.zeit.getTime()).toBe(ortszeit(2024, 2, 25, 18, 46));
  });
});

describe('iOS', () => {
  it('deutsch: Klammern, Sekunden, U+200E vor Anhängen und Systemzeilen', () => {
    const verlauf = exportLesen(
      [
        `[12.03.24, 18:40:01] Verein: ${LRM}Nachrichten und Anrufe sind Ende-zu-Ende-verschlüsselt.`,
        `[12.03.24, 18:41:02] Verein: ${LRM}Max hat dich hinzugefügt.`,
        '[12.03.24, 18:45:12] Max: Hallo',
        'noch eine Zeile',
        `${LRM}[12.03.24, 18:46:00] Anna: ${LRM}<angehängt: 00000012-PHOTO-2024-03-12-18-46-00.jpg>`,
        `[12.03.24, 18:47:00] Anna: ${LRM}Bild weggelassen`,
        `[12.03.24, 18:48:00] Max: ${LRM}Diese Nachricht wurde gelöscht.`,
        `[12.03.24, 18:49:00] Anna: Bericht.pdf • 3 Seiten ${LRM}<angehängt: 00000013-Bericht.pdf>`,
        `[12.03.24, 18:50:00] Anna: Später da ${LRM}<Diese Nachricht wurde bearbeitet.>`,
      ].join('\n'),
    );
    expect(verlauf.format).toBe('ios');
    const n = verlauf.nachrichten;
    expect(n).toHaveLength(8);
    expect(n[0]!.art).toBe('system');
    expect(n[1]!.art).toBe('system');
    expect(n[1]!.absender).toBeNull();
    expect(n[2]!.zeit.getTime()).toBe(ortszeit(2024, 3, 12, 18, 45, 12));
    expect(n[2]!.text).toBe('Hallo\nnoch eine Zeile');
    expect(n[3]!.anhang).toBe('00000012-PHOTO-2024-03-12-18-46-00.jpg');
    expect(n[3]!.text).toBe('');
    expect(n[4]!.art).toBe('medienFehlen');
    expect(n[5]!.art).toBe('geloescht');
    expect(n[6]!.anhang).toBe('00000013-Bericht.pdf');
    expect(n[6]!.text).toBe('Bericht.pdf • 3 Seiten');
    expect(n[7]!.bearbeitet).toBe(true);
    expect(n[7]!.text).toBe('Später da');
    // Der Gruppenname der Systemzeilen ist kein Absender.
    expect(verlauf.absender).toEqual(['Max', 'Anna']);
  });

  it('englisch mit AM/PM', () => {
    const verlauf = exportLesen(
      [
        `[3/12/24, 6:45:12${NNBSP}PM] Max: Hi`,
        `[3/12/24, 6:46:00${NNBSP}PM] Anna: ${LRM}<attached: 00000014-AUDIO-2024-03-12.opus>`,
        `[3/12/24, 6:47:00${NNBSP}PM] Anna: ${LRM}image omitted`,
        `[3/12/24, 6:48:00${NNBSP}PM] Anna: ${LRM}POLL:`,
        'Wann?',
        'OPTION: Montag (2 votes)',
      ].join('\n'),
    );
    const n = verlauf.nachrichten;
    expect(n[0]!.zeit.getTime()).toBe(ortszeit(2024, 3, 12, 18, 45, 12));
    expect(n[1]!.anhang).toBe('00000014-AUDIO-2024-03-12.opus');
    expect(n[2]!.art).toBe('medienFehlen');
    // Umfragen bleiben als Text erhalten (U+200E davor ist hier kein System).
    expect(n[3]!.text).toContain('OPTION: Montag');
    expect(n[3]!.art).toBe('text');
    expect(n[3]!.absender).toBe('Anna');
  });
});

describe('Ränder', () => {
  it('überspringt Vorspann und behandelt ein unmögliches Datum als Fortsetzung', () => {
    const verlauf = exportLesen(
      ['Vorspann', '12.03.24, 18:45 - Max: a', '31.02.24, 18:46 - Max: b'].join('\n'),
    );
    expect(verlauf.uebersprungen).toBe(1);
    expect(verlauf.nachrichten).toHaveLength(1);
    expect(verlauf.nachrichten[0]!.text).toContain('Max: b');
  });

  it('kommt mit CRLF und BOM zurecht', () => {
    const verlauf = exportLesen('\ufeff12.03.24, 18:45 - Max: a\r\nb\r\n12.03.24, 18:46 - Max: c');
    expect(verlauf.nachrichten.map((n) => n.text)).toEqual(['a\nb', 'c']);
  });

  it('ISO-Datum', () => {
    const verlauf = exportLesen('2024-03-12, 18:45 - Max: a');
    expect(verlauf.nachrichten[0]!.zeit.getTime()).toBe(ortszeit(2024, 3, 12, 18, 45));
  });

  it('Reihenfolge der Datumsteile', () => {
    expect(datumsReihenfolge([{ a: '3', b: '12', trenner: '/', ampm: 'PM' }])).toBe('MTJ');
    expect(datumsReihenfolge([{ a: '3', b: '12', trenner: '/' }])).toBe('TMJ');
    expect(datumsReihenfolge([{ a: '3', b: '13', trenner: '/' }])).toBe('MTJ');
  });

  it('Chatname und Art aus dem Dateinamen', () => {
    expect(chatNameAusDatei('WhatsApp Chat with Verein.zip')).toBe('Verein');
    expect(chatNameAusDatei('WhatsApp-Chat mit Anna (2).zip')).toBe('Anna');
    expect(chatNameAusDatei('export.zip')).toBeNull();
    expect(anhangArt('PTT-20240312-WA0003.opus')).toBe('audio');
    expect(anhangArt('VID-20240312-WA0004.mp4')).toBe('video');
    expect(anhangArt('STK-20240312-WA0005.webp')).toBe('image');
    expect(anhangArt('Bericht.pdf')).toBe('file');
  });
});

describe('ZIP', () => {
  it('liest gespeicherte und gepackte Einträge', async () => {
    const text = '12.03.24, 18:45 - Max: Hallo äöü 👋';
    const bild = new Uint8Array([1, 2, 3, 4, 5]);
    const zip = await zipBauen([
      { name: '_chat.txt', inhalt: text, packen: true },
      { name: 'Ordner/IMG-20240312-WA0001.jpg', inhalt: bild },
    ]);
    const datei = new Blob([zip as BlobPart]);
    const eintraege = await zipVerzeichnis(datei);
    expect(eintraege.map((e) => e.name)).toEqual(['_chat.txt', 'Ordner/IMG-20240312-WA0001.jpg']);
    expect(await (await zipAuspacken(datei, eintraege[0]!)).text()).toBe(text);
    const raus = new Uint8Array(await (await zipAuspacken(datei, eintraege[1]!)).arrayBuffer());
    expect([...raus]).toEqual([1, 2, 3, 4, 5]);
    expect(grundname(eintraege[1]!.name)).toBe('IMG-20240312-WA0001.jpg');
  });

  it('meldet eine kaputte Datei verständlich', async () => {
    await expect(zipVerzeichnis(new Blob(['kein zip']))).rejects.toThrow(/keine ZIP-Datei/);
  });
});
