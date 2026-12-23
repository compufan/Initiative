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
