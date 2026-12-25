/**
 * „Erste Schritte“ – was ein neues Mitglied einmal einrichten sollte.
 *
 * Die Prüfung ist rein (keine Browser-Abfrage hier drin): Wer aufruft, sammelt
 * die Fakten ein ({@link FaktenEingabe}) – installiert?, Erlaubnis?, Abo?,
 * Profil? –, und diese Datei sagt, welcher Schritt erledigt ist. So lässt sich
 * jede Kombination ohne Browser prüfen.
 */
import type { SelfUserDto } from '@initiative/shared';
import { imSpeicher } from '../../lib/instanz.js';
import { tr } from '../../lib/sprache.js';

export type SchrittKey =
  | 'installieren'
  | 'mitteilungen'
  | 'profilbild'
  | 'spitzname'
  | 'email'
  | 'sicherheit'
  | 'gesicht'
  | 'gesichtAndere';

export type Geraet = 'iphone' | 'android' | 'desktop';

export interface FaktenEingabe {
  geraet: Geraet;
  /** Läuft vom Home-Bildschirm / als installierte App. */
  installiert: boolean;
  /** `Notification.permission`, oder `unsupported`. */
  erlaubnis: NotificationPermission | 'unsupported';
  /** Dieses Gerät hat ein Push-Abo beim Server. */
  hatAbo: boolean;
  user: Pick<SelfUserDto, 'avatarUrl' | 'spitzname' | 'email' | 'emailBestaetigt'> | null;
  /** `null`: noch nicht bekannt (wird geladen). */
  passkeys: number | null;
  zweiterFaktor: boolean | null;
  /** „Ich auf Fotos“; `null`: unbekannt oder hier nicht eingerichtet. */
  gesicht: { zugestimmt: boolean; vorlagen: number; durchAndere: boolean } | null;
}

export interface Schritt {
  key: SchrittKey;
  titel: string;
  erledigt: boolean;
  /** Freiwillig – zählt nicht für „fertig“. */
  freiwillig: boolean;
  /** Kurz, warum es da ist oder was gerade fehlt. */
  hinweis: string;
}

export function geraetErkennen(userAgent: string, maxTouchPoints = 0, platform = ''): Geraet {
  if (/iPad|iPhone|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)) {
    return 'iphone';
  }
  if (/Android/i.test(userAgent)) return 'android';
  return 'desktop';
}

function mitteilungenHinweis(f: FaktenEingabe): string {
  if (f.geraet === 'iphone' && !f.installiert) {
    return tr(
      'Auf dem iPhone kommen Mitteilungen nur an, wenn du die App vom Home-Bildschirm öffnest – erst Schritt 1.',
    );
  }
  if (f.erlaubnis === 'unsupported') return tr('Dieser Browser kann keine Mitteilungen empfangen.');
  if (f.erlaubnis === 'denied') {
    return tr('Mitteilungen sind im Browser blockiert. Erlaube sie in den Website-Einstellungen.');
  }
  if (f.erlaubnis === 'granted' && !f.hatAbo) {
    return tr('Erlaubt, aber dieses Gerät ist noch nicht angemeldet – einmal einschalten.');
  }
  if (f.erlaubnis === 'granted')
    return tr('Eingeschaltet – schick dir zur Probe eine Testmitteilung.');
  return tr('Damit du neue Nachrichten auch bei geschlossener App mitbekommst.');
}

