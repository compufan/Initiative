import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { GameSessionDto } from '@initiative/shared';
import { EmptyState, Spinner } from '../../components/Feedback.js';
import { Screen } from '../../components/Screen.js';
import { useMyId } from '../../state/session.js';
import { api } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { GameSetup } from './GameSetup.js';
import { MeinMaennchen } from './MeinMaennchen.js';
import { MiniBoard } from './GameBoard.js';
import { useGameSessions } from './useGameSession.js';
import {
  compareSessions,
  errorMessage,
  gameInfoFor,
  isFinished,
  nameFrom,
  playersLabel,
  statusInfo,
  useGameCatalog,
  useUserLookup,
} from './helpers.js';
import { tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

const FINISHED_LIMIT = 6;

/** Overview: running matches, recent results and the catalog of games. */
export function GamesScreen() {
  const myId = useMyId();
  const navigate = useNavigate();
  const { games, loading, failed } = useGameCatalog();
  const { sessions, refreshing } = useGameSessions();
  const [setupOpen, setSetupOpen] = useState(false);
  const [preselected, setPreselected] = useState<string | null>(null);

  const playerIds = useMemo(
    () => [...new Set(sessions.flatMap((session) => session.players.map((p) => p.userId)))],
    [sessions],
  );
  const users = useUserLookup(playerIds);
  const nameOf = (userId: string) => (userId === myId ? tr('Du') : nameFrom(users, userId));

  const { running, done } = useMemo(() => {
    const sorted = sessions.slice().sort(compareSessions(myId));
    return {
      running: sorted.filter((session) => !isFinished(session)),
      done: sorted.filter(isFinished).slice(0, FINISHED_LIMIT),
    };
  }, [sessions, myId]);

  /*
   * Gegen den Spiegel üben: allein, ohne Chat. Der Server legt eine Übung an,
   * die nur dir gehört – es entsteht keine Karte in irgendeinem Chat.
   */
  const [uebtGerade, setUebtGerade] = useState(false);
  async function spiegelStarten() {
    if (uebtGerade) return;
    setUebtGerade(true);
    try {
      const session = await api.games.create({ gameKey: 'pressen', opponentIds: [] });
      navigate(`/spiele/${session.id}`);
    } catch (error) {
      toast(errorMessage(error, tr('Die Übung konnte nicht gestartet werden')), 'error');
    } finally {
      setUebtGerade(false);
    }
  }
  const pressenDa = games.some((game) => game.key === 'pressen');

  function start(gameKey: string | null) {
    setPreselected(gameKey);
    setSetupOpen(true);
  }

  const renderRow = (session: GameSessionDto) => {
    const info = gameInfoFor(session.gameKey, games);
    const status = statusInfo(session, myId, nameOf);
    return (
      <Link key={session.id} className="list-row game-row" to={`/spiele/${session.id}`}>
        <span className="game-row-preview" aria-hidden="true">
          <MiniBoard session={session} />
        </span>
        <span className="game-row-facts">
          <span className="game-row-title truncate">
            <span aria-hidden="true">{info.emoji}</span> {info.name}
          </span>
          <span className="game-row-players truncate">{playersLabel(session, myId, nameOf)}</span>
        </span>
        <span className={`game-status game-status-${status.tone}`}>{status.text}</span>
      </Link>
    );
  };

  return (
    <Screen
      title={tr('Spiele')}
      actions={
        games.length > 0 ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => start(null)}>
            {tr('Spiel starten')}
          </button>
        ) : undefined
      }
    >
      {pressenDa && (
        <section className="stack" aria-label={tr('Pressen allein')}>
          <h2 className="game-section-title">{tr('Pressen allein')}</h2>
          <div className="game-catalog">
            <article className="card game-card" data-testid="spiegel-karte">
              <span className="game-card-emoji" aria-hidden="true">
                🪞
              </span>
              <div className="game-card-facts">
                <h3 className="game-card-title">{tr('Gegen den Spiegel üben')}</h3>
                <p className="game-card-text">
                  {tr(
                    'Allein trinken, so oft du magst – ohne Chat, ohne Mitteilung, nur für dich. Das zweite Männchen trinkt synchron zu deinem; es gibt immer Atempo.',
                  )}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={uebtGerade}
                onClick={() => void spiegelStarten()}
                data-testid="spiegel-starten"
              >
                {uebtGerade ? tr('Wird gestartet …') : tr('Üben')}
              </button>
            </article>
            <article className="card game-card" data-testid="statistik-karte">
              <span className="game-card-emoji" aria-hidden="true">
                📊
              </span>
              <div className="game-card-facts">
                <h3 className="game-card-title">{tr('Meine Statistik')}</h3>
                <p className="game-card-text">
                  {tr(
                    'Alle deine Läufe, auch die längst beendeten: Bestzeiten, Verlauf, Bilanz gegen jeden Gegner.',
                  )}
                </p>
              </div>
              <Link
                className="btn btn-primary"
                to="/spiele/pressen/statistik"
                data-testid="pressen-statistik-link"
              >
                {tr('Ansehen')}
              </Link>
            </article>
            <MeinMaennchen />
          </div>
        </section>
      )}
      {games.some((game) => game.key === 'schach') && (
        <article className="card game-card" data-testid="schach-computer-karte">
          <span className="game-card-emoji" aria-hidden="true">
            ♟️
          </span>
          <div className="game-card-facts">
            <h2 className="game-card-title">{tr('Schach gegen den Computer')}</h2>
            <p className="game-card-text">
              {tr(
                'Fünf Stärken, auf Wunsch mit Hinweisen und danach mit Analyse. Bleibt auf diesem Gerät.',
              )}
            </p>
          </div>
          <Link className="btn btn-primary" to="/spiele/schach/computer">
            {tr('Spielen')}
          </Link>
        </article>
      )}
      <section className="stack" aria-label={tr('Laufende Partien')}>
        <h2 className="game-section-title">
          {tr('Laufende Partien')}{' '}
          {refreshing && <span className="muted">{tr('· wird aktualisiert …')}</span>}
        </h2>
        {running.length === 0 ? (
          <EmptyState
            emoji="🎮"
            title={tr('Keine laufende Partie')}
            description={tr(
              'Fordere jemanden aus einem Chat heraus – die Einladung landet direkt im Chatverlauf.',
            )}
            action={
              games.length > 0 ? (
                <button type="button" className="btn btn-primary" onClick={() => start(null)}>
                  {tr('Spiel starten')}
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="card game-list">{running.map(renderRow)}</div>
        )}
      </section>
      {done.length > 0 && (
        <section className="stack" aria-label={tr('Beendete Partien')}>
          <h2 className="game-section-title">{tr('Zuletzt gespielt')}</h2>
          <div className="card game-list">{done.map(renderRow)}</div>
        </section>
      )}
      <section className="stack" aria-label={tr('Spiele')}>
        <h2 className="game-section-title">{tr('Alle Spiele')}</h2>
        {loading && games.length === 0 && <Spinner label={tr('Katalog wird geladen …')} />}
        {failed && games.length > 0 && (
          <p className="game-note">
            {tr('Der Katalog kam nicht durch – du siehst den zuletzt bekannten Stand.')}
          </p>
        )}
        {games.length === 0 && !loading ? (
          failed ? (
            <EmptyState
              emoji="🕹️"
              title={tr('Keine Spiele verfügbar')}
              description={tr(
                'Der Server hat gerade keinen Spielkatalog. Versuch es später noch einmal.',
              )}
            />
          ) : (
            <KeineSpiele />
          )
        ) : (
          <div className="game-catalog">
            {games.map((game) => (
              <article key={game.key} className="card game-card">
                <span className="game-card-emoji" aria-hidden="true">
                  {game.emoji}
                </span>
                <div className="game-card-facts">
                  <h3 className="game-card-title">{game.name}</h3>
                  <p className="game-card-text">{game.description}</p>
                  <p className="game-card-meta">
                    {game.minPlayers === game.maxPlayers
                      ? tr('{minPlayers} Spielende', { minPlayers: game.minPlayers })
                      : tr('{minPlayers}–{maxPlayers} Spielende', {
                          minPlayers: game.minPlayers,
                          maxPlayers: game.maxPlayers,
                        })}
                  </p>
                </div>
                <button type="button" className="btn btn-primary" onClick={() => start(game.key)}>
                  {tr('Spielen')}
                </button>
              </article>
            ))}
          </div>
        )}
      </section>
      <p className="game-note faint">
        {trx(
          'Die Spielregeln laufen auf dem Server – jeder Zug wird dort geprüft, damit alle dasselbe Spielfeld sehen. <a>Zu den Chats</a>',
          { a: (x) => <Link to="/chats">{x}</Link> },
        )}
      </p>
      <GameSetup
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        gameKey={preselected}
        onCreated={(session) => navigate(`/spiele/${session.id}`)}
      />
    </Screen>
  );
}

/**
 * Diese Instanz hat kein Spiel eingeschaltet. Admins bekommen den Weg zur
 * Einstellung; alle anderen nur den Hinweis.
 */
function KeineSpiele() {
  const [admin, setAdmin] = useState(false);
  useEffect(() => {
    let weg = false;
    void api.admin
      .status()
      .then((status) => !weg && setAdmin(status.isAdmin))
      .catch(() => undefined);
    return () => {
      weg = true;
    };
  }, []);
  return (
    <EmptyState
      emoji="🕹️"
      title={tr('Keine Spiele eingeschaltet')}
      description={tr('Für diese Gemeinschaft sind keine Spiele eingeschaltet.')}
      action={
        admin ? (
          <Link className="btn btn-primary" to="/verwaltung#spiele-freigabe">
            {tr('Spiele einschalten')}
          </Link>
        ) : undefined
      }
    />
  );
}
