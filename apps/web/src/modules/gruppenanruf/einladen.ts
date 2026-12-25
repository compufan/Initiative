/**
 * Personen in ein Gespräch holen – samt Schlüssel, wenn es verschlüsselt ist.
 *
 * Gäste bekommen nie den Schlüssel des Chats: Beim ersten Dazuholen würfelt
 * dieses Gerät einen eigenen für den Anruf und verpackt ihn für alle, die
 * dabei sind oder im Chat sind, und für die Dazugeholten (`schluessel.ts`).
 * Hat jemand keine Verschlüsselung eingerichtet, wird er nicht dazugeholt –
 * unverschlüsselt geht es hier nicht weiter.
 */
import { uuidv7, type EinladbarDto, type EinladungErgebnisDto } from '@initiative/shared';
import { isE2EESupported } from 'livekit-client';
import { ApiError } from '../../lib/api.js';
import { tr } from '../../lib/sprache.js';
import { useSession } from '../../state/session.js';
import { gruppenanrufApi } from './api.js';
import { HINWEIS_E2EE_FEHLT } from './logik.js';
import {
  anrufSchluesselAuspacken,
  anrufSchluesselVerpacken,
  type Paeckchen,
} from './schluessel.js';

function ich(): string {
  return useSession.getState().user?.id ?? '';
}

async function meinKonto() {
  const { kontoschluessel } = await import('../../lib/e2e/konto.js');
  const konto = await kontoschluessel();
  if (!konto) {
    throw new Error(
      tr(
        'Auf diesem Gerät fehlt dein Schlüssel für verschlüsselte Chats. Einrichten: Profil → Einstellungen → Verschlüsselung.',
      ),
    );
  }
  return konto;
}

/** Den eigenen Schlüssel dieses Anrufs holen, auspacken und prüfen. */
export async function eigenenSchluesselHolen(anrufId: string): Promise<Uint8Array> {
  let paket: Awaited<ReturnType<typeof gruppenanrufApi.schluessel>>;
  try {
    paket = await gruppenanrufApi.schluessel(anrufId);
  } catch (fehler) {
    if (fehler instanceof ApiError && fehler.status === 404) {
      throw new Error(
        tr(
          'Dir fehlt der Schlüssel dieses verschlüsselten Anrufs. Lass dich von jemandem im Anruf dazuholen.',
        ),
      );
    }
    throw fehler;
  }
  const konto = await meinKonto();
  const { oeffentlich } = await import('../../lib/e2e/krypto.js');
  if (paket.von) {
    if (paket.von.userId === ich()) {
      // Von mir selbst verpackt: Es zählt der Schlüssel dieses Geräts.
      paket.von.ecdsaPublic = (await oeffentlich(konto)).ecdsaPublic;
    } else {
      const { empfaengerPruefen } = await import('../../lib/e2e/konto.js');
      await empfaengerPruefen([paket.von]);
    }
    const roh = await anrufSchluesselAuspacken(
      { userId: ich(), verpackt: paket.verpackt, signatur: paket.signatur },
      anrufId,
      paket.von.ecdsaPublic,
      konto.ecdh.privateKey,
    );
    if (roh) return roh;
  }
  throw new Error(
    tr('Der Schlüssel dieses Anrufs lässt sich nicht prüfen – der Anruf wird nicht aufgebaut.'),
  );
}

/** Wer nicht geht, mit klarem Grund. */
function gruendePruefen(personen: string[], liste: EinladbarDto[], verschluesselt: boolean): void {
  for (const id of personen) {
    const eintrag = liste.find((e) => e.userId === id);
    if (!eintrag) throw new Error(tr('Diese Person kannst du nicht dazuholen.'));
    if (eintrag.grund) throw new Error(`${eintrag.name}: ${eintrag.grund}`);
    if (verschluesselt && !eintrag.konto) {
      throw new Error(
        tr(
          '{name} hat noch keine Verschlüsselung eingerichtet und kann deshalb nicht in dieses verschlüsselte Gespräch.',
          { name: eintrag.name },
        ),
      );
    }
  }
}

