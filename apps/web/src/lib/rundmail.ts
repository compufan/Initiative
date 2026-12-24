import { request } from './api.js';
import { tr } from './sprache.js';

/**
 * Rundmail: Admins einer Gruppe schicken eine Ankündigung per Mail an die
 * Mitglieder (mit bestätigter Adresse, ohne Abmeldung). Wer was darf und wie
 * oft, entscheidet der Server – hier stehen Typen, Anfragen und die Prüfung
 * der Eingabe vor dem Absenden.
 */

export const BETREFF_MAX = 150;
export const TEXT_MAX = 5000;

export interface RundmailEintrag {
  id: string;
  absenderId: string | null;
  betreff: string;
  text: string;
  empfaenger: number;
  messageId: string | null;
  klartextBestaetigt: boolean;
  createdAt: string;
}

export interface RundmailUebersicht {
  mailAktiv: boolean;
  verschluesselt: boolean;
  empfaenger: number;
  nichtErreichbar: number;
  verbleibend: number;
  jeTag: number;
  protokoll: RundmailEintrag[];
}

export interface RundmailVorschau {
  betreff: string;
  text: string;
  html: string;
  empfaenger: number;
  verbleibend: number;
  verschluesselt: boolean;
  mailAktiv: boolean;
}

export interface RundmailAuftrag {
  /** Für genau einmal: Ein Neuversuch mit derselben Kennung verschickt nichts zweimal. */
  id: string;
  betreff: string;
  text: string;
  /** Zusätzlich als angeheftete Nachricht im Chat (nicht in verschlüsselten Chats). */
  alsNachricht: boolean;
  /** Verschlüsselter Chat: Ich weiß, dass der Text dafür im Klartext zum Server geht. */
  klartextBestaetigt: boolean;
}

export const rundmailApi = {
  uebersicht: (conversationId: string) =>
    request<RundmailUebersicht>('GET', `/conversations/${conversationId}/rundmails`),
  vorschau: (conversationId: string, auftrag: Pick<RundmailAuftrag, 'betreff' | 'text'>) =>
    request<RundmailVorschau>('POST', `/conversations/${conversationId}/rundmails/vorschau`, {
      body: auftrag,
    }),
  senden: (conversationId: string, auftrag: RundmailAuftrag) =>
    request<RundmailEintrag>('POST', `/conversations/${conversationId}/rundmails`, {
      body: auftrag,
    }),
  /** Bekomme ich die Rundmails dieses Chats? */
  abo: (conversationId: string) =>
    request<{ an: boolean }>('GET', `/conversations/${conversationId}/rundmail-abo`),
  aboSetzen: (conversationId: string, an: boolean) =>
    request<{ an: boolean }>('PUT', `/conversations/${conversationId}/rundmail-abo`, {
      body: { an },
    }),
};

/** Was an der Eingabe fehlt – `null`, wenn sie so hinausgehen kann. */
export function rundmailFehler(
  betreff: string,
  text: string,
  verschluesselt: boolean,
  klartextBestaetigt: boolean,
): string | null {
  if (!betreff.trim()) return tr('Bitte einen Betreff eingeben.');
  if (betreff.trim().length > BETREFF_MAX)
    return tr('Der Betreff ist zu lang (höchstens {BETREFF_MAX} Zeichen).', { BETREFF_MAX });
  if (!text.trim()) return tr('Bitte einen Text eingeben.');
  if (text.trim().length > TEXT_MAX)
    return tr('Der Text ist zu lang (höchstens {TEXT_MAX} Zeichen).', { TEXT_MAX });
  if (verschluesselt && !klartextBestaetigt) {
    return tr('Bitte bestätigen, dass der Text dafür unverschlüsselt an den Server geht.');
  }
  return null;
}

/** „2 von 3 Rundmails heute übrig“ – oder dass für heute keine mehr geht. */
export function verbleibendText(verbleibend: number, jeTag: number): string {
  if (verbleibend <= 0)
    return tr('Heute gehen keine Rundmails mehr (höchstens {jeTag} am Tag).', { jeTag });
  return tr('Heute noch {verbleibend} von {jeTag} Rundmails.', { verbleibend, jeTag });
}

/** „an 12 Mitglieder“ samt denen, die keine bekommen. */
export function empfaengerText(empfaenger: number, nichtErreichbar: number): string {
  const an =
    empfaenger === 1 ? tr('an 1 Mitglied') : tr('an {empfaenger} Mitglieder', { empfaenger });
  if (nichtErreichbar <= 0) return an;
  const ohne =
    nichtErreichbar === 1
      ? tr('1 Mitglied bekommt sie nicht')
      : tr('{nichtErreichbar} Mitglieder bekommen sie nicht', { nichtErreichbar });
  return tr('{an} ({ohne}: keine bestätigte Adresse oder abbestellt)', { an, ohne });
}
