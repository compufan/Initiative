import { useState } from 'react';
import type { ConversationDto } from '@initiative/shared';
import { Sheet } from '../../components/Sheet.js';
import { ApiError } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { EVENT_COLORS } from '../calendar/helpers.js';
import { Toggle } from '../profile/Toggle.js';
import { kalenderAboApi, type AboDto } from './kalenderAboApi.js';
import { abgerufenText, adresseFehler } from './logik.js';
import { aboGeaendert, ebeneUmschalten, useAbosImChat } from './useKalenderAbos.js';
import '../calendar/styles.css';
import './kalenderAbos.css';

function fehlertext(fehler: unknown, sonst: string): string {
  if (fehler instanceof ApiError && fehler.isOffline) return 'Keine Verbindung';
  if (fehler instanceof Error && fehler.message) return fehler.message;
  return sonst;
}

/**
 * Öffentliche Kalender einer Gruppe: Feiertage, Schulferien, Spielpläne.
 * Admins und die Terminverwaltung abonnieren; jedes Mitglied blendet eine
 * Ebene für sich aus.
 */
export function KalenderAbosSheet({
  open,
  chat,
  onClose,
}: {
  open: boolean;
  chat: ConversationDto;
  onClose: () => void;
}) {
  const { liste, neuLaden } = useAbosImChat(chat.id, open);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [farbe, setFarbe] = useState(EVENT_COLORS[4]!.value);
  const [busy, setBusy] = useState(false);
  const darf = liste?.darfVerwalten ?? false;
  const voll = liste ? liste.abos.length >= liste.max : false;

  async function ausfuehren(arbeit: () => Promise<unknown>, sonst: string): Promise<boolean> {
    setBusy(true);
    try {
      await arbeit();
      aboGeaendert();
      neuLaden();
      return true;
    } catch (fehler) {
      toast(fehlertext(fehler, sonst), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function abonnieren() {
    const fehler = adresseFehler(url);
    if (fehler) {
      toast(fehler, 'error');
      return;
    }
    const ok = await ausfuehren(
      () =>
        kalenderAboApi.anlegen(chat.id, {
          url: url.trim(),
          farbe,
          ...(name.trim() ? { name: name.trim() } : {}),
        }),
      'Der Kalender wurde nicht abonniert',
    );
    if (ok) {
      setUrl('');
      setName('');
      toast('Kalender abonniert', 'success');
    }
  }

  function entfernen(abo: AboDto) {
    if (
      !window.confirm(`„${abo.name}“ nicht mehr abonnieren? Die Termine verschwinden für alle.`)
    ) {
      return;
    }
    void ausfuehren(() => kalenderAboApi.loeschen(abo.id), 'Das hat nicht geklappt');
  }

  return (
    <Sheet open={open} onClose={onClose} title="Abonnierte Kalender">
      <div className="stack" data-testid="kalender-abos-sheet">
        <p className="muted" style={{ fontSize: '0.85rem' }}>
          Öffentliche Kalender – Feiertage, Schulferien, der Spielplan des Vereins – als eigene,
          farbige Ebene im Kalender der Gruppe. Nur lesend, alle sechs Stunden frisch. Sie melden
          sich nie von selbst; eine Erinnerung gibt es nur, wenn du sie an einem Termin einstellst.
        </p>

        {!liste && <p className="muted">Wird geladen …</p>}
        {liste && liste.abos.length === 0 && (
          <p className="muted">Diese Gruppe hat noch keinen Kalender abonniert.</p>
        )}

        {liste?.abos.map((abo) => (
          <section key={abo.id} className="abo-karte" aria-label={abo.name}>
            <div className="abo-kopf">
              <span className="abo-punkt" style={{ background: abo.farbe }} aria-hidden="true" />
              <strong className="truncate">{abo.name}</strong>
            </div>
            <span className="muted" style={{ fontSize: '0.8rem' }}>
              {abo.anzahl === 1 ? '1 Termin' : `${abo.anzahl} Termine`} ·{' '}
              {abgerufenText(abo.abgerufenAt)}
            </span>
            {abo.fehler && (
              <span className="abo-fehler" role="status">
                Zuletzt nicht abrufbar: {abo.fehler}
              </span>
            )}
            {abo.url && (
              <span className="muted abo-adresse" title={abo.url}>
                {abo.url}
              </span>
            )}
            <Toggle
              label="Für mich ausblenden"
              checked={abo.ausgeblendet}
              disabled={busy}
              onChange={(an) =>
                void ausfuehren(() => ebeneUmschalten(abo, an), 'Das hat nicht geklappt')
              }
            />
            {darf && (
              <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={() =>
                    void ausfuehren(
                      () => kalenderAboApi.aktualisieren(abo.id),
                      'Der Kalender wurde nicht abgerufen',
                    )
                  }
                >
                  ↻ Jetzt abrufen
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={busy}
                  onClick={() => entfernen(abo)}
                >
                  Entfernen
                </button>
              </div>
            )}
          </section>
        ))}

        {liste && !darf && (
          <p className="muted" style={{ fontSize: '0.8rem' }}>
            Kalender abonnieren dürfen Admins und wer das Amt „Terminverwaltung“ hat.
          </p>
        )}

        {darf && !voll && (
          <section className="stack" aria-label="Kalender abonnieren">
            <span className="msg-info-label">Kalender abonnieren</span>
            <div className="field">
              <label htmlFor="abo-url">Adresse (https oder webcal)</label>
              <input
                id="abo-url"
                className="input"
                inputMode="url"
                autoComplete="off"
                value={url}
                placeholder="webcal://… oder https://….ics"
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="abo-name">Name (optional)</label>
              <input
                id="abo-name"
                className="input"
                value={name}
                maxLength={80}
                placeholder="sonst der Name aus dem Kalender"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="field">
              <span className="cal-field-label">Farbe der Ebene</span>
              <div className="cal-color-row">
                {EVENT_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    className={`cal-color ${farbe === c.value ? 'is-active' : ''}`}
                    style={{ background: c.value }}
                    aria-pressed={farbe === c.value}
                    aria-label={c.label}
                    onClick={() => setFarbe(c.value)}
                  />
                ))}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={busy || !url.trim()}
              onClick={() => void abonnieren()}
            >
              {busy ? 'Wird abgerufen …' : 'Abonnieren'}
            </button>
            <span className="muted" style={{ fontSize: '0.78rem' }}>
              Private Kalender gehören nicht hierher: Alle in der Gruppe sehen die Termine. In euer
              eigenes Kalender-Abo (ICS) kommen sie nicht.
            </span>
          </section>
        )}
        {darf && voll && (
          <p className="muted">Mehr als {liste?.max} Kalender kann eine Gruppe nicht abonnieren.</p>
        )}
      </div>
    </Sheet>
  );
}