/** Schlüsselpäckchen für `personen` (und beim ersten Mal für alle anderen). */
async function paeckchen(
  anrufId: string,
  conversationId: string,
  personen: string[],
  liste: EinladbarDto[],
  roh: Uint8Array,
  fuerAlle: boolean,
): Promise<Paeckchen[]> {
  const konto = await meinKonto();
  const { empfaengerPruefen } = await import('../../lib/e2e/konto.js');
  const { kontoGeprueft } = await import('../../lib/e2e/api.js');
  const { oeffentlich } = await import('../../lib/e2e/krypto.js');
  const andere = liste
    .filter((e) => personen.includes(e.userId))
    .flatMap((e) => (e.konto ? [e.konto] : []));
  if (fuerAlle) {
    const { standLaden } = await import('../../lib/e2e/chats.js');
    const stand = await standLaden(conversationId);
    andere.push(...stand.mitglieder.filter((m) => !personen.includes(m.userId)));
  }
  const empfaenger = (await Promise.all(andere.map((k) => kontoGeprueft(k)))).flatMap((k) =>
    k && k.userId !== ich() ? [k] : [],
  );
  await empfaengerPruefen(empfaenger);
  const alle: { userId: string; ecdhPublic: string }[] = [...empfaenger];
  if (fuerAlle) alle.push({ userId: ich(), ecdhPublic: (await oeffentlich(konto)).ecdhPublic });
  return anrufSchluesselVerpacken(roh, anrufId, alle, konto.ecdsa.privateKey);
}

/** In einen laufenden Anruf über den Medienserver. */
export async function dazuholen(
  anruf: {
    id: string;
    conversationId: string;
    verschluesselt: boolean;
    eigenerSchluessel: boolean;
  },
  personen: string[],
): Promise<EinladungErgebnisDto> {
  const { items } = await gruppenanrufApi.einladbar(personen);
  gruendePruefen(personen, items, anruf.verschluesselt);
  if (!anruf.verschluesselt) return gruppenanrufApi.einladen(anruf.id, { personen });
  const versuchen = async (neuer: boolean) => {
    const { zufall } = await import('../../lib/e2e/krypto.js');
    const roh = neuer ? zufall(32) : await eigenenSchluesselHolen(anruf.id);
    return gruppenanrufApi.einladen(anruf.id, {
      personen,
      neuerSchluessel: neuer,
      schluessel: await paeckchen(anruf.id, anruf.conversationId, personen, items, roh, neuer),
    });
  };
  try {
    return await versuchen(!anruf.eigenerSchluessel);
  } catch (fehler) {
    // Jemand anderes hat im selben Augenblick dazugeholt: dessen Schlüssel gilt.
    if (fehler instanceof ApiError && fehler.status === 409 && !anruf.eigenerSchluessel) {
      return versuchen(false);
    }
    throw fehler;
  }
}

/** Aus einem Anruf zu zweit eine Konferenz machen. Umgezogen wird danach (`umzug.ts`). */
export async function ausAnrufDazuholen(
  anrufId: string,
  conversationId: string,
  personen: string[],
): Promise<EinladungErgebnisDto> {
  const { standLaden } = await import('../../lib/e2e/chats.js');
  const verschluesselt = (await standLaden(conversationId)).an;
  if (verschluesselt && !isE2EESupported()) throw new Error(HINWEIS_E2EE_FEHLT);
  const { items } = await gruppenanrufApi.einladbar(personen);
  gruendePruefen(personen, items, verschluesselt);
  const konferenzId = uuidv7();
  if (!verschluesselt) return gruppenanrufApi.ausAnruf(anrufId, { konferenzId, personen });
  const { zufall } = await import('../../lib/e2e/krypto.js');
  return gruppenanrufApi.ausAnruf(anrufId, {
    konferenzId,
    personen,
    neuerSchluessel: true,
    schluessel: await paeckchen(konferenzId, conversationId, personen, items, zufall(32), true),
  });
}
