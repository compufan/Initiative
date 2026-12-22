import { suchAnfrage, suchToken, relevanzAusToken } from '@initiative/shared';
import { describe, expect, it } from 'vitest';
import {
  auspacken,
  blindToken,
  blindTokens,
  dateiEntschluesseln,
  dateischluesselErzeugen,
  dateiVerschluesseln,
  DATEI_STUECK,
  epochenschluessel,
  fingerabdruck,
  geraetecode,
  klartextGroesse,
  kontoAusGeheimnis,
  kontoErzeugen,
  kontoGeheimnis,
  nachrichtAad,
  oeffentlich,
  pruefen,
  sicherheitsnummer,
  sicherungEntschluesseln,
  sicherungVerschluesseln,
  signieren,
  textEntschluesseln,
  textVerschluesseln,
  verpacken,
  wiederherstellungsschluesselErzeugen,
  wiederherstellungsschluesselLesen,
  zufall,
} from './krypto.js';

describe('Kontoschlüssel', () => {
  it('überlebt Export und Import, verpacken und auspacken', async () => {
    const konto = await kontoErzeugen();
    const pub = await oeffentlich(konto);
    const wieder = await kontoAusGeheimnis(await kontoGeheimnis(konto));
    expect(await oeffentlich(wieder)).toEqual(pub);
    const geheim = zufall(32);
    const verpackt = await verpacken(pub.ecdhPublic, geheim, 'chat');
    expect(await auspacken(wieder.ecdh.privateKey, verpackt, 'chat')).toEqual(geheim);
  });

  it('lehnt einen falschen Zweck und einen fremden Schlüssel ab', async () => {
    const a = await kontoErzeugen();
    const b = await kontoErzeugen();
    const verpackt = await verpacken((await oeffentlich(a)).ecdhPublic, zufall(32), 'chat');
    await expect(auspacken(a.ecdh.privateKey, verpackt, 'datei')).rejects.toThrow();
    await expect(auspacken(b.ecdh.privateKey, verpackt, 'chat')).rejects.toThrow();
  });

  it('unterschreibt und prüft', async () => {
    const a = await kontoErzeugen();
    const pub = await oeffentlich(a);
    const sig = await signieren(a.ecdsa.privateKey, 'hallo');
    expect(await pruefen(pub.ecdsaPublic, 'hallo', sig)).toBe(true);
    expect(await pruefen(pub.ecdsaPublic, 'hallo!', sig)).toBe(false);
  });

  it('Fingerabdruck und Sicherheitsnummer sind auf beiden Seiten gleich', async () => {
    const a = await fingerabdruck(await oeffentlich(await kontoErzeugen()));
    const b = await fingerabdruck(await oeffentlich(await kontoErzeugen()));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    const x = await sicherheitsnummer(a, b);
    const y = await sicherheitsnummer(b, a);
    expect(x).toEqual(y);
    expect(x.ziffern).toHaveLength(12);
    expect(x.ziffern.every((z) => /^\d{5}$/.test(z))).toBe(true);
    expect(x.emojis).toHaveLength(8);
    expect(await geraetecode('abc')).toMatch(/^\d{4} \d{4} \d{4}$/);
    expect(await geraetecode('abc')).toBe(await geraetecode('abc'));
    expect(await geraetecode('abc')).not.toBe(await geraetecode('abd'));
  });
});

describe('Wiederherstellungsschlüssel', () => {
  it('lässt sich abtippen und schützt die Sicherung', async () => {
    const text = await wiederherstellungsschluesselErzeugen();
    expect(text).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
    const roh = await wiederherstellungsschluesselLesen(text.toLowerCase().replace(/-/g, ' '));
    expect(roh).not.toBeNull();
    const geheim = await kontoGeheimnis(await kontoErzeugen());
    const sicherung = await sicherungVerschluesseln(geheim, roh!);
    expect(await sicherungEntschluesseln(sicherung, roh!)).toEqual(geheim);
    // Ein Tippfehler fällt an den Prüfbytes auf.
    const falsch = (text[0] === 'A' ? 'B' : 'A') + text.slice(1);
    expect(await wiederherstellungsschluesselLesen(falsch)).toBeNull();
    expect(await wiederherstellungsschluesselLesen('zu-kurz')).toBeNull();
  });
});

