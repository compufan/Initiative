import { useState } from 'react';
import { Sheet } from '../../components/Sheet.js';
import { gebiet, tr } from '../../lib/sprache.js';
import { useGruppenanruf } from '../gruppenanruf/gruppenanruf.js';
import { useUeberAnruf } from '../gruppenanruf/ueberAnruf.js';
import { MitschriftBlatt, RechtText } from './MitschriftBlatt.js';
import {
  bitteBeantworten,
  fensterBeiseite,
  protokollAntworten,
  protokollInDenChat,
  protokollVerwerfen,
  useMitschrift,
  zeileAendern,
  zeileLoeschen,
  entwurfZusammenfassen,
  zusammenfassenAbbrechen,
  zusammenfassungAendern,
} from './mitschrift.js';

/** „X möchte Untertitel – für deine Stimme einschalten?“ */
function BitteFrage() {
  const bitte = useMitschrift((s) => s.bitte);
  useUeberAnruf(bitte !== null);
  return (
    <Sheet
      open={bitte !== null}
      onClose={() => bitteBeantworten(false)}
      title={tr('Untertitel einschalten?')}
    >
      {bitte && (
        <div className="stack mts-fenster" data-testid="untertitel-bitte">
          <p>
            {tr('{name} möchte Untertitel – für deine Stimme einschalten?', { name: bitte.name })}
          </p>
          <p className="prf-hint">
            {tr(
              'Dein Gerät schreibt dann mit, was du sagst, und schickt nur den Text an alle im Anruf. Du kannst es jederzeit ausschalten. Sagst du Nein, fragt in diesem Anruf niemand mehr.',
            )}
          </p>
          <div className="row mts-reihe">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => bitteBeantworten(true)}
            >
              {tr('Einschalten')}
            </button>
            <button type="button" className="btn" onClick={() => bitteBeantworten(false)}>
              {tr('Nein')}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

/** Die Frage an alle, bevor irgendetwas mitgeschrieben wird. */
function ZustimmungsFrage() {
  const p = useMitschrift((s) => s.protokoll);
  const beiseite = useMitschrift((s) => s.beiseite);
  const gast = useMitschrift((s) => s.lage?.gast ?? false);
  const verschluesselt = useGruppenanruf((s) => s.verschluesselt);
  const kannServer = p?.server != null && !verschluesselt;
  const offen = p !== null && p.meineAntwort === 'offen' && p.status !== 'beendet' && !beiseite;
  useUeberAnruf(offen);
  return (
    <Sheet
      open={offen}
      // Wegwischen ist keine Antwort: Gefragt bleibt gefragt, mitgeschrieben wird nichts.
      onClose={() => fensterBeiseite(true)}
      title={tr('Protokoll – bist du einverstanden?')}
    >
      {p && (
        <div className="stack mts-fenster" data-testid="protokoll-frage">
          <p>
            {tr(
              '{name} möchte ein Protokoll dieses Anrufs. Dein Gerät schreibt dann mit, was du sagst, und schickt den Text an {name}. Ton wird nicht aufgenommen.',
              { name: p.starterName },
            )}
          </p>
          {kannServer && (
            <p data-testid="protokoll-server-frage">
              <strong>{tr('Genauer mit unserem Server:')}</strong>{' '}
              {tr(
                '{name} möchte außerdem, dass unser Server mithilft. Dann schickt dein Gerät auch den Ton deiner Sätze dorthin. Er wird nur im Arbeitsspeicher in Text umgewandelt und sofort verworfen. Das geschieht nur, wenn alle genau dem zustimmen – sonst bleibt der Ton auf den Geräten.',
                { name: p.starterName },
              )}
            </p>
          )}
          <p>
            {gast
              ? tr(
                  '{name} kann es danach in einen Chat stellen, in dem DU NICHT BIST: Du siehst es dort nicht, aber alle in diesem Chat können lesen, was du gesagt hast.',
                  { name: p.starterName },
                )
              : tr(
                  '{name} kann es danach in euren Chat stellen. Dort können es alle lesen, die im Chat sind.',
                  { name: p.starterName },
                )}
          </p>
          {p.kurz && !verschluesselt && (
            <p data-testid="protokoll-kurz-hinweis">
              {tr(
                'Der fertige Text kann danach von einem Sprachmodell auf unserem Server zusammengefasst werden. Er wird dort nicht gespeichert.',
              )}
            </p>
          )}
          <p>
            {tr(
              'Mitgeschrieben wird erst, wenn alle zugestimmt haben. Du kannst deine Zustimmung im Anruf jederzeit zurückziehen und deine Zeilen löschen lassen.',
            )}
          </p>
          {verschluesselt && (
            <p className="prf-hint">
              {tr('Der Text geht verschlüsselt durch den Anruf, der Server kann ihn nicht lesen.')}
            </p>
          )}
          <div className="row mts-reihe">
            {kannServer && (
              <button type="button" className="btn" onClick={() => protokollAntworten(true, true)}>
                {tr('Ja, auch mit dem Server')}
              </button>
            )}
            <button
              type="button"
              className={kannServer ? 'btn' : 'btn btn-primary'}
              onClick={() => protokollAntworten(true)}
            >
              {kannServer ? tr('Ja, aber nur auf den Geräten') : tr('Ich stimme zu')}
            </button>
            <button type="button" className="btn" onClick={() => protokollAntworten(false)}>
              {tr('Nein, kein Protokoll')}
            </button>
          </div>
          <RechtText server={kannServer} />
        </div>
      )}
    </Sheet>
  );
}

/** Der Entwurf – nur bei dem, der das Protokoll geführt hat. */
function Entwurf() {
  const p = useMitschrift((s) => s.fuehrung);
  const beiseite = useMitschrift((s) => s.beiseite);
  const kurzLaeuft = useMitschrift((s) => s.kurzLaeuft);
  const imAnruf = useMitschrift((s) => s.lage !== null);
  const [sicher, setSicher] = useState(false);
  const fertig = p !== null && p.status === 'beendet';
  const offen = fertig && !beiseite;
  useUeberAnruf(offen);
  if (!fertig) return null;
  const leer = !p.zeilen.some((z) => z.text.trim());
  return (
    <>
      {beiseite && !imAnruf && (
        <button
          type="button"
          className="mts-entwurf-knopf btn btn-primary"
          onClick={() => fensterBeiseite(false)}
        >
          {tr('📝 Protokoll-Entwurf')}
        </button>
      )}
      <Sheet
        open={offen}
        onClose={() => fensterBeiseite(true)}
        title={tr('Entwurf des Protokolls')}
      >
        <div className="stack mts-fenster" data-testid="protokoll-entwurf">
          {p.grund && <p role="status">{p.grund}</p>}
          <p className="prf-hint">
            {tr(
              'Nur auf diesem Gerät und nur, bis du die App schließt. Automatisch erkannt – lies es durch und verbessere, was falsch ist. Im Chat stehen dazu Zeit, wer dabei war und dass alle zugestimmt haben.',
            )}
          </p>
          <p>
            {tr('Dabei: {namen}', {
              namen: Object.values(p.beteiligte)
                .map((b) => b.name)
                .join(', '),
            })}
          </p>
          <div className="row mts-reihe">
            <button
              type="button"
              className="btn btn-primary"
              disabled={leer}
              onClick={() => void protokollInDenChat()}
            >
              {tr('In den Chat stellen')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (sicher) protokollVerwerfen();
                setSicher(!sicher);
              }}
            >
              {sicher ? tr('Wirklich verwerfen?') : tr('Verwerfen')}
            </button>
          </div>
          {p.kurz && !leer && p.zusammenfassung === null && (
            <div className="stack" data-testid="protokoll-kurz">
              <button
                type="button"
                className="btn"
                onClick={() =>
                  kurzLaeuft ? zusammenfassenAbbrechen() : void entwurfZusammenfassen()
                }
              >
                {kurzLaeuft ? tr('Zusammenfassen abbrechen') : tr('✨ Zusammenfassen (Test)')}
              </button>
              <p className="prf-hint" role="status">
                {kurzLaeuft
                  ? tr(
                      'Unser Server fasst zusammen. Das dauert einige Minuten; lass die App offen.',
                    )
                  : tr(
                      'Ein kleines Sprachmodell auf unserem Server schreibt Beschlüsse und Aufgaben heraus. Es macht Fehler, zum Beispiel bei der Frage, wer was übernimmt. Verbessere zuerst den Wortlaut.',
                    )}
              </p>
            </div>
          )}
          {p.zusammenfassung !== null && (
            <div className="stack">
              <label className="mts-entwurf-wer" htmlFor="protokoll-zusammenfassung">
                {tr('Zusammenfassung – bitte prüfen')}
              </label>
              <textarea
                id="protokoll-zusammenfassung"
                className="input"
                rows={12}
                value={p.zusammenfassung}
                onChange={(e) => zusammenfassungAendern(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => zusammenfassungAendern(null)}
              >
                {tr('Zusammenfassung entfernen')}
              </button>
            </div>
          )}
          {p.zeilen.length === 0 && <p>{tr('Es sind keine Zeilen mehr übrig.')}</p>}
          <ul className="mts-entwurf">
            {p.zeilen.map((z) => (
              <li key={z.id}>
                <span className="mts-entwurf-wer">
                  {new Date(z.zeit).toLocaleTimeString(gebiet(), {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  · {z.name}
                </span>
                <textarea
                  className="input"
                  rows={Math.min(6, Math.ceil(z.text.length / 45) || 1)}
                  value={z.text}
                  aria-label={tr('Was {name} gesagt hat', { name: z.name })}
                  onChange={(e) => zeileAendern(z.id, e.target.value)}
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={tr('Zeile löschen')}
                  onClick={() => zeileLoeschen(z.id)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </div>
      </Sheet>
    </>
  );
}

export function MitschriftFenster() {
  return (
    <>
      <MitschriftBlatt />
      <BitteFrage />
      <ZustimmungsFrage />
      <Entwurf />
    </>
  );
}
