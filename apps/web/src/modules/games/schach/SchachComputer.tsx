import { useEffect, useState } from 'react';
import type { SchachGrund } from '@initiative/shared';
import { Screen } from '../../../components/Screen.js';
import { imSpeicher } from '../../../lib/instanz.js';
import { tr } from '../../../lib/sprache.js';
import { useMyId } from '../../../state/session.js';
import { useHideNav } from '../../../state/ui.js';
import { Toggle } from '../../profile/Toggle.js';
import { Analyse } from './Analyse.js';
import type { ZugUrteil } from './auswertung.js';
import { brettZeigen, grundText, Hinweise, PartieAnsicht } from './Ansicht.js';
import type { Farbe } from './Figur.js';
import { useHilfe, useMaschine } from './hilfe.js';
import { ende, erlaubt, uci, verlauf } from './partie.js';
import type { Auftrag } from '../../../lib/stockfish/engine.js';

/** `zufall`: so oft zieht der Computer einfach irgendetwas. */
const STUFEN: { name: string; zufall: number; auftrag: Omit<Auftrag, 'fen'> }[] = [
  {
    name: tr('Einsteiger'),
    zufall: 0.35,
    auftrag: { tiefe: 1, optionen: { 'Skill Level': 0 } },
  },
  { name: tr('Leicht'), zufall: 0.1, auftrag: { tiefe: 3, optionen: { 'Skill Level': 0 } } },
  {
    name: tr('Mittel'),
    zufall: 0,
    auftrag: { ms: 300, optionen: { UCI_LimitStrength: 'true', UCI_Elo: 1400 } },
  },
  {
    name: tr('Stark'),
    zufall: 0,
    auftrag: { ms: 500, optionen: { UCI_LimitStrength: 'true', UCI_Elo: 2000 } },
  },
  { name: tr('Unschlagbar'), zufall: 0, auftrag: { ms: 1000 } },
];

interface Stand {
  zuege: string[];
  farbe: Farbe;
  stufe: number;
  wachsam: boolean;
  hinweise: boolean;
  aufgegeben: boolean;
}

const SCHLUESSEL = 'initiative.schach.computer';

function laden(ich: string): Stand | null {
  try {
    const s = JSON.parse(
      localStorage.getItem(imSpeicher(`${SCHLUESSEL}.${ich}`)) ?? 'null',
    ) as Stand;
    return s && Array.isArray(s.zuege) && STUFEN[s.stufe] ? s : null;
  } catch {
    return null;
  }
}

