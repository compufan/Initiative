import type { ConversationDto } from '@initiative/shared';
import { serverText } from '@initiative/shared';
import type { MessageRendererProps } from '../types.js';
import { useMyId } from '../../state/session.js';
import { memberName } from './helpers.js';
import { GruppenanrufKarte } from '../gruppenanruf/GruppenanrufKarte.js';
import { tr } from '../../lib/sprache.js';

export function nameOf(
  conversation: ConversationDto | null,
  userId: string | null,
  myId: string,
): string {
  if (!userId) return tr('Jemand');
  if (userId === myId) return tr('Du');
  const member = conversation?.members.find((item) => item.userId === userId);
  return member ? memberName(member) : tr('Jemand');
}

function joinNames(names: string[]): string {
  if (names.length === 0) return tr('jemanden');
  if (names.length === 1) return names[0]!;
  return tr('{names} und {names2}', {
    names: names.slice(0, -1).join(', '),
    names2: names[names.length - 1],
  });
}

/** „gibt Bodo / dir / sich das Amt“: die Ziele im Dativ. */
function dativ(targets: string[], actor: string): string[] {
  return targets.map((name) => {
    if (name === actor) return actor === tr('Du') ? tr('dir') : tr('sich');
    return name === tr('Du') ? tr('dir') : name;
  });
}

export function describe(
  kind: string,
  actor: string,
  targets: string[],
  conversation: ConversationDto | null,
  text?: string | null,
): string {
  const isMe = actor === tr('Du');
  const hat = isMe ? tr('hast') : tr('hat');
  switch (kind) {
    case 'message.pinned':
      return tr('{actor} {hat} eine Nachricht angeheftet', { actor, hat });
    case 'e2e_an':
      return tr('🔒 {actor} {hat} die Ende-zu-Ende-Verschlüsselung eingeschaltet', { actor, hat });
    // Vom Gerät selbst festgestellt (`lib/e2e/kreis.ts`), nicht vom Server.
    case 'e2e_kreis_neu':
      return targets.length === 1
        ? tr(
            '🔐 Neuer Chat-Schlüssel – {joinNames} liest ab jetzt mit (auf diesem Gerät festgestellt)',
            { joinNames: joinNames(targets) },
          )
        : tr(
            '🔐 Neuer Chat-Schlüssel – {joinNames} lesen ab jetzt mit (auf diesem Gerät festgestellt)',
            { joinNames: joinNames(targets) },
          );
    case 'e2e_kreis_weg':
      return targets.length === 1
        ? tr(
            '🔐 Neuer Chat-Schlüssel – {joinNames} liest nicht mehr mit (auf diesem Gerät festgestellt)',
            { joinNames: joinNames(targets) },
          )
        : tr(
            '🔐 Neuer Chat-Schlüssel – {joinNames} lesen nicht mehr mit (auf diesem Gerät festgestellt)',
            { joinNames: joinNames(targets) },
          );
    case 'e2e_aus':
      return tr(
        '🔓 {actor} {hat} die Ende-zu-Ende-Verschlüsselung abgeschaltet – neue Nachrichten sind nicht mehr verschlüsselt',
        { actor, hat },
      );
    // `text` ist die Dauer in Worten („24 Stunden“) oder „aus“.
    case 'conversation.selbstloeschen':
      return text && text !== 'aus'
        ? tr(
            '{actor} {hat} selbstlöschende Nachrichten eingeschaltet – neue Nachrichten verschwinden nach {text}',
            { actor, hat, text: serverText(text) },
          )
        : tr('{actor} {hat} selbstlöschende Nachrichten ausgeschaltet', { actor, hat });
    // Gruppenverwaltung: `text` ist der Rumpf der Systemzeile (neuer Name,
    // geänderte Schalter) – der Server setzt ihn, damit auch spätere Namen
    // die Zeile nicht umschreiben.
    case 'conversation.renamed':
      return text
        ? tr('{actor} {hat} die Gruppe in „{text}“ umbenannt', { actor, hat, text })
        : tr('{actor} {hat} die Gruppe umbenannt', { actor, hat });
    case 'conversation.avatar':
      return tr('{actor} {hat} das Gruppenbild geändert', { actor, hat });
    case 'conversation.avatar.removed':
      return tr('{actor} {hat} das Gruppenbild entfernt', { actor, hat });
    case 'conversation.description':
      return tr('{actor} {hat} die Beschreibung geändert', { actor, hat });
    // Der Hintergrund gilt für alle im Chat (Migration 0111).
    case 'conversation.hintergrund':
      return tr('{actor} {hat} den Hintergrund geändert', { actor, hat });
    case 'conversation.hintergrund.standard':
      return tr('{actor} {hat} den Hintergrund auf Standard zurückgesetzt', { actor, hat });
    case 'conversation.settings':
      return text
        ? tr('{actor} {hat} die Gruppeneinstellungen geändert: {text}', {
            actor,
            hat,
            text: serverText(text),
          })
        : tr('{actor} {hat} die Gruppeneinstellungen geändert', { actor, hat });
    case 'member.promoted':
      return tr('{actor} {hat} {joinNames} zum Admin gemacht', {
        actor,
        hat,
        joinNames: joinNames(targets),
      });
    case 'member.demoted':
      return tr('{actor} {hat} {joinNames} die Adminrechte entzogen', {
        actor,
        hat,
        joinNames: joinNames(targets),
      });
    case 'owner.transferred':
      return tr('{actor} {hat} die Gruppe an {joinNames} übergeben', {
        actor,
        hat,
        joinNames: joinNames(targets),
      });
    case 'member.joined':
      return isMe
        ? tr('{actor} bist über einen Einladungslink beigetreten', { actor })
        : tr('{actor} ist über einen Einladungslink beigetreten', { actor });
    case 'member.approved':
      return tr('{actor} {hat} {joinNames} aufgenommen', {
        actor,
        hat,
        joinNames: joinNames(targets),
      });
    case 'conversation.created':
      return isMe
        ? conversation?.type === 'group'
          ? tr('{actor} hast die Gruppe erstellt', { actor })
          : tr('{actor} hast den Chat erstellt', { actor })
        : conversation?.type === 'group'
          ? tr('{actor} hat die Gruppe erstellt', { actor })
          : tr('{actor} hat den Chat erstellt', { actor });
    case 'members.added':
      return isMe
        ? tr('{actor} hast {joinNames} hinzugefügt', { actor, joinNames: joinNames(targets) })
        : tr('{actor} hat {joinNames} hinzugefügt', { actor, joinNames: joinNames(targets) });
    case 'member.left':
      return isMe
        ? tr('{actor} hast den Chat verlassen', { actor })
        : tr('{actor} hat den Chat verlassen', { actor });
    case 'member.removed':
      return isMe
        ? tr('{actor} hast {joinNames} entfernt', { actor, joinNames: joinNames(targets) })
        : tr('{actor} hat {joinNames} entfernt', { actor, joinNames: joinNames(targets) });
    // Der Server bestimmt einen neuen Besitzer, wenn der bisherige geht (Austritt
    // oder Kontolöschung); Handelnder ist der Nachfolger.
    case 'owner.changed':
      return isMe
        ? tr('{actor} bist jetzt Besitzer der Gruppe', { actor })
        : tr('{actor} ist jetzt Besitzer der Gruppe', { actor });
    // 1:1-Anruf: Der Server schreibt aus Sicht des Angerufenen („Verpasster
    // Anruf“, „Anruf, 3:12“); wer selbst angerufen hat, liest es anders.
    case 'anruf':
      if (isMe && text?.startsWith('Verpasst')) {
        return text.includes('Video')
          ? tr('Videoanruf nicht angenommen')
          : tr('Anruf nicht angenommen');
      }
      return text ? serverText(text) : tr('Anruf');
    // Gruppenanruf: Der Server schreibt Dauer und Teilnehmer in den Text.
    case 'gruppenanruf':
      return text ? serverText(text) : tr('Gruppenanruf');
    // Ämter: `text` ist „Emoji Name“ des Amts, so wie es damals hiess.
    case 'amt.vergeben':
      return tr('{actor} {hat} {joinNames} das Amt „{text}“ gegeben', {
        actor,
        hat,
        joinNames: joinNames(dativ(targets, actor)),
        text: text ?? '',
      });
    case 'amt.entzogen':
      return tr('{actor} {hat} {joinNames} das Amt „{text}“ entzogen', {
        actor,
        hat,
        joinNames: joinNames(dativ(targets, actor)),
        text: text ?? '',
      });
    case 'amt.abgegeben':
      return tr('{actor} {hat} das Amt „{text}“ abgegeben', { actor, hat, text: text ?? '' });
    case 'amt.rechte':
      return tr('{actor} {hat} die Rechte des Amts „{text}“ geändert', {
        actor,
        hat,
        text: text ?? '',
      });
    case 'amt.aufgeloest':
      return targets.length > 0
        ? targets.length === 1
          ? targets[0] === tr('Du')
            ? tr('{actor} {hat} das Amt „{text}“ aufgelöst – {joinNames} hast es nicht mehr', {
                actor,
                hat,
                text: text ?? '',
                joinNames: joinNames(targets),
              })
            : tr('{actor} {hat} das Amt „{text}“ aufgelöst – {joinNames} hat es nicht mehr', {
                actor,
                hat,
                text: text ?? '',
                joinNames: joinNames(targets),
              })
          : tr('{actor} {hat} das Amt „{text}“ aufgelöst – {joinNames} haben es nicht mehr', {
              actor,
              hat,
              text: text ?? '',
              joinNames: joinNames(targets),
            })
        : tr('{actor} {hat} das Amt „{text}“ aufgelöst', { actor, hat, text: text ?? '' });
    default:
      return '';
  }
}

