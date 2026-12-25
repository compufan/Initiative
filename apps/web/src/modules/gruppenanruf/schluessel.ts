import { auspacken, pruefen, signieren, verpacken } from '../../lib/e2e/krypto.js';

/**
 * Der Medienschlüssel eines verschlüsselten Gruppenanrufs.
 *
 * Abgeleitet auf dem Gerät aus dem Epochenschlüssel des Chats (den nur
 * Mitglieder haben) und der Kennung des Anrufs: HKDF-SHA-256, eigener Zweck
 * (`initiative-e2e/gruppenanruf`), damit der Schlüssel zu nichts anderem
 * passt als zu genau diesem Anruf. LiveKit bekommt ihn als Rohmaterial und
 * verschlüsselt damit jedes Bild und jeden Ton-Rahmen im Browser
 * (Insertable Streams) – der Medienserver sieht nur Rauschen.
 */
const ZWECK = 'initiative-e2e/gruppenanruf';

export async function medienSchluessel(
  epochenRoh: Uint8Array,
  anrufId: string,
): Promise<ArrayBuffer> {
  const subtle = globalThis.crypto.subtle;
  const material = await subtle.importKey('raw', new Uint8Array(epochenRoh), 'HKDF', false, [
    'deriveBits',
  ]);
  return subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(anrufId),
      info: new TextEncoder().encode(ZWECK),
    },
    material,
    256,
  );
}

/* ---------- Text im Anruf (Untertitel, Protokoll) ----------------------------- */

/** Ein eigener Schlüssel für Text, abgeleitet aus dem Medienschlüssel des Anrufs. */
export async function datenSchluessel(medien: ArrayBuffer): Promise<CryptoKey> {
  const { subtle } = globalThis.crypto;
  const material = await subtle.importKey('raw', medien, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: new TextEncoder().encode('initiative-e2e/mitschrift'),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Aufbau: 1 Byte Platz im Schlüsselring, 12 Bytes IV, AES-GCM. */
export async function versiegeln(
  schluessel: CryptoKey,
  platz: number,
  klar: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const zu = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, schluessel, klar);
  const aus = new Uint8Array(13 + zu.byteLength);
  aus[0] = platz;
  aus.set(iv, 1);
  aus.set(new Uint8Array(zu), 13);
  return aus;
}

/** `null`: nicht mit einem Schlüssel dieses Anrufs versiegelt oder verändert. */
export async function entsiegeln(
  schluessel: ReadonlyMap<number, CryptoKey>,
  daten: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const mit = schluessel.get(daten[0]);
  if (!mit || daten.length < 13 + 16) return null;
  try {
    return new Uint8Array(
      await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: daten.slice(1, 13) },
        mit,
        daten.slice(13),
      ),
    );
  } catch {
    return null;
  }
}

/* ---------- Eigener Schlüssel eines Anrufs mit Gästen ------------------------ */

/*
 * Kommt jemand dazu, der nicht im Chat ist, darf er den Schlüssel des Chats
 * nicht bekommen – damit läse er jede Nachricht. Das einladende Gerät würfelt
 * deshalb 32 Bytes nur für diesen Anruf und verpackt sie für jede Person mit
 * deren öffentlichem Schlüssel; der Server legt nur die Päckchen ab. Die
 * Unterschrift bindet jedes Päckchen an Anruf, Empfänger und Absender: Der
 * Server kann keinen eigenen Schlüssel unterschieben.
 */
const VERPACK_ZWECK = 'anruf';

export interface Paeckchen {
  userId: string;
  verpackt: string;
  signatur: string;
}

export function anrufVerteilText(anrufId: string, userId: string, verpackt: string): string {
  return `initiative-e2e/anruf|${anrufId}|${userId}|${verpackt}`;
}

export async function anrufSchluesselVerpacken(
  roh: Uint8Array,
  anrufId: string,
  empfaenger: { userId: string; ecdhPublic: string }[],
  meinSignaturSchluessel: CryptoKey,
): Promise<Paeckchen[]> {
  return Promise.all(
    empfaenger.map(async ({ userId, ecdhPublic }) => {
      const verpackt = await verpacken(ecdhPublic, roh, VERPACK_ZWECK);
      return {
        userId,
        verpackt,
        signatur: await signieren(
          meinSignaturSchluessel,
          anrufVerteilText(anrufId, userId, verpackt),
        ),
      };
    }),
  );
}

/** `null`: Die Unterschrift passt nicht oder das Päckchen ist nicht für mich. */
export async function anrufSchluesselAuspacken(
  paeckchen: Paeckchen,
  anrufId: string,
  absenderEcdsaPublic: string,
  meinEcdhPrivat: CryptoKey,
): Promise<Uint8Array | null> {
  const text = anrufVerteilText(anrufId, paeckchen.userId, paeckchen.verpackt);
  if (!(await pruefen(absenderEcdsaPublic, text, paeckchen.signatur))) return null;
  try {
    const roh = await auspacken(meinEcdhPrivat, paeckchen.verpackt, VERPACK_ZWECK);
    return roh.length === 32 ? roh : null;
  } catch {
    return null;
  }
}
