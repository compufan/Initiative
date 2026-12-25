import { useState, type FormEvent } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { tr } from '../../lib/sprache.js';

/**
 * „Bestätige mit deinem Passwort“ – vor Schritten, die ein Konto dauerhaft
 * übernehmen könnten. Ein entsperrtes Handy allein genügt dann nicht.
 */
export function PasswortDialog({
  titel,
  text,
  knopf,
  gefahr = false,
  busy,
  onAbbrechen,
  onBestaetigt,
}: {
  titel: string;
  text: string;
  knopf: string;
  gefahr?: boolean;
  busy: boolean;
  onAbbrechen: () => void;
  onBestaetigt: (passwort: string) => void;
}) {
  const [passwort, setPasswort] = useState('');
  return (
    <Sheet open onClose={onAbbrechen} variant="modal" title={titel}>
      <form
        className="stack"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onBestaetigt(passwort);
        }}
      >
        <p className="prf-hint">{text}</p>
        <div className="field">
          <label htmlFor="passwort-bestaetigen">{tr('Dein Passwort')}</label>
          <input
            id="passwort-bestaetigen"
            className="input"
            type="password"
            autoComplete="current-password"
            required
            autoFocus
            value={passwort}
            onChange={(event) => setPasswort(event.target.value)}
          />
        </div>
        <div className="prf-dialog-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onAbbrechen}>
            {tr('Abbrechen')}
          </button>
          <button
            type="submit"
            className={`btn ${gefahr ? 'btn-danger' : 'btn-primary'}`}
            disabled={busy}
          >
            {knopf}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
