/** Reine Hilfen für abonnierte Kalender – ohne React, damit sie testbar bleiben. */
import type { AboTerminDto } from './kalenderAboApi.js';
import { tr } from '../../lib/sprache.js';

function pad(wert: number): string {
  return String(wert).padStart(2, '0');
}

/** Wie `dayKey` im Kalender: JJJJ-MM-TT in der Zeit dieses Geräts. */
function tagSchluessel(datum: Date): string {
  return `${datum.getFullYear()}-${pad(datum.getMonth() + 1)}-${pad(datum.getDate())}`;
}

/** Der Tag nach JJJJ-MM-TT (rein im Kalender, ohne Zeitzonen). */
function naechsterTag(tag: string): string {
  const [j, m, t] = tag.split('-').map(Number) as [number, number, number];
  const d = new Date(Date.UTC(j, m - 1, t + 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Höchstens so viele Tage zeigt ein langer Termin (Schulferien: sechs Wochen). */
const TAGE_MAX = 62;

/**
 * Die Tage, an denen ein abonnierter Termin im Kalender steht. Ganztägige
 * nach den Tagen des Anbieters (Feiertag bleibt Feiertag, auch auf Reisen),
 * andere nach der Uhr dieses Geräts; ein Ende um Mitternacht zählt zum Vortag.
 */
export function aboTage(t: AboTerminDto): string[] {
  const tage: string[] = [];
  if (t.ganztags && t.tag) {
    const bis = t.bisTag && t.bisTag > t.tag ? t.bisTag : naechsterTag(t.tag);
    for (let tag = t.tag; tag < bis && tage.length < TAGE_MAX; tag = naechsterTag(tag)) {
      tage.push(tag);
    }
    return tage;
  }
  const beginn = new Date(t.beginn);
  const endeMs = Math.max(new Date(t.ende).getTime(), beginn.getTime());
  const erster = new Date(beginn.getFullYear(), beginn.getMonth(), beginn.getDate());
  let letzter = new Date(endeMs);
  letzter = new Date(letzter.getFullYear(), letzter.getMonth(), letzter.getDate());
  if (letzter.getTime() === endeMs && letzter.getTime() > erster.getTime()) {
    letzter.setDate(letzter.getDate() - 1);
  }
  for (
    const tag = new Date(erster);
    tag.getTime() <= letzter.getTime() && tage.length < TAGE_MAX;
    tag.setDate(tag.getDate() + 1)
  ) {
    tage.push(tagSchluessel(tag));
  }
  return tage;
}

/** Tag → abonnierte Termine (ganztägige zuerst, dann nach Beginn). */
export function aboNachTag(termine: readonly AboTerminDto[]): Map<string, AboTerminDto[]> {
  const karte = new Map<string, AboTerminDto[]>();
  for (const t of termine) {
    for (const tag of aboTage(t)) {
      const liste = karte.get(tag);
      if (liste) liste.push(t);
      else karte.set(tag, [t]);
    }
  }
  for (const liste of karte.values()) {
    liste.sort(
      (a, b) => Number(b.ganztags) - Number(a.ganztags) || a.beginn.localeCompare(b.beginn),
    );
  }
  return karte;
}

/** Ein Schlüssel je Vorkommen (Serien haben eine UID für alle). */
export function aboTerminSchluessel(t: Pick<AboTerminDto, 'aboId' | 'uid' | 'beginn'>): string {
  return `${t.aboId}|${t.uid}|${t.beginn}`;
}

/**
 * Prüft eine eingegebene Adresse vorab: eine Web-Adresse oder webcal (wird zu
 * https). `null` heisst: passt. Den Rest – nur https, keine internen Netze,
 * Umleitungen – entscheidet der Server und sagt es mit derselben Meldung.
 */
export function adresseFehler(roh: string): string | null {
  const text = roh.trim();
  if (!text) return tr('Bitte die Adresse des Kalenders eintragen');
  let url: URL;
  try {
    url = new URL(text.replace(/^webcals?:\/\//i, 'https://'));
  } catch {
    return tr('Das ist keine gültige Adresse');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return tr('Nur https- oder webcal-Adressen');
  }
  if (url.username || url.password) return tr('Diese Adresse ist nicht erlaubt');
  return null;
}

/** Wann zuletzt geholt – „vor 3 Std.“ statt eines Zeitstempels. */
export function abgerufenText(wann: string | null, jetzt = new Date()): string {
  if (!wann) return tr('noch nicht abgerufen');
  const minuten = Math.max(0, Math.round((jetzt.getTime() - new Date(wann).getTime()) / 60_000));
  if (minuten < 1) return tr('gerade abgerufen');
  if (minuten < 60) return tr('vor {minuten} Min. abgerufen', { minuten });
  const stunden = Math.round(minuten / 60);
  if (stunden < 48) return tr('vor {stunden} Std. abgerufen', { stunden });
  return tr('vor {stunden} Tagen abgerufen', { stunden: Math.round(stunden / 24) });
}