/** Allein gegen Stockfish – die Partie bleibt auf diesem Gerät und geht auch offline. */
export function SchachComputer() {
  useHideNav();
  const ich = useMyId();
  const [stand, setStand] = useState<Stand | null>(() => laden(ich));
  const [stufe, setStufe] = useState(stand?.stufe ?? 1);
  const [stelle, setStelle] = useState<number | null>(null);
  const [gezeigt, setGezeigt] = useState<ZugUrteil | null>(null);
  const [denktNicht, setDenktNicht] = useState(false);
  const maschine = useMaschine();

  useEffect(() => {
    try {
      const schluessel = imSpeicher(`${SCHLUESSEL}.${ich}`);
      if (stand) localStorage.setItem(schluessel, JSON.stringify(stand));
      else localStorage.removeItem(schluessel);
    } catch {
      // Ohne Speicher gilt die Partie eben nur, solange die Seite offen ist.
    }
  }, [stand, ich]);

  const zuege = stand?.zuege ?? [];
  const schluss = stand ? ende(zuege) : null;
  const laeuft = stand != null && !schluss && !stand.aufgegeben;
  const ichDran = stand != null && (zuege.length % 2 === 0) === (stand.farbe === 'w');
  const hilfe = useHilfe({
    zuege,
    farbe: stand?.farbe ?? null,
    wachsam: stand?.wachsam ?? false,
    hinweise: stand?.hinweise ?? false,
    laeuft,
    maschine,
  });

  const partie = zuege.join(' ');
  useEffect(() => {
    if (!stand || !laeuft || ichDran) return undefined;
    let weg = false;
    const s = STUFEN[stand.stufe]!;
    const fen = verlauf(zuege).fens.at(-1)!;
    const frueh = Date.now();
    void (async () => {
      const alle = erlaubt(fen);
      const zug =
        Math.random() < s.zufall
          ? uci(alle[Math.floor(Math.random() * alle.length)]!)
          : (await maschine().rechnen({ fen, ...s.auftrag })).zug;
      // Ein Augenblick Bedenkzeit, sonst springt die Figur unter dem Finger.
      await new Promise((r) => setTimeout(r, Math.max(0, 600 - (Date.now() - frueh))));
      if (weg || !zug) return;
      setDenktNicht(false);
      setStand((alt) =>
        alt && alt.zuege.join(' ') === partie ? { ...alt, zuege: [...alt.zuege, zug] } : alt,
      );
    })().catch(() => {
      if (!weg) setDenktNicht(true);
    });
    return () => {
      weg = true;
    };
  }, [partie, laeuft, ichDran, stand?.stufe]);

  const neu = (farbe: Farbe) => {
    setStelle(null);
    setGezeigt(null);
    setDenktNicht(false);
    setStand({
      zuege: [],
      farbe,
      stufe,
      wachsam: stand?.wachsam ?? false,
      hinweise: stand?.hinweise ?? true,
      aufgegeben: false,
    });
  };

  const ergebnis = !stand
    ? ''
    : stand.aufgegeben
      ? tr('Du hast aufgegeben')
      : schluss?.matt
        ? ichDran
          ? tr('Der Computer hat gewonnen')
          : tr('Du hast gewonnen')
        : schluss
          ? tr('Unentschieden')
          : ichDran
            ? tr('Du bist am Zug')
            : tr('Der Computer überlegt …');

  return (
    <Screen title={tr('♟️ Schach gegen den Computer')} back="/spiele">
      {stand && (
        <div className="game-board-wrap">
          <Hinweise {...hilfe} />
          <PartieAnsicht
            zuege={zuege}
            unten={stand.farbe}
            onZug={
              laeuft && ichDran
                ? (zug) => setStand({ ...stand, zuege: [...zuege, zug] })
                : undefined
            }
            besser={hilfe.besser}
            stelle={stelle}
            onStelle={(zu) => {
              setGezeigt(null);
              setStelle(zu);
            }}
            pfeil={gezeigt?.bester}
          >
            <p
              className={`game-turn game-turn-${laeuft ? (ichDran ? 'turn' : 'wait') : 'done'}`}
              role="status"
            >
              {ergebnis}
            </p>
            {schluss && <p className="game-hint">{grundText(schluss.grund as SchachGrund)}</p>}
            {denktNicht && (
              <p className="sch-hinweis" role="alert">
                {tr(
                  'Der Computer kann nicht ziehen: Stockfish ließ sich nicht laden. Prüfe die Verbindung und öffne die Seite neu.',
                )}
              </p>
            )}
          </PartieAnsicht>
          {laeuft ? (
            <section className="card stack sch-hilfe" aria-label={tr('Hilfe')}>
              <Toggle
                label={tr('Auf heikle Züge hinweisen')}
                description={tr('Der Hinweis verrät nicht, welcher Zug gut ist.')}
                checked={stand.wachsam}
                onChange={(wachsam) => setStand({ ...stand, wachsam })}
              />
              <Toggle
                label={tr('Nach meinen Fehlern zeigen, was besser war')}
                description={tr('Der Zug bleibt bestehen.')}
                checked={stand.hinweise}
                onChange={(hinweise) => setStand({ ...stand, hinweise })}
              />
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setStand({ ...stand, aufgegeben: true })}
              >
                {tr('🏳️ Aufgeben')}
              </button>
            </section>
          ) : (
            zuege.length > 1 && (
              <Analyse
                key={partie}
                zuege={zuege}
                seiten={[
                  { farbe: stand.farbe, name: tr('Du') },
                  { farbe: stand.farbe === 'w' ? 'b' : 'w', name: tr('Computer') },
                ]}
                maschine={maschine}
                stelle={stelle}
                onZeigen={(z) => {
                  setStelle(z.nr);
                  brettZeigen();
                  setGezeigt(z);
                }}
              />
            )
          )}
        </div>
      )}
      {!laeuft && (
        <section className="card stack" data-testid="schach-neu">
          <h2 className="game-section-title">{tr('Neue Partie')}</h2>
          <div className="field">
            <label htmlFor="schach-stufe">{tr('Spielstärke')}</label>
            <select
              id="schach-stufe"
              className="select"
              value={stufe}
              onChange={(e) => setStufe(Number(e.target.value))}
            >
              {STUFEN.map((s, i) => (
                <option key={i} value={i}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-primary" onClick={() => neu('w')}>
              {tr('Mit Weiß spielen')}
            </button>
            <button type="button" className="btn" onClick={() => neu('b')}>
              {tr('Mit Schwarz spielen')}
            </button>
          </div>
        </section>
      )}
    </Screen>
  );
}
