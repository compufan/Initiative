import { useEffect, useState } from 'react';
import type { MailEinstellungen, SelfUserDto, TerminMail } from '@initiative/shared';
import { api } from '../../lib/api.js';
import { useSession } from '../../state/session.js';
import { toast } from '../../state/ui.js';
import { Toggle } from './Toggle.js';
import { errorMessage, patchMe } from './helpers.js';
import {
  mailEinstellungen,
  mailPatch,
  TERMIN_WAHL,
  WOCHENTAGE,
  zusammenfassungZeit,
} from './mailEinstellungen.js';
import { tr } from '../../lib/sprache.js';

/**
 * Einstellungen → E-Mails: welche Mails ausser den Sicherheitshinweisen
 * kommen.
 *
 * Sicherheitshinweise (neues Gerät, Passwort, Adresse, Passkey) stehen als
 * fester Schalter da – sichtbar, aber nicht abschaltbar: Wer sein Konto
 * verliert, soll es erfahren. Alles andere beginnt aus und geht nur an eine
 * bestätigte Adresse.
 */
interface Props {
  /** Für Tests; sonst fragt die Karte den Server. */
  istAdmin?: boolean;
  /** Für Tests (Rendern ohne Browser liest den Sitzungszustand nicht). */
  nutzer?: SelfUserDto | null;
}

