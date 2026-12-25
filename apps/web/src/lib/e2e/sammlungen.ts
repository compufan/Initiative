/**
 * Verschlüsselte Sammlungen auf dem Gerät – wie Chats (`chats.ts`), nur mit
 * dem Kreis „alle mit Zugriff“ statt „Mitglieder“.
 *
 *  * Einschalten (Besitzer): Epoche 1 würfeln, für alle mit Zugriff und
 *    Schlüsseln verpacken und unterschreiben. Der Server markiert alle
 *    Klartext-Dateien darin als „soll verschlüsselt werden“; das erledigt
 *    der Hintergrund (`dateiTausch.ts`).
 *  * Verliert jemand den Zugriff, braucht die Sammlung eine neue Epoche
 *    (`neuNoetig`) – das nächste Gerät, das eine Datei hineinlegt, legt sie an.
 *  * Neue Leute bekommen alle Epochen nachgereicht (`fehlend`).
 *
 * Mit dem Schlüssel einer Epoche werden die Dateischlüssel verschlüsselt
 * (`datei`) und die Dateinamen blind indexiert (`suche`).
 */
import { ApiError } from '../api.js';
import { e2eApi, type KontoDto, type SammlungE2eDto } from './api.js';
import { empfaengerPruefen, kontaktPruefen, kontoschluessel } from './konto.js';
import {
  auspacken,
  epochenschluessel,
  pruefen,
  signieren,
  verpacken,
  zufall,
  type Epochenschluessel,
} from './krypto.js';
import { geheimAblegen, geheimLesen } from './schluesselbund.js';
import { KeineSchluessel } from './chats.js';
import { istTresor, tresorSchluessel } from './tresorSpeicher.js';
import { tr } from '../sprache.js';

const staende = new Map<string, SammlungE2eDto>();
const schluessel = new Map<string, Promise<Epochenschluessel | null>>();
const ablage = (id: string, epoche: number) => `sammlung:${id}:${epoche}`;

/** Der Text, den der Verteiler eines Sammlungsschlüssels unterschreibt. */
export function sammlungVerteilText(
  collectionId: string,
  epoche: number,
  userId: string,
  verpackt: string,
): string {
  return `initiative-e2e/sammlung|${collectionId}|${epoche}|${userId}|${verpackt}`;
}

export function standImSpeicher(id: string): SammlungE2eDto | undefined {
  return staende.get(id);
}

export async function standLaden(id: string): Promise<SammlungE2eDto> {
  const stand = await e2eApi.sammlung(id);
  staende.set(id, stand);
  void nachreichen(id, stand).catch(() => undefined);
  return stand;
}

async function auspackenEins(
  id: string,
  p: {
    epoche: number;
    userId: string;
    verpackt: string;
    signatur: string;
    vonEcdsaPublic: string | null;
  },
): Promise<Epochenschluessel | null> {
  const lokal = await geheimLesen(ablage(id, p.epoche)).catch(() => undefined);
  if (lokal) return epochenschluessel(lokal);
  const konto = await kontoschluessel();
  if (!konto || !p.vonEcdsaPublic) return null;
  const echt = await pruefen(
    p.vonEcdsaPublic,
    sammlungVerteilText(id, p.epoche, p.userId, p.verpackt),
    p.signatur,
  );
  if (!echt) {
    console.warn('E2E: Unterschrift eines Sammlungsschlüssels passt nicht', id, p.epoche);
    return null;
  }
  try {
    const roh = await auspacken(konto.ecdh.privateKey, p.verpackt, 'sammlung');
    await geheimAblegen(ablage(id, p.epoche), roh);
    return epochenschluessel(roh);
  } catch {
    return null;
  }
}

/** Ein Päckchen aus `/e2e/sammlung-schluessel` öffnen (Suche, Dateien). */
export function schluesselAusPaeckchen(
  p: {
    collectionId: string;
    epoche: number;
    verpackt: string;
    vonUserId: string;
    signatur: string;
    vonEcdsaPublic: string | null;
  },
  meineId: string,
): Promise<Epochenschluessel | null> {
  // Der Tresor: nur aus dem Speicher, nie aus der Ablage (tresorSpeicher.ts).
  if (istTresor(p.collectionId)) return Promise.resolve(tresorSchluessel());
  const k = `${p.collectionId}:${p.epoche}`;
  let s = schluessel.get(k);
  if (!s) {
    s = auspackenEins(p.collectionId, { ...p, userId: meineId });
    schluessel.set(k, s);
    void s.then((r) => {
      if (!r) setTimeout(() => schluessel.delete(k), 5000);
    });
  }
  return s;
}

/** Der Schlüssel einer Epoche – aus Speicher, Ablage oder vom Server. */
export async function schluesselFuer(
  id: string,
  epoche: number,
): Promise<Epochenschluessel | null> {
  if (istTresor(id)) return tresorSchluessel();
  const k = `${id}:${epoche}`;
  const da = schluessel.get(k);
  if (da) {
    const s = await da;
    if (s) return s;
  }
  const lokal = await geheimLesen(ablage(id, epoche)).catch(() => undefined);
  if (lokal) {
    const s = epochenschluessel(lokal);
    schluessel.set(k, s);
    return s;
  }
  let stand = staende.get(id);
  if (!stand || !stand.schluessel.some((s) => s.epoche === epoche)) {
    stand = await standLaden(id).catch(() => undefined);
  }
  const p = stand?.schluessel.find((s) => s.epoche === epoche);
  if (!p) return null;
  const arbeit = auspackenEins(id, p);
  schluessel.set(k, arbeit);
  return arbeit;
}