describe('Nachrichten und Suche', () => {
  it('bindet den Geheimtext an Chat, Epoche und Absender', async () => {
    const e = await epochenschluessel(zufall(32));
    const aad = nachrichtAad('chat', 1, 'anna');
    const paket = await textVerschluesseln(e.nachricht, { body: 'Wir gehen um acht' }, aad);
    expect(paket).not.toContain('gehen');
    expect(await textEntschluesseln(e.nachricht, paket, aad)).toEqual({
      body: 'Wir gehen um acht',
    });
    await expect(
      textEntschluesseln(e.nachricht, paket, nachrichtAad('chat', 1, 'bert')),
    ).rejects.toThrow();
  });

  it('der blinde Index findet Wortteile wie der Klartext', async () => {
    const e = await epochenschluessel(zufall(32));
    const andere = await epochenschluessel(zufall(32));
    const gespeichert = new Set(await blindTokens(e.suche, suchToken('Wir gehen geheim aus')));
    for (const [frage, punkte] of [
      ['geh', 2],
      ['gehen', 3],
      ['ehe', 1],
      ['ge', 2],
    ] as const) {
      const anfrage = suchAnfrage(frage);
      // Was der Server prüft: alle Pflicht-Hashes da, Punkte aus w/p.
      const begriff = anfrage[0];
      const pflicht = await blindTokens(e.suche, begriff.pflicht);
      expect(pflicht.every((t) => gespeichert.has(t))).toBe(true);
      const w = await blindToken(e.suche, `w:${begriff.wort}`);
      const p = await blindToken(e.suche, `p:${begriff.wort}`);
      const blind = gespeichert.has(w) ? 3 : gespeichert.has(p) ? 2 : 1;
      expect(blind).toBe(punkte);
      expect(relevanzAusToken(suchToken('Wir gehen geheim aus'), anfrage)).toBe(punkte);
    }
    // Mit dem Schlüssel eines anderen Chats passt nichts.
    const fremd = await blindTokens(andere.suche, suchAnfrage('geh')[0].pflicht);
    expect(fremd.some((t) => gespeichert.has(t))).toBe(false);
  });
});

describe('Dateien', () => {
  it('verschlüsselt stückweise und rechnet die Größe zurück', async () => {
    const { schluessel } = await dateischluesselErzeugen();
    const inhalt = new Uint8Array(DATEI_STUECK * 2 + 1000);
    for (let i = 0; i < inhalt.length; i += 1) inhalt[i] = i % 251;
    const geheim = await dateiVerschluesseln(schluessel, new Blob([inhalt]));
    expect(klartextGroesse(geheim.size)).toBe(inhalt.length);
    const klar = await dateiEntschluesseln(schluessel, geheim, 'image/png');
    expect(klar.type).toBe('image/png');
    const zurueck = new Uint8Array(await klar.arrayBuffer());
    expect(zurueck.length).toBe(inhalt.length);
    expect(zurueck.every((b, i) => b === inhalt[i])).toBe(true);
    // Vertauschte Stücke fallen auf.
    const gross = DATEI_STUECK + 28;
    const vertauscht = new Blob([
      geheim.slice(gross, 2 * gross),
      geheim.slice(0, gross),
      geheim.slice(2 * gross),
    ]);
    await expect(dateiEntschluesseln(schluessel, vertauscht)).rejects.toThrow();
  });

  it('leere Datei geht auch', async () => {
    const { schluessel } = await dateischluesselErzeugen();
    const geheim = await dateiVerschluesseln(schluessel, new Blob([]));
    expect((await dateiEntschluesseln(schluessel, geheim)).size).toBe(0);
  });
});