export function EmailEinstellungenCard({ istAdmin, nutzer }: Props) {
  const sitzung = useSession((state) => state.user);
  const user = nutzer !== undefined ? nutzer : sitzung;
  const einstellungen = mailEinstellungen(user);
  const [pending, setPending] = useState<keyof MailEinstellungen | null>(null);
  const [admin, setAdmin] = useState(istAdmin ?? false);

  useEffect(() => {
    if (istAdmin !== undefined) return undefined;
    let aktiv = true;
    void api.admin
      .status()
      .then((status) => {
        if (aktiv) setAdmin(status.isAdmin);
      })
      .catch(() => undefined);
    return () => {
      aktiv = false;
    };
  }, [istAdmin]);

  if (!user) return null;
  const bestaetigt = Boolean(user.email && user.emailBestaetigt);

  async function speichern(aenderung: Partial<MailEinstellungen>) {
    const schluessel = Object.keys(aenderung)[0] as keyof MailEinstellungen;
    setPending(schluessel);
    try {
      await patchMe({ settings: { mail: mailPatch(einstellungen, aenderung) } });
    } catch (error) {
      toast(errorMessage(error, tr('Einstellung konnte nicht gespeichert werden')), 'error');
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="card stack" id="emails" aria-labelledby="prf-emails-title">
      <h2 className="prf-block-title" id="prf-emails-title">
        {tr('E-Mails')}
      </h2>
      {bestaetigt ? (
        <p className="prf-hint">
          {tr(
            'Mails gehen nur an deine bestätigte Adresse {email}. Abbestellen kannst du hier jederzeit – jede Mail hat dafür auch einen Link.',
            { email: user.email },
          )}
        </p>
      ) : (
        <div className="prf-note is-warn" role="status">
          <strong>{tr('Noch keine bestätigte Adresse')}</strong>
          <p className="prf-hint">
            {tr(
              'Ohne bestätigte E-Mail-Adresse kommt keine Mail. Trag sie oben unter „E-Mail-Adresse“ ein und klick auf den Link, den wir dir schicken. Deine Auswahl hier gilt dann sofort.',
            )}
          </p>
        </div>
      )}
      <div className="prf-toggles">
        <Toggle
          label={tr('Sicherheitshinweise')}
          description={tr('Neues Gerät, Passwort oder Adresse geändert, Passkey – immer an')}
          checked
          disabled
          onChange={() => undefined}
        />
      </div>
      <label className="field">
        <span className="field-label">
          {tr('Termineinladungen per E-Mail (mit Kalenderdatei)')}
        </span>
        <select
          className="input"
          value={einstellungen.termine}
          disabled={pending === 'termine'}
          onChange={(event) => void speichern({ termine: event.target.value as TerminMail })}
        >
          {TERMIN_WAHL.map((wahl) => (
            <option key={wahl.wert} value={wahl.wert}>
              {wahl.text}
            </option>
          ))}
        </select>
        <span className="prf-hint">
          {tr(
            '„Selten online“ heisst: seit mindestens 7 Tagen nicht in der App. Änderungen und Absagen kommen dann auch per Mail, damit dein Kalender stimmt.',
          )}
        </span>
      </label>
      <div className="prf-toggles">
        <Toggle
          label={tr('Erinnerungen vor Terminen')}
          description={tr(
            'Zusätzlich zur Mitteilung, zur im Termin eingestellten Zeit – und vor Rückgaben aus der Ausleihe',
          )}
          checked={einstellungen.erinnerungen}
          busy={pending === 'erinnerungen'}
          onChange={(next) => void speichern({ erinnerungen: next })}
        />
        <Toggle
          label={tr('Wöchentliche Zusammenfassung')}
          description={
            einstellungen.zusammenfassung
              ? tr('Ungelesenes {zusammenfassungZeit} – nur wenn es etwas gibt', {
                  zusammenfassungZeit: zusammenfassungZeit(
                    einstellungen.zusammenfassungTag,
                    einstellungen.zusammenfassungStunde,
                  ),
                })
              : tr('Ungelesene Nachrichten einmal pro Woche – für Gelegenheitsnutzer')
          }
          checked={einstellungen.zusammenfassung}
          busy={pending === 'zusammenfassung'}
          onChange={(next) => void speichern({ zusammenfassung: next })}
        />
      </div>
      {einstellungen.zusammenfassung && (
        <div className="stack" data-testid="zusammenfassung-zeit">
          <div style={{ display: 'flex', gap: 8 }}>
            <label className="field" style={{ flex: 1 }}>
              <span className="field-label">{tr('Wochentag')}</span>
              <select
                className="input"
                value={einstellungen.zusammenfassungTag}
                onChange={(event) =>
                  void speichern({ zusammenfassungTag: Number(event.target.value) })
                }
              >
                {WOCHENTAGE.map((name, index) => (
                  <option key={name} value={index + 1}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" style={{ flex: 1 }}>
              <span className="field-label">{tr('Uhrzeit')}</span>
              <select
                className="input"
                value={einstellungen.zusammenfassungStunde}
                onChange={(event) =>
                  void speichern({ zusammenfassungStunde: Number(event.target.value) })
                }
              >
                {Array.from({ length: 24 }, (_, stunde) => (
                  <option
                    key={stunde}
                    value={stunde}
                  >{`${String(stunde).padStart(2, '0')}:00`}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="prf-toggles">
            <Toggle
              label={tr('Nur Anzahlen')}
              description={tr(
                'Keine Textvorschau in der Mail. Ohne Vorschau in Mitteilungen gilt das ohnehin.',
              )}
              checked={einstellungen.zusammenfassungNurAnzahl}
              busy={pending === 'zusammenfassungNurAnzahl'}
              onChange={(next) => void speichern({ zusammenfassungNurAnzahl: next })}
            />
          </div>
        </div>
      )}
      <div className="prf-toggles">
        <Toggle
          label={tr('Ausgaben zum Monatsende')}
          description={tr('Am Monatsersten: wer wem noch wie viel schuldet, je Chat')}
          checked={einstellungen.ausgaben}
          busy={pending === 'ausgaben'}
          onChange={(next) => void speichern({ ausgaben: next })}
        />
        <Toggle
          label={tr('Mails von Bots')}
          description={tr('Wenn ein Bot in einem deiner Chats „E-Mail senden“ nutzt')}
          checked={einstellungen.bots ?? true}
          busy={pending === 'bots'}
          onChange={(next) => void speichern({ bots: next })}
        />
        <Toggle
          label={tr('Mitgliedsbeiträge')}
          description={tr(
            'Erinnerung an offene Beiträge und – für Kassenwarte – der Wochenbericht, wenn die Kasse der Gruppe Mails eingeschaltet hat',
          )}
          checked={einstellungen.beitraege ?? true}
          busy={pending === 'beitraege'}
          onChange={(next) => void speichern({ beitraege: next })}
        />
        <Toggle
          label={tr('Rundmails aus Gruppen')}
          description={tr(
            'Ankündigungen, die Admins einer Gruppe per Mail schicken – je Gruppe auch in der Gruppenverwaltung abbestellbar',
          )}
          checked={einstellungen.rundmails ?? true}
          busy={pending === 'rundmails'}
          onChange={(next) => void speichern({ rundmails: next })}
        />
        {admin && (
          <Toggle
            label={tr('Verwaltung')}
            description={tr(
              'Meldungen, Beitrittsanfragen, Platte fast voll, gescheiterte Sicherung, Storage Box',
            )}
            checked={einstellungen.verwaltung}
            busy={pending === 'verwaltung'}
            onChange={(next) => void speichern({ verwaltung: next })}
          />
        )}
      </div>
    </section>
  );
}
