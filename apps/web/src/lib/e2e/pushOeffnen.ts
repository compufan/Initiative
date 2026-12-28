/**
 * Mitteilungen aus verschlüsselten Chats im Service Worker öffnen.
 *
 * Der Server schickt statt des Textes `e2e1:<Epoche>:<Absender>:<Geheimtext>`
 * (`services::verschluesselung::push_vorschau`). Der Service Worker liest den
 * Chat-Schlüssel aus dem Schlüsselbund des Geräts und zeigt den Text – ohne
 * Netz, ohne dass der Push-Dienst je Klartext gesehen hat. Fehlt der
 * Schlüssel: „🔒 Neue Nachricht“.
 *
 * Seit Stufe 6 hängen Kennung, Unterschrift und Bot an
 * (`…:<Geheimtext>:<Kennung>:<Unterschrift>:<Bot>`). Den Signaturschlüssel
 * des Absenders hat die App beim Prüfen im Schlüsselbund abgelegt
 * (`absender:<Kennung>`, siehe `absender.ts`). Passt die Unterschrift nicht –
 * oder fehlt sie, obwohl der Absender längst unterschreibt –, steht
 * „⚠️ Absender nicht bestätigt“ vor dem Text. Ist kein Schlüssel abgelegt,
 * bleibt es beim Text.
 *
 * Bewusst nur `krypto` und `schluesselbund` – der Service Worker soll nichts
 * von der App laden.
 */
import {
  absenderText,
  dateiEntschluesseln,
  dateischluessel,
  epochenschluessel,
  gueltigeKennung,
  nachrichtAad,
  pruefenSchnell,
  textEntschluesseln,
} from './krypto.js';
import { geheimLesen, lesen } from './schluesselbund.js';
import { tr } from '../sprache.js';

export const PUSH_GESPERRT = tr('🔒 Neue Nachricht');
export const PUSH_WARNUNG = tr('⚠️ Absender nicht bestätigt: ');

/**
 * Die wenigen Texte, die der Service Worker selbst zeigt. Er lädt kein
 * Wörterbuch; die Sprache steht in der Nutzlast (`PushPayload.sprache`).
 */
export const PUSH_ENGLISCH: Record<string, string> = {
  '🔒 Neue Nachricht': '🔒 New message',
  'Neue Nachricht': 'New message',
  '⚠️ Absender nicht bestätigt: ': '⚠️ Sender not confirmed: ',
  '{vorsatz}📎 Datei': '{vorsatz}📎 File',
  // Knöpfe einer Klingel-Mitteilung (`sw.ts`).
  Annehmen: 'Accept',
  Ablehnen: 'Decline',
};

/** Passt die Unterschrift einer Mitteilung? `null`: nicht zu sagen (kein Schlüssel abgelegt). */
export async function pushAbsenderEcht(t: {
  conversationId: string;
  epoche: number;
  sender: string;
  c: string;
  i?: string;
  s?: string;
  bot?: string;
}): Promise<boolean | null> {
  const wer = t.bot || t.sender;
  if (!wer) return null;
  const bekannt = await lesen<{ schluessel: string[]; signiertSeit: string | null }>(
    `absender:${wer}`,
  ).catch(() => undefined);
  if (!bekannt || bekannt.schluessel.length === 0) return null;
  if (!t.s) return bekannt.signiertSeit ? false : null;
  if (!gueltigeKennung(t.i)) return false;
  const text = absenderText({
    conversationId: t.conversationId,
    epoche: t.epoche,
    senderId: t.sender || null,
    botId: t.bot || null,
    i: t.i,
    c: t.c,
  });
  for (const k of bekannt.schluessel) {
    if (await pruefenSchnell(k, text, t.s)) return true;
  }
  return false;
}

export async function pushText(
  body: string,
  conversationId: string | undefined,
  /** Mit Instanzen: deren Schlüsselbund (`bundFuer`). */
  bund?: string,
): Promise<string> {
  if (!body.startsWith('e2e1:')) return body;
  try {
    const [, epoche, sender, c, i, sig, bot] = body.split(':');
    if (!conversationId || !c) return tr('🔒 Neue Nachricht');
    const roh = await geheimLesen(`epoche:${conversationId}:${Number(epoche)}`, bund);
    if (!roh) return tr('🔒 Neue Nachricht');
    const s = await epochenschluessel(roh);
    const inhalt = await textEntschluesseln<{
      body?: string | null;
      meta?: Record<string, unknown>;
    }>(s.nachricht, c, nachrichtAad(conversationId, Number(epoche), sender));
    const echt = await pushAbsenderEcht({
      conversationId,
      epoche: Number(epoche),
      sender: sender ?? '',
      c,
      i,
      s: sig,
      bot,
    }).catch(() => null);
    const vorsatz = echt === false ? tr('⚠️ Absender nicht bestätigt: ') : '';
    const text = inhalt.body?.trim();
    if (!text)
      return inhalt.meta?.e2eDateien
        ? tr('{vorsatz}📎 Datei', { vorsatz })
        : tr('🔒 Neue Nachricht');
    // Ohne Formatierungszeichen, gekürzt wie beim Server.
    const glatt = text.replace(/\|\|[^|]*\|\|/g, '▒▒▒').replace(/[*_~`]/g, '');
    return vorsatz + (glatt.length > 140 ? `${glatt.slice(0, 139)}…` : glatt);
  } catch {
    return tr('🔒 Neue Nachricht');
  }
}

/**
 * Darf eine entschlüsselte Datei dieses Typs im Ursprung der App dargestellt
 * werden? Dieselbe Positivliste wie beim Server (`darf_angezeigt_werden` in
 * `modules/media.rs`): Der Typ steht im Geheimtext und kommt damit vom
 * Absender – ein `text/html` oder `image/svg+xml` liefe sonst als Dokument
 * mit Skript unter der Adresse der App (`/e2e-medien/…`, `blob:`).
 */
export function e2eAnzeigbar(typ: string): boolean {
  const basis = (typ.split(';')[0] ?? '').trim().toLowerCase();
  return (
    [
      'image/jpeg',
      'image/pjpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'image/avif',
      'image/heic',
      'image/heif',
      'application/pdf',
    ].includes(basis) ||
    basis.startsWith('video/') ||
    basis.startsWith('audio/')
  );
}

/**
 * Kopfzeilen für eine entschlüsselte Datei aus dem Service Worker – wie der
 * Server sie für Klartext setzt: `nosniff`, die `sandbox`-CSP (außer PDF) und
 * „herunterladen statt darstellen“ für alles außerhalb der Positivliste.
 */
export function e2eKopfzeilen(typ: string, groesse: number): Headers {
  const koepfe = new Headers({
    'content-type': typ,
    'content-length': String(groesse),
    'x-content-type-options': 'nosniff',
  });
  if (!typ.toLowerCase().startsWith('application/pdf')) {
    koepfe.set(
      'content-security-policy',
      "default-src 'none'; sandbox; base-uri 'none'; form-action 'none'",
    );
  }
  if (!e2eAnzeigbar(typ)) koepfe.set('content-disposition', 'attachment');
  return koepfe;
}

/** Im Service Worker: Geheimtext einer Datei → Datei. `null` ohne Schlüssel. */
export async function e2eMedienOeffnen(
  id: string,
  geheim: Blob,
  typ: string,
  bund?: string,
): Promise<Blob | null> {
  const roh = await geheimLesen(`datei:${id}`, bund);
  if (!roh) return null;
  return dateiEntschluesseln(await dateischluessel(roh), geheim, typ);
}
