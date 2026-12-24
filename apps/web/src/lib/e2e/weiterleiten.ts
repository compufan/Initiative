import type {
  AttachmentDto,
  ClientMessageMetadata,
  MessageDto,
  StickerDto,
} from '@initiative/shared';
import { api, ApiError, API_BASE } from '../api.js';
import type { OutboxAttachment } from '../db.js';
import { useChat, type Draft } from '../../state/chat.js';
import { standLaden } from './chats.js';
import { istVerschluesselterAnhang, type E2eDatei } from './dateien.js';
import { dateiEntschluesseln, dateischluessel, unb64 } from './krypto.js';
import { tr } from '../sprache.js';

interface Eingabe {
  conversationIds: string[];
  herkunft: boolean;
  clientId: string;
}

/**
 * Weiterleiten mit Verschlüsselung. Der Server kopiert nur von Klartext- in
 * Klartext-Chats: Verschlüsseltes kann er weder lesen noch neu
 * verschlüsseln, und eine Kopie in einen verschlüsselten Chat läge dort im
 * Klartext – beides lehnt er ab (`409 e2e_weiterleiten`, ohne etwas
 * anzulegen). Dann schickt das Gerät die Nachricht neu, genau wie beim
 * frischen Senden: Text und GIF über `api.messages.send` (verschlüsselt sie
 * im Ziel), Sticker und Anhänge über die Outbox – die Dateien werden dafür
 * geladen (verschlüsselte entschlüsselt) und im Ziel neu hochgeladen,
 * dort verschlüsselt, wenn der Chat es ist. Klartext-Ziele eines
 * Klartext-Originals kopiert weiter der Server.
 */
export async function weiterleitenMitE2e(
  nachricht: MessageDto,
  eingabe: Eingabe,
): Promise<{ items: MessageDto[] }> {
  try {
    return await api.messages.weiterleiten(nachricht.id, eingabe);
  } catch (fehler) {
    if (!istE2eWeiterleiten(fehler)) throw fehler;
  }
  const verschluesselt = new Map<string, boolean>();
  for (const ziel of eingabe.conversationIds) {
    verschluesselt.set(ziel, (await standLaden(ziel)).an);
  }
  const items: MessageDto[] = [];
  let neu = eingabe.conversationIds;
  if (!roheMeta(nachricht).e2e) {
    const klar = neu.filter((ziel) => !verschluesselt.get(ziel));
    if (klar.length > 0) {
      try {
        items.push(
          ...(await api.messages.weiterleiten(nachricht.id, { ...eingabe, conversationIds: klar }))
            .items,
        );
        neu = neu.filter((ziel) => verschluesselt.get(ziel));
      } catch (fehler) {
        // Gerade verschlüsselt worden: dann eben auch dorthin neu.
        if (!istE2eWeiterleiten(fehler)) throw fehler;
      }
    }
  }
  if (neu.length === 0) return { items };
  const inhalt = await neuerInhalt(
    nachricht,
    neu.some((ziel) => verschluesselt.get(ziel)),
  );
  for (const [i, ziel] of eingabe.conversationIds.entries()) {
    if (!neu.includes(ziel)) continue;
    const entwurf = inhalt(verschluesselt.get(ziel) === true);
    if ('outbox' in entwurf) {
      await useChat.getState().sendMessage(ziel, entwurf.outbox);
    } else {
      items.push(
        await api.messages.send(ziel, {
          ...entwurf.direkt,
          clientId: `${eingabe.clientId.slice(0, 30)}${i}`,
        }),
      );
    }
  }
  return { items };
}

/** Auch, was nur das Gerät kennt (`e2e`, entschlüsselte `e2eDateien`). */
function roheMeta(nachricht: MessageDto): Record<string, unknown> {
  return (nachricht.metadata ?? {}) as Record<string, unknown>;
}

function istE2eWeiterleiten(fehler: unknown): boolean {
  return fehler instanceof ApiError && fehler.code === 'e2e_weiterleiten';
}

type Entwurf = { direkt: Record<string, unknown> } | { outbox: Draft };

/**
 * Was je Ziel neu gesendet wird – `verschluesselt`: das Ziel ist es. Die
 * Dateien werden EINMAL geladen und für alle Ziele verwendet.
 */
