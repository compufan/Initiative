import type { ComponentType, ReactNode } from 'react';
import type { RouteObject } from 'react-router-dom';
import type { ConversationDto, MessageDto } from '@initiative/shared';

export interface MessageRendererProps {
  message: MessageDto & {
    pending?: boolean;
    failed?: boolean;
    /** Nur Termin-Karten: warum der Termin in dieser Sitzung nicht mehr zu sehen ist. */
    terminGrund?: 'geloescht' | 'ausgeladen';
    /** Grosse Datei nach einem Neustart weg – siehe `ChatMessage.dateiFehlt`. */
    dateiFehlt?: { index: number; name: string; groesse: number };
  };
  conversation: ConversationDto | null;
  isMine: boolean;
}

export interface ComposerActionProps {
  conversationId: string;
  onClose: () => void;
}

/** Für einen eigenen Knopf in der Eingabezeile (`ComposerAction.knopf`). */
export interface ComposerKnopfProps {
  conversationId: string;
  /** Das Blatt der Aktion öffnen – wie ein Tipp auf den gewöhnlichen Knopf. */
  oeffnen: () => void;
}

export interface ComposerAction {
  key: string;
  label: string;
  /** Emoji or short glyph shown in the attachment sheet. */
  icon: string;
  order?: number;
  /**
   * Bekommt einen eigenen Knopf direkt in der Eingabezeile, statt nur im
   * Menü dahinter zu stehen.
   *
   * Gedacht für das, wonach man beim Schreiben ständig greift. Sticker waren
   * der Anlass: Sie funktionierten von Anfang an, lagen aber hinter einem
   * Knopf mit der Aufschrift „Anhang hinzufügen“ – und danach sucht niemand,
   * der einen Sticker schicken will. Ein Weg, den man nicht findet, ist kein
   * Weg.
   *
   * Sparsam vergeben: Jeder eigene Knopf nimmt Platz weg, den auf einem
   * Handyschirm das Textfeld besser gebrauchen kann.
   */
  pinned?: boolean;
  /** Steht die Aktion gerade zur Verfügung? (Hook; fehlt er: immer.) */
  useSichtbar?: () => boolean;
  /**
   * Ein eigener Knopf statt des gewöhnlichen (nur mit `pinned`) – für Gesten,
   * die mehr sind als ein Tipp: Die Sprachnachricht wird gedrückt gehalten.
   */
  knopf?: ComponentType<ComposerKnopfProps>;
  render: ComponentType<ComposerActionProps>;
}

/**
 * Ein Eintrag im Menü, das beim langen Antippen einer Nachricht aufgeht.
 *
 * Damit kann ein Modul etwas an einer Nachricht anbieten, ohne dass der
 * Messenger davon wissen muss – „Zur Sammlung hinzufügen“ ist der erste Fall.
 */
export interface MessageActionProps {
  message: MessageDto;
  conversation: ConversationDto | null;
  onClose: () => void;
}

export interface MessageAction {
  key: string;
  label: string;
  icon: string;
  order?: number;
  /** Ob der Eintrag für diese Nachricht überhaupt sinnvoll ist. */
  applies: (message: MessageDto, conversation: ConversationDto | null) => boolean;
  /** Was aufgeht, wenn man ihn antippt. */
  render: ComponentType<MessageActionProps>;
}

export interface NavItem {
  path: string;
  label: string;
  icon: string;
  order?: number;
  /** Optional badge count (unread chats, invitations …). */
  useBadge?: () => number;
  /** Steht der Eintrag gerade zur Verfügung? (Hook; fehlt er: immer.) */
  useSichtbar?: () => boolean;
}

/**
 * A frontend feature module.
 *
 * The messenger is one of these – the calendar, polls, sticker studio and the
 * mini-games are siblings. A new area of the app means one folder plus a line in
 * `registry.ts`; routes, navigation entries, chat bubbles and composer actions
 * are picked up automatically.
 */
export interface AppModuleDefinition {
  key: string;
  title: string;
  description?: string;
  routes?: RouteObject[];
  nav?: NavItem[];
  /** Chat bubbles for the message types this module owns. */
  messageRenderers?: Record<string, ComponentType<MessageRendererProps>>;
  composerActions?: ComposerAction[];
  /** Einträge im Menü einer einzelnen Nachricht. */
  messageActions?: MessageAction[];
  /** Runs once when the app boots with an authenticated session. */
  init?: () => void | (() => void);
  /** Optional element rendered once inside the app shell (sheets, listeners). */
  overlay?: ComponentType;
  overlayNode?: ReactNode;
}

export function defineWebModule(definition: AppModuleDefinition): AppModuleDefinition {
  return definition;
}
