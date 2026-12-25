import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { getGame } from '@initiative/shared';
import { Avatar } from '../../components/Avatar.js';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { Screen } from '../../components/Screen.js';
import { Sheet } from '../../components/Sheet.js';
import { ApiError, api } from '../../lib/api.js';
import { useChat } from '../../state/chat.js';
import { useMyId } from '../../state/session.js';
import { toast, useHideNav } from '../../state/ui.js';
import { GameBoard } from './GameBoard.js';
import { useLiveGameSession } from './useGameSession.js';
import {
  applyMoveLocally,
  conversationLabel,
  errorMessage,
  gameInfoFor,
  isFinished,
  mySeatIn,
  nameFrom,
  seatClass,
  statusInfo,
  useGameCatalog,
  useUserLookup,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';

/**
 * The full match: board, player bar and the actions around a game.
 *
 * Every move goes to the server with the version it was based on; the local
 * rules only paint the result ahead of time. `game.updated` keeps the screen in
 * sync while the opponent plays.
 */
export function GameScreen() {
  useHideNav();
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const myId = useMyId();
  const { games } = useGameCatalog();
  const sessionId = params.sessionId ?? '';

  const { session, loading, failed, offline, apply, predict, rollback, reload } =
    useLiveGameSession(sessionId || null);
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const conversationId = session?.conversationId ?? null;
  const conversation = useChat(
    (state) => state.conversations.find((item) => item.id === conversationId) ?? null,
  );

  useEffect(() => {
    if (conversationId) void useChat.getState().ensureConversation(conversationId);
  }, [conversationId]);

  const playerIds = useMemo(
    () => (session ? session.players.map((player) => player.userId) : []),
    [session],
  );
  const users = useUserLookup(playerIds);
  const nameOf = (userId: string) => (userId === myId ? tr('Du') : nameFrom(users, userId));

  async function submitMove(move: unknown) {
    if (!session || busy) return;
    let base = session;
    const spiel = getGame(session.gameKey);
    const nochmal = spiel?.echtzeit === true || spiel?.wiederholbar === true;
    setBusy(true);
    try {
      /*
       * Bei Echtzeitspielen melden mehrere Sitze fast gleichzeitig. Wer den
       * Wettlauf um die Version verliert, wurde bisher mit "bitte neu laden"
       * abgespeist – bei Pressen hiesse das: ein fertiger Lauf geht verloren.
       * Der Zug ist je Sitz und Runde einmalig und von der Reihenfolge
       * unabhängig, also lädt der Client frisch und sendet ihn erneut. Ist er
       * dann nicht mehr zulässig (die Runde ist weiter), bleibt es beim
       * frischen Stand.
       */
      for (let versuch = 0; ; versuch += 1) {
        const local = applyMoveLocally(base, move, myId);
        if (!local.ok) {
          if (versuch === 0) toast(local.error, 'error');
          else apply(base);
          return;
        }
        predict(local.session, base.version);
        try {
          apply(await api.games.move(base.id, move, base.version));
          return;
        } catch (error) {
          rollback(base);
          const konflikt =
            error instanceof ApiError && error.original.includes('Spielstand hat sich geändert');
          if (nochmal && konflikt && versuch < 4) {
            base = await api.games.byId(base.id);
            apply(base);
            continue;
          }
          toast(errorMessage(error, tr('Zug konnte nicht gesendet werden')), 'error');
          void reload();
          return;
        }
      }
    } catch (error) {
      toast(errorMessage(error, tr('Zug konnte nicht gesendet werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function join() {
    if (!session || busy) return;
    setBusy(true);
    try {
      apply(await api.games.join(session.id));
      toast(tr('Du bist dabei'), 'success');
    } catch (error) {
      toast(errorMessage(error, tr('Beitreten fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function abort() {
    if (!session || busy) return;
    setBusy(true);
    try {
      apply(await api.games.abort(session.id));
      setConfirmOpen(false);
      toast(tr('Du hast aufgegeben'), 'info');
    } catch (error) {
      toast(errorMessage(error, tr('Aufgeben fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function rematch() {
    if (!session || busy) return;
    setBusy(true);
    try {
      const created = await api.games.create({
        conversationId: session.conversationId,
        gameKey: session.gameKey,
        opponentIds: session.players
          .map((player) => player.userId)
          .filter((userId) => userId !== myId),
      });
      navigate(`/spiele/${created.id}`, { replace: true });
    } catch (error) {
      toast(errorMessage(error, tr('Revanche konnte nicht gestartet werden')), 'error');
    } finally {
      setBusy(false);
    }
  }

  // A deep link (push notification) has no history to go back to.
  const back = location.key === 'default' ? '/spiele' : true;

  if (!session) {
    return (
      <Screen title={tr('Spiel')} back="/spiele">
        {loading ? (
          <Spinner label={tr('Spiel wird geladen')} />
        ) : (
          <EmptyState
            emoji="🎮"
            title={offline ? tr('Keine Verbindung') : tr('Spiel nicht gefunden')}
            description={
              offline
                ? tr(
                    'Die Partie liegt auf dem Server – sobald du wieder online bist, geht es weiter.',
                  )
                : failed
                  ? tr(
                      'Die Partie konnte nicht geladen werden. Vielleicht gehörst du nicht zu diesem Chat.',
                    )
                  : tr('Diese Partie gibt es nicht mehr.')
            }
            action={
              <Link className="btn btn-primary" to="/spiele">
                {tr('Zu den Spielen')}
              </Link>
            }
          />
        )}
      </Screen>
    );
  }

  const info = gameInfoFor(session.gameKey, games);
  const mySeat = mySeatIn(session, myId);
  const status = statusInfo(session, myId, nameOf);
  const players = session.players.slice().sort((a, b) => a.seat - b.seat);
  const finished = isFinished(session);
  const echtzeit = getGame(session.gameKey)?.echtzeit === true;
  const canJoin =
    session.status === 'open' && mySeat == null && session.players.length < info.maxPlayers;

  return (
    <Screen
      title={`${info.emoji} ${info.name}`}
      subtitle={
        conversation
          ? conversationLabel(conversation, myId)
          : session.conversationId == null
            ? tr('Übung – nur für dich')
            : tr('Partie')
      }
      back={back}
      actions={
        /*
            Der Knopf sagt jetzt, was er tut – und wann er scheitert.

            `reload` setzt im Fehlerfall nur `failed`/`offline`, und die werden
            ausschliesslich im Zweig OHNE geladene Partie gezeigt. Bei einer
            laufenden Partie blieb ein Fehlschlag also völlig stumm: Man tippte
            auf ⟳, es passierte nichts, und ob der Spielstand nun aktuell war,
            liess sich nicht erkennen.
        */
        <button
          type="button"
          className="icon-btn"
          aria-label={tr('Spielstand neu laden')}
          data-tipp={tr('Holt den aktuellen Spielstand vom Server')}
          disabled={loading}
          onClick={() => {
            void reload().then((gelungen) => {
              if (!gelungen) toast(tr('Spielstand konnte nicht geladen werden'), 'error');
            });
          }}
        >
          {loading ? '…' : '⟳'}
        </button>
      }
    >
      <ul className="game-players" aria-label={tr('Mitspielende')}>
        {players.map((player) => {
          const user = users[player.userId];
          const name = player.userId === myId ? tr('Du') : nameFrom(users, player.userId);
          const turn = session.status === 'active' && session.turnUserId === player.userId;
          const won = session.winnerUserIds.includes(player.userId);
          return (
            <li
              key={player.userId}
              className={`game-player ${seatClass(player.seat)}${turn ? ' is-turn' : ''}`}
            >
              <Avatar name={name} id={player.userId} url={user?.avatarUrl ?? null} size={44} />
              <span className="game-player-name truncate">{name}</span>
              <span className="game-player-state">
                {won
                  ? tr('👑 Sieg')
                  : turn
                    ? tr('am Zug')
                    : finished
                      ? '–'
                      : echtzeit
                        ? tr('dabei')
                        : tr('wartet')}
              </span>
            </li>
          );
        })}
        {players.length < info.minPlayers && (
          <li className="game-player game-player-empty">
            <span className="game-player-slot" aria-hidden="true">
              ＋
            </span>
            <span className="game-player-name truncate">{tr('Freier Platz')}</span>
            <span className="game-player-state">{tr('offen')}</span>
          </li>
        )}
      </ul>
      <GameBoard
        session={session}
        mySeat={mySeat}
        onMove={(move) => void submitMove(move)}
        busy={busy}
        onRematch={mySeat != null ? () => void rematch() : undefined}
      />
      {busy && <Spinner label={tr('Zug wird gesendet')} />}
      {canJoin && (
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={busy}
          onClick={() => void join()}
        >
          {tr('Mitspielen')}
        </button>
      )}
      {mySeat == null && !canJoin && !finished && (
        <p className="game-note">{tr('Du schaust bei dieser Partie zu.')}</p>
      )}
      <div className="game-actions">
        {/*
          Revanche nur für Mitspielende.
          `rematch()` baut die Gegner aus allen Spielenden ausser mir – wer
          zuschaut, filtert damit niemanden heraus und erzeugt aus einem
          Spiel für zwei eine Partie mit drei Personen.
        */}
        {finished && mySeat != null ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void rematch()}
            data-tipp={tr('Startet dieselbe Aufstellung noch einmal')}
          >
            {tr('🔁 Revanche')}
          </button>
        ) : (
          mySeat != null && (
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => setConfirmOpen(true)}
            >
              {tr('🏳️ Aufgeben')}
            </button>
          )
        )}
        {session.conversationId && (
          <Link className="btn" to={`/chats/${session.conversationId}`}>
            {tr('💬 Zum Chat')}
          </Link>
        )}
      </div>
      <p className="game-note faint">
        {finished
          ? status.text
          : echtzeit
            ? tr(
                'Ergebnisse prüft der Server – du siehst dein eigenes sofort, die der anderen am Rundenende.',
              )
            : tr('Züge prüft der Server – dein Gegenüber sieht sie sofort.')}
      </p>
      <Sheet
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        variant="modal"
        title={tr('Aufgeben?')}
      >
        <p className="muted">
          {players.length > 1
            ? tr('Die Partie endet sofort und dein Gegenüber gewinnt.')
            : tr('Die Partie endet sofort und wird abgebrochen.')}
        </p>
        <div className="game-confirm-actions">
          <button type="button" className="btn" onClick={() => setConfirmOpen(false)}>
            {tr('Weiterspielen')}
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => void abort()}
          >
            {tr('Aufgeben')}
          </button>
        </div>
      </Sheet>
    </Screen>
  );
}