/** Die Zeile als Text – auch für die Vorschau in der Chatliste. */
export function systemText(
  message: MessageRendererProps['message'],
  conversation: ConversationDto | null,
  myId: string,
): string {
  const system = message.metadata.system;
  const actor = nameOf(conversation, system?.actorId ?? message.senderId, myId);
  const targets = (system?.targetIds ?? []).map((id) => nameOf(conversation, id, myId));
  return (
    (system ? describe(system.kind, actor, targets, conversation, message.body) : '') ||
    message.body?.trim() ||
    tr('Der Chat wurde aktualisiert')
  );
}

/** Centered, quiet line for membership and lifecycle events. */
export function SystemBubble({ message, conversation }: MessageRendererProps) {
  const myId = useMyId();
  const system = message.metadata.system;
  if (system?.kind === 'gruppenanruf') {
    return <GruppenanrufKarte message={message} conversation={conversation} isMine={false} />;
  }
  const actor = nameOf(conversation, system?.actorId ?? message.senderId, myId);
  const targets = (system?.targetIds ?? []).map((id) => nameOf(conversation, id, myId));
  const text =
    (system ? describe(system.kind, actor, targets, conversation, message.body) : '') ||
    message.body?.trim() ||
    tr('Der Chat wurde aktualisiert');

  return (
    <div className="msg-system">
      <span>{text}</span>
    </div>
  );
}
