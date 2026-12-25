import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { tr } from '../../../lib/sprache.js';
import { useMyId } from '../../../state/session.js';
import { Toggle } from '../../profile/Toggle.js';
import { angefangen, laden, neuePartie, speichern, STUFEN, type Vorgabe } from './computer.js';

type Farbwahl = Vorgabe['farbe'] | 'zufall';

/** „Spiel starten“ gegen den Computer: alles einstellen, dann ans Brett. */
export function ComputerWahl({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const ich = useMyId();
  const [alt] = useState(() => laden(ich));
  const [stufe, setStufe] = useState(alt?.stufe ?? 1);
  const [farbe, setFarbe] = useState<Farbwahl>('w');
  const [wachsam, setWachsam] = useState(alt?.wachsam ?? false);
  const [hinweise, setHinweise] = useState(alt?.hinweise ?? true);

  const ansBrett = () => {
    onClose();
    navigate('/spiele/schach/computer');
  };

  return (
    <div className="stack" data-testid="schach-computer-wahl">
      {angefangen(alt) && (
        <div className="stack">
          <p className="game-note">
            {tr('Du hast noch eine angefangene Partie. Eine neue ersetzt sie.')}
          </p>
          <button type="button" className="btn btn-block" onClick={ansBrett}>
            {tr('Angefangene Partie weiterspielen')}
          </button>
        </div>
      )}
      <div className="field">
        <label htmlFor="game-schach-stufe">{tr('Spielstärke')}</label>
        <select
          id="game-schach-stufe"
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
      <div className="field">
        <label htmlFor="game-schach-farbe">{tr('Deine Farbe')}</label>
        <select
          id="game-schach-farbe"
          className="select"
          value={farbe}
          onChange={(e) => setFarbe(e.target.value as Farbwahl)}
        >
          <option value="w">{tr('Weiß – du beginnst')}</option>
          <option value="b">{tr('Schwarz')}</option>
          <option value="zufall">{tr('Zufall')}</option>
        </select>
      </div>
      <Toggle
        label={tr('Auf heikle Züge hinweisen')}
        description={tr('Der Hinweis verrät nicht, welcher Zug gut ist.')}
        checked={wachsam}
        onChange={setWachsam}
      />
      <Toggle
        label={tr('Nach meinen Fehlern zeigen, was besser war')}
        description={tr('Der Zug bleibt bestehen.')}
        checked={hinweise}
        onChange={setHinweise}
      />
      <button
        type="button"
        className="btn btn-primary btn-block"
        onClick={() => {
          const seite = farbe === 'zufall' ? (Math.random() < 0.5 ? 'w' : 'b') : farbe;
          speichern(ich, neuePartie({ farbe: seite, stufe, wachsam, hinweise }));
          ansBrett();
        }}
      >
        {tr('Spiel starten')}
      </button>
    </div>
  );
}