/** Die Schritte in der Reihenfolge, in der man sie am besten erledigt. */
export function schritteBewerten(f: FaktenEingabe): Schritt[] {
  const user = f.user;
  const emailDa = Boolean(user?.email);
  const schritte: Schritt[] = [
    {
      key: 'installieren',
      titel: tr('App auf dem Startbildschirm'),
      erledigt: f.installiert,
      freiwillig: false,
      hinweis: f.installiert
        ? tr('Du nutzt die installierte App.')
        : f.geraet === 'iphone'
          ? tr('Auf dem iPhone ist das die Voraussetzung für Mitteilungen.')
          : tr('Vollbild, eigenes Symbol, schneller Start.'),
    },
    {
      key: 'mitteilungen',
      titel: tr('Mitteilungen erlauben'),
      erledigt: f.erlaubnis === 'granted' && f.hatAbo,
      freiwillig: false,
      hinweis: mitteilungenHinweis(f),
    },
    {
      key: 'profilbild',
      titel: tr('Profilbild'),
      erledigt: Boolean(user?.avatarUrl),
      freiwillig: false,
      hinweis: tr('Damit dich die anderen in Listen und Chats gleich erkennen.'),
    },
    {
      key: 'spitzname',
      titel: tr('Spitzname'),
      erledigt: Boolean(user?.spitzname?.trim()),
      freiwillig: true,
      hinweis: tr('Wie dich die Gruppe ruft – erscheint in deinem Profil.'),
    },
    {
      key: 'email',
      titel: tr('E-Mail-Adresse bestätigen'),
      erledigt: emailDa && user?.emailBestaetigt === true,
      freiwillig: false,
      hinweis: !emailDa
        ? tr('Nur mit bestätigter Adresse kannst du ein vergessenes Passwort selbst zurücksetzen.')
        : user?.emailBestaetigt
          ? tr('Bestätigt.')
          : tr('Wir haben dir eine Mail geschickt – tipp dort auf „Adresse bestätigen“.'),
    },
    {
      key: 'sicherheit',
      titel: tr('Passkey oder zweiter Faktor'),
      erledigt: (f.passkeys ?? 0) > 0 || f.zweiterFaktor === true,
      freiwillig: true,
      hinweis: tr('Anmelden per Fingerabdruck oder Gesicht – oder ein Code als zweite Sicherung.'),
    },
  ];
  // Eine Einwilligung nach Art. 9 DSGVO: Sie wird angeboten, nie gedrängt –
  // freiwillig, zuletzt, und wer sie auslässt, ist trotzdem fertig.
  if (f.gesicht) {
    schritte.push({
      key: 'gesicht',
      titel: tr('Ich auf Fotos'),
      erledigt: f.gesicht.zugestimmt && f.gesicht.vorlagen > 0,
      freiwillig: true,
      hinweis: !f.gesicht.zugestimmt
        ? tr(
            'Wenn du möchtest, erkennt dich der Server auf Fotos wieder, und die Suche findet dich mit deinem Namen. Ohne deine Einwilligung wird von deinem Gesicht nichts gespeichert.',
          )
        : f.gesicht.vorlagen > 0
          ? tr('Eingeschaltet. Widerrufen kannst du jederzeit in den Einstellungen.')
          : tr('Eingewilligt – jetzt fehlt noch ein Foto, auf dem du gut zu erkennen bist.'),
    });
    schritte.push({
      key: 'gesichtAndere',
      titel: tr('Andere dürfen mich auf Fotos zuordnen'),
      erledigt: f.gesicht.zugestimmt && f.gesicht.durchAndere,
      freiwillig: true,
      hinweis: !f.gesicht.zugestimmt
        ? tr('Eine eigene Einwilligung – möglich, sobald du „Ich auf Fotos“ eingeschaltet hast.')
        : f.gesicht.durchAndere
          ? tr('Eingeschaltet. Widerrufen kannst du jederzeit in den Einstellungen.')
          : tr('Wenn du möchtest, können andere dich vorschlagen. Du bestätigst oder lehnst ab.'),
    });
  }
  return schritte;
}

export function fortschritt(schritte: readonly Schritt[]): {
  erledigt: number;
  gesamt: number;
  fertig: boolean;
} {
  const pflicht = schritte.filter((s) => !s.freiwillig);
  const erledigt = pflicht.filter((s) => s.erledigt).length;
  return { erledigt, gesamt: pflicht.length, fertig: erledigt === pflicht.length };
}

export interface StartEingabe {
  /** „Nicht mehr von allein zeigen“ – auf diesem Gerät. */
  nieWieder: boolean;
  /** Ein anderes Blatt fragt gerade (fehlende E-Mail-Adresse). */
  andererDialog: boolean;
}

/**
 * Soll das Blatt beim Start von allein aufgehen? Ja, bei jedem Start, bis es
 * jemand abwählt – auch für ältere Konten: Auf einem neuen Gerät fehlen
 * Installation und Mitteilungen wieder.
 */
export function vonAlleinZeigen(e: StartEingabe): boolean {
  return !e.nieWieder && !e.andererDialog;
}

/** Der Startbildschirm: die Chatliste (`/` leitet dorthin). */
const STARTSEITEN = new Set(['/', '/chats']);

export interface MomentEingabe {
  /** `location.pathname` */
  pfad: string;
  /** Wie viele Dialoge gerade offen sind (`dialogeOffen()`). */
  dialogeOffen: number;
}

/**
 * Ist jetzt ein ruhiger Moment, damit ein Blatt von allein aufgehen darf?
 *
 * Nur auf der Chatliste und nur, wenn sonst nichts offen ist. Wer über einen
 * Link in einen Chat, die Verwaltung oder eine Mail-Bestätigung springt, wer
 * gerade das Profil zum Abmelden geöffnet hat oder in einem Dialog steckt, ist
 * mitten in etwas – ein Blatt darüber verdeckt genau das, was er anfassen
 * will. Kommt er später auf die Chatliste, geht es dort auf.
 */
export function ruhigerMoment(m: MomentEingabe): boolean {
  if (m.dialogeOffen > 0) return false;
  const pfad = m.pfad.length > 1 ? m.pfad.replace(/\/+$/, '') : m.pfad;
  return STARTSEITEN.has(pfad);
}

const MERK_KEY = 'initiative.ersteSchritte';
// Je Instanz: Dort ist man neu, mit eigenem Profil.
const merkSchluessel = (userId: string) => imSpeicher(`${MERK_KEY}.${userId}`);

/*
 * Nur dieser Wert zählt. Frühere Fassungen legten beim blossen Schliessen ein
 * Datum ab – das hiess nicht „nie wieder“.
 */
const NIE_WIEDER = 'gesehen';

export function nieWieder(userId: string): boolean {
  try {
    return localStorage.getItem(merkSchluessel(userId)) === NIE_WIEDER;
  } catch {
    return true;
  }
}

export function nieWiederSetzen(userId: string, nie: boolean): void {
  try {
    if (nie) localStorage.setItem(merkSchluessel(userId), NIE_WIEDER);
    else localStorage.removeItem(merkSchluessel(userId));
  } catch {
    /* privater Modus – dann eben nächstes Mal wieder */
  }
}