async function epocheBauen(id: string, mitglieder: KontoDto[], nummer: number) {
  const konto = await kontoschluessel();
  if (!konto) throw new KeineSchluessel();
  await empfaengerPruefen(mitglieder);
  const roh = zufall(32);
  const liste = [];
  for (const m of mitglieder) {
    const verpackt = await verpacken(m.ecdhPublic, roh, 'sammlung');
    liste.push({
      userId: m.userId,
      verpackt,
      signatur: await signieren(
        konto.ecdsa.privateKey,
        sammlungVerteilText(id, nummer, m.userId, verpackt),
      ),
    });
  }
  return { roh, epoche: { epoche: nummer, schluessel: liste } };
}

async function epocheMerken(id: string, nummer: number, roh: Uint8Array) {
  await geheimAblegen(ablage(id, nummer), roh);
  schluessel.set(`${id}:${nummer}`, epochenschluessel(roh));
}

/** Sammlung verschlüsseln (Besitzer). */
export async function einschalten(id: string): Promise<SammlungE2eDto> {
  let stand = await e2eApi.sammlung(id);
  for (let versuch = 0; versuch < 3; versuch += 1) {
    const { roh, epoche } = await epocheBauen(id, stand.mitglieder, stand.epoche + 1);
    try {
      const neu = await e2eApi.sammlungEinschalten(id, epoche);
      await epocheMerken(id, epoche.epoche, roh);
      staende.set(id, neu);
      return neu;
    } catch (fehler) {
      if (!(fehler instanceof ApiError) || fehler.status !== 409) throw fehler;
      stand = await e2eApi.sammlung(id);
      if (stand.an) return stand;
    }
  }
  throw new Error(tr('Wer Zugriff hat, hat sich gerade geändert – bitte noch einmal'));
}

export async function ausschalten(id: string): Promise<SammlungE2eDto> {
  const stand = await e2eApi.sammlungAusschalten(id);
  staende.set(id, stand);
  return stand;
}

/**
 * Bereit zum Ablegen einer Datei: aktuelle Epoche samt Schlüssel, notfalls
 * eine neue angelegt. `null`: Die Sammlung ist nicht verschlüsselt.
 */
export async function fuerAblage(
  id: string,
): Promise<{ epoche: number; schluessel: Epochenschluessel } | null> {
  if (istTresor(id)) {
    // Eine Epoche, ein Kreis (die Besitzerin) – nie eine neue anlegen.
    const s = tresorSchluessel();
    if (!s) throw new Error(tr('Der Tresor ist gesperrt – entsperre ihn zuerst.'));
    return { epoche: 1, schluessel: s };
  }
  let stand = await standLaden(id);
  if (!stand.an) return null;
  for (let versuch = 0; versuch < 4; versuch += 1) {
    if (!stand.neuNoetig) {
      const s = await schluesselFuer(id, stand.epoche);
      if (s) return { epoche: stand.epoche, schluessel: s };
    }
    const nummer = stand.epoche + 1;
    const { roh, epoche } = await epocheBauen(id, stand.mitglieder, nummer);
    try {
      stand = await e2eApi.sammlungEpoche(id, epoche);
      staende.set(id, stand);
      await epocheMerken(id, nummer, roh);
    } catch (fehler) {
      if (!(fehler instanceof ApiError) || fehler.status !== 409) throw fehler;
      stand = await standLaden(id);
      if (!stand.an) return null;
    }
  }
  throw new Error(tr('Der Schlüssel dieser Sammlung ließ sich nicht erneuern'));
}

/** Päckchen für Leute mit neuem Zugriff nachreichen. */
async function nachreichen(id: string, stand: SammlungE2eDto): Promise<void> {
  if (stand.fehlend.length === 0 || istTresor(id)) return;
  const konto = await kontoschluessel();
  if (!konto) return;
  const liste = [];
  for (const f of stand.fehlend.slice(0, 100)) {
    const empfaenger = stand.mitglieder.find((m) => m.userId === f.userId);
    const lokal = await geheimLesen(ablage(id, f.epoche)).catch(() => undefined);
    if (!empfaenger || !lokal) continue;
    // Frühere Schlüssel nur an den bekannten Empfängerschlüssel (wie bei Dateien).
    if ((await kontaktPruefen(empfaenger)).gewechselt) continue;
    const verpackt = await verpacken(empfaenger.ecdhPublic, lokal, 'sammlung');
    liste.push({
      userId: f.userId,
      epoche: f.epoche,
      verpackt,
      signatur: await signieren(
        konto.ecdsa.privateKey,
        sammlungVerteilText(id, f.epoche, f.userId, verpackt),
      ),
    });
  }
  if (liste.length > 0) await e2eApi.sammlungNachreichen(id, liste).catch(() => undefined);
}

export function vergessen(): void {
  staende.clear();
  schluessel.clear();
}