async function neuerInhalt(
  nachricht: MessageDto,
  irgendwoVerschluesselt: boolean,
): Promise<(verschluesselt: boolean) => Entwurf> {
  const meta = roheMeta(nachricht);
  if (nachricht.type === 'sticker') {
    const sticker = (nachricht.sticker ?? meta.sticker) as StickerDto | undefined;
    if (!sticker?.id) throw new Error(tr('Dieser Sticker lässt sich nicht weiterleiten.'));
    const { url: _url, tonUrl: _ton, tonDauerMs: _dauer, ...angaben } = sticker;
    // Das Bild braucht es nur für ein verschlüsseltes Ziel.
    const bild = irgendwoVerschluesselt ? await stickerBildLaden(nachricht, sticker) : null;
    return (verschluesselt) =>
      verschluesselt && bild
        ? {
            outbox: {
              type: 'sticker',
              // Wie frisch gewählt (`StickerPickerSheet`): Angaben in den
              // Geheimtext, das Bild als verschlüsselte Datei.
              metadata: { sticker: angaben } as unknown as ClientMessageMetadata,
              attachments: [{ ...bild }],
            },
          }
        : { direkt: { type: 'sticker', metadata: { stickerId: sticker.id } } };
  }
  if (nachricht.type === 'gif' && meta.gif) {
    const gif = meta.gif;
    return () => ({ direkt: { type: 'gif', metadata: { gif } } });
  }
  const anhaenge: OutboxAttachment[] = [];
  for (const anhang of nachricht.attachments ?? []) {
    anhaenge.push(await alsOutboxAnhang(anhang, meta.e2eDateien));
  }
  const body = nachricht.body ?? null;
  const modul = meta.module && typeof meta.module === 'object' ? { module: meta.module } : null;
  if (anhaenge.length === 0) {
    if (!body) throw new Error(tr('Diese Nachricht lässt sich nicht weiterleiten.'));
    return () => ({
      direkt: { type: nachricht.type, body, ...(modul ? { metadata: modul } : {}) },
    });
  }
  return () => ({
    outbox: {
      type: nachricht.type,
      body,
      ...(modul ? { metadata: modul as ClientMessageMetadata } : {}),
      attachments: anhaenge.map((a) => ({ ...a })),
    },
  });
}

async function stickerBildLaden(
  nachricht: MessageDto,
  sticker: StickerDto,
): Promise<OutboxAttachment> {
  // Aus einem verschlüsselten Chat: das Bild ist der verschlüsselte Anhang.
  const anhang = nachricht.attachments?.[0];
  const blob =
    roheMeta(nachricht).e2e && anhang
      ? await anhangKlartext(anhang, roheMeta(nachricht).e2eDateien)
      : await holen(sticker.url);
  return {
    kind: 'image',
    mime: blob.type || 'image/webp',
    fileName: 'sticker',
    blob,
    width: sticker.width,
    height: sticker.height,
  };
}

async function alsOutboxAnhang(anhang: AttachmentDto, dateien: unknown): Promise<OutboxAttachment> {
  if (anhang.status !== 'ready')
    throw new Error(tr('Die Datei ist noch nicht fertig hochgeladen.'));
  const blob = await anhangKlartext(anhang, dateien);
  return {
    kind: anhang.kind as OutboxAttachment['kind'],
    mime: anhang.mime,
    fileName: anhang.fileName ?? 'datei',
    blob,
    ...(anhang.width != null ? { width: anhang.width } : {}),
    ...(anhang.height != null ? { height: anhang.height } : {}),
    ...(anhang.durationMs != null ? { durationMs: anhang.durationMs } : {}),
    ...(anhang.waveform ? { waveform: anhang.waveform } : {}),
    ...(anhang.previewDataUrl ? { previewDataUrl: anhang.previewDataUrl } : {}),
  };
}

/**
 * Die Klartext-Bytes eines Anhangs. Ein verschlüsselter wird mit seinem
 * Schlüssel aus dem Geheimtext (`e2eDateien`) entschlüsselt. Fehlt der
 * (unbestätigter Absender, Schlüssel verloren), geht es nicht – sonst reiste
 * Geheimtext als vermeintliche Datei weiter.
 */
export async function anhangKlartext(anhang: AttachmentDto, dateien: unknown): Promise<Blob> {
  const geoeffnet = (anhang as AttachmentDto & { e2eVerschluesselt?: boolean }).e2eVerschluesselt;
  if (!geoeffnet) {
    if (istVerschluesselterAnhang(anhang as unknown)) {
      throw new Error(tr('Diese Datei lässt sich hier nicht entschlüsseln.'));
    }
    return holen(anhang.url);
  }
  const datei = Array.isArray(dateien)
    ? (dateien as E2eDatei[]).find((d) => d?.id === anhang.id)
    : undefined;
  if (!datei) throw new Error(tr('Diese Datei lässt sich hier nicht entschlüsseln.'));
  // Schon auf der Seite entschlüsselt.
  if (anhang.url.startsWith('blob:')) return (await fetch(anhang.url)).blob();
  const quelle = anhang.url.startsWith('/e2e-medien/')
    ? new URLSearchParams(anhang.url.split('?')[1]).get('q')
    : anhang.url;
  if (!quelle) throw new Error(tr('Diese Datei lässt sich hier nicht entschlüsseln.'));
  const geheim = await holen(quelle);
  return dateiEntschluesseln(await dateischluessel(unb64(datei.k)), geheim, datei.mime);
}

/** Wie `mediaSrc`: Adressen der API sind relativ zu ihr. */
async function holen(url: string): Promise<Blob> {
  const absolut =
    /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//') ? url : `${API_BASE}${url}`;
  const antwort = await fetch(absolut, { credentials: 'include' });
  if (!antwort.ok) throw new Error(tr('Die Datei konnte nicht geladen werden.'));
  return antwort.blob();
}
