import { useCallback, useEffect, useState } from 'react';
import { Spinner } from '../../components/Feedback.js';
import { uebersichtApi, type UebersichtDto } from '../../lib/uebersichtApi.js';
import { errorMessage } from './helpers.js';
import { DIENST_NAME, SICHERUNG_ART, ZUSTAND_TEXT, groesse, vorZeit } from './uebersichtFormat.js';
import './uebersicht.css';
import { gebiet, tr } from '../../lib/sprache.js';
import { trx } from '../../lib/trx.js';

/** So oft wird nachgeladen, solange die Seite offen und sichtbar ist. */
const TAKT_MS = 30_000;

/** Zustandszeichen: nie Farbe allein – immer Symbol und Wort dazu. */
const ZEICHEN: Record<string, string> = {
  ok: '✓',
  gestoert: '✗',
  fehlt: '✗',
  aus: '–',
  nichtEingerichtet: '–',
  unbekannt: '…',
};

function Zahl({ wert, label }: { wert: string | number; label: string }) {
  return (
    <div className="ueb-zahl">
      <strong>{typeof wert === 'number' ? wert.toLocaleString(gebiet()) : wert}</strong>
      <span>{label}</span>
    </div>
  );
}

function Zustand({ zustand }: { zustand: string }) {
  return (
    <span className={`ueb-zustand is-${zustand}`}>
      <span aria-hidden="true">{ZEICHEN[zustand] ?? '•'}</span>
      {ZUSTAND_TEXT[zustand] ?? zustand}
    </span>
  );
}

/** Was jetzt Aufmerksamkeit braucht – oben, in Worten. */
function probleme(d: UebersichtDto): string[] {
  const liste: string[] = [];
  if (d.sicherung.zustand === 'fehlt')
    liste.push(
      tr('Letzte Sicherung {vorZeit} – überfällig.', { vorZeit: vorZeit(d.sicherung.letzteAt) }),
    );
  if (d.sicherung.zustand === 'gestoert') liste.push(tr('Die letzte Sicherung ist gescheitert.'));
  const p = d.speicher.platte;
  if (p && p.prozent >= p.warnungAb)
    liste.push(tr('Platte zu {prozent} % belegt.', { prozent: p.prozent }));
  if (d.speicher.storageBox.eingerichtet && !d.speicher.storageBox.erreichbar)
    liste.push(tr('Die Storage Box antwortet nicht.'));
  for (const dienst of d.dienste) {
    if (dienst.zustand === 'gestoert')
      liste.push(`${DIENST_NAME[dienst.name] ?? dienst.name}: ${dienst.detail}.`);
  }
  if (d.fehler.error15min >= d.fehler.schwelle)
    liste.push(
      tr('{error15min} Fehler in den letzten 15 Minuten.', { error15min: d.fehler.error15min }),
    );
  return liste;
}

/**
 * Verwaltung → Übersicht: Nutzer, Speicher, Dienste, Sicherung, Fehler.
 *
 * Lädt alle 30 Sekunden nach, aber nur, solange der Tab sichtbar ist.
 * Fehlendes (keine Storage Box, alte Host-Skripte) steht als „nicht
 * eingerichtet“ da, nie als Fehler.
 */
export function AdminUebersicht() {
  const [daten, setDaten] = useState<UebersichtDto | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [laedt, setLaedt] = useState(false);

  const laden = useCallback(async () => {
    setLaedt(true);
    try {
      setDaten(await uebersichtApi.laden());
      setFehler(null);
    } catch (error) {
      setFehler(errorMessage(error, tr('Übersicht konnte nicht geladen werden')));
    } finally {
      setLaedt(false);
    }
  }, []);

  useEffect(() => {
    void laden();
    const takt = window.setInterval(() => {
      if (document.visibilityState === 'visible') void laden();
    }, TAKT_MS);
    const sichtbar = () => {
      if (document.visibilityState === 'visible') void laden();
    };
    document.addEventListener('visibilitychange', sichtbar);
    return () => {
      window.clearInterval(takt);
      document.removeEventListener('visibilitychange', sichtbar);
    };
  }, [laden]);

  // Mit Instanzen sieht ein Instanz-Admin nur die Zahlen seiner Instanz –
  // Speicher, Dienste, Mail und Sicherung sind Sache der globalen Admins.
  const nurInstanz = (daten as { nurInstanz?: boolean } | null)?.nurInstanz === true;
  const offen = daten && !nurInstanz ? probleme(daten) : [];

  return (
    <section className="card stack" aria-labelledby="adm-ueb-title" data-testid="admin-uebersicht">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h2 className="prf-block-title" id="adm-ueb-title">
          {tr('Übersicht')}
        </h2>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={laedt}
          onClick={() => void laden()}
        >
          {laedt ? tr('Lädt …') : tr('Aktualisieren')}
        </button>
      </div>
      {fehler && <p className="prf-error">{fehler}</p>}
      {!daten ? (
        !fehler && <Spinner label={tr('Übersicht wird geladen …')} />
      ) : nurInstanz ? (
        <div className="ueb-zahlen">
          <Zahl wert={daten.nutzer.aktiv24h} label={tr('aktiv (24 h)')} />
          <Zahl wert={daten.nutzer.aktiv7d} label={tr('aktiv (7 Tage)')} />
          <Zahl wert={daten.nutzer.aktiv30d} label={tr('aktiv (30 Tage)')} />
          <Zahl wert={daten.nutzer.gesamt} label={tr('Konten')} />
          <Zahl wert={daten.nutzer.neu7d} label={tr('neu (7 Tage)')} />
          <Zahl wert={daten.nutzer.neu30d} label={tr('neu (30 Tage)')} />
        </div>
      ) : (
        <>
          <p className="prf-hint" aria-live="polite">
            {tr('Stand {erstelltAt} · aktualisiert sich alle 30 Sekunden', {
              erstelltAt: new Date(daten.erstelltAt).toLocaleTimeString(gebiet()),
            })}
          </p>
          {offen.length > 0 ? (
            <div className="prf-note is-warn" role="status">
              <strong>{tr('Braucht Aufmerksamkeit')}</strong>
              <ul className="ueb-liste">
                {offen.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="prf-note is-ok">
              <strong>{tr('Alles im grünen Bereich')}</strong>
            </div>
          )}
          {daten.nutzer.alarmEmpfaenger === 0 && (
            <p className="prf-hint">
              {tr(
                'Alarm-Mails erreichen gerade niemanden: Dafür braucht ein Admin eine bestätigte E-Mail-Adresse und den Schalter „Verwaltung“ unter Einstellungen → E-Mails.',
              )}
            </p>
          )}
          <h3 className="ueb-titel">{tr('Nutzer')}</h3>
          <div className="ueb-zahlen">
            <Zahl wert={daten.nutzer.aktiv24h} label={tr('aktiv (24 h)')} />
            <Zahl wert={daten.nutzer.aktiv7d} label={tr('aktiv (7 Tage)')} />
            <Zahl wert={daten.nutzer.aktiv30d} label={tr('aktiv (30 Tage)')} />
            <Zahl wert={daten.nutzer.gesamt} label={tr('Konten')} />
            <Zahl wert={daten.nutzer.neu7d} label={tr('neu (7 Tage)')} />
            <Zahl wert={daten.nutzer.neu30d} label={tr('neu (30 Tage)')} />
          </div>
          <h3 className="ueb-titel">{tr('Speicher')}</h3>
          {daten.speicher.platte ? (
            <div className="stack" style={{ gap: 4 }}>
              <label className="prf-hint" htmlFor="ueb-platte">
                {tr(
                  'Platte des Servers: {groesse} belegt, {groesse2} frei ({prozent} %, Warnung ab {warnungAb} %)',
                  {
                    groesse: groesse(daten.speicher.platte.belegtBytes),
                    groesse2: groesse(daten.speicher.platte.freiBytes),
                    prozent: daten.speicher.platte.prozent,
                    warnungAb: daten.speicher.platte.warnungAb,
                  },
                )}
              </label>
              <meter
                id="ueb-platte"
                className="ueb-meter"
                min={0}
                max={100}
                high={daten.speicher.platte.warnungAb}
                optimum={0}
                value={daten.speicher.platte.prozent}
              >
                {daten.speicher.platte.prozent}%
              </meter>
            </div>
          ) : (
            <p className="prf-hint">{tr('Plattenbelegung nicht lesbar.')}</p>
          )}
          <div className="ueb-zahlen">
            <Zahl
              wert={groesse(daten.speicher.warm.bytes)}
              label={tr('Server (warm) · {anzahl} Dateien', {
                anzahl: daten.speicher.warm.anzahl.toLocaleString(gebiet()),
              })}
            />
            <Zahl
              wert={groesse(daten.speicher.fern.bytes)}
              label={tr('Storage Box (fern) · {anzahl} Dateien', {
                anzahl: daten.speicher.fern.anzahl.toLocaleString(gebiet()),
              })}
            />
            <Zahl wert={groesse(daten.speicher.datenbankBytes)} label={tr('Datenbank')} />
          </div>
          <ul className="ueb-liste prf-hint">
            <li>
              {!daten.speicher.storageBox.eingerichtet
                ? tr('Storage Box: nicht eingerichtet')
                : daten.speicher.storageBox.erreichbar
                  ? daten.speicher.storageBox.freiBytes != null
                    ? tr('Storage Box: erreichbar · {groesse} frei von {groesse2}', {
                        groesse: groesse(daten.speicher.storageBox.freiBytes),
                        groesse2: groesse(daten.speicher.storageBox.gesamtBytes),
                      })
                    : tr('Storage Box: erreichbar')
                  : daten.speicher.storageBox.freiBytes != null
                    ? tr('Storage Box: antwortet nicht · {groesse} frei von {groesse2}', {
                        groesse: groesse(daten.speicher.storageBox.freiBytes),
                        groesse2: groesse(daten.speicher.storageBox.gesamtBytes),
                      })
                    : tr('Storage Box: antwortet nicht')}
            </li>
            {daten.speicher.storageBox.eingerichtet && (
              <li>
                {tr('Warteschlangen: {anzahl} unterwegs zur Box', {
                  anzahl: daten.speicher.wandert.anzahl,
                })}
                {daten.speicher.auslagernBedarfBytes > 0 &&
                  tr(' · {groesse} müssen ausgelagert werden', {
                    groesse: groesse(daten.speicher.auslagernBedarfBytes),
                  })}{' '}
                {tr('· {rueckholenKandidaten} zum Zurückholen vorgemerkt', {
                  rueckholenKandidaten: daten.speicher.rueckholenKandidaten,
                })}
              </li>
            )}
            <li>
              {tr('Angefangene Uploads: {anzahl} ({groesse})', {
                anzahl: daten.speicher.offen.anzahl,
                groesse: groesse(daten.speicher.offen.bytes),
              })}
            </li>
          </ul>
          <h3 className="ueb-titel">{tr('Sicherung')}</h3>
          <p style={{ margin: 0 }}>
            <Zustand zustand={daten.sicherung.zustand} />
            {daten.sicherung.letzteAt && (
              <span className="prf-hint">
                {' '}
                {tr('· letzte {vorZeit}', { vorZeit: vorZeit(daten.sicherung.letzteAt) })}
              </span>
            )}
          </p>
          {daten.sicherung.zustand === 'nichtEingerichtet' && (
            <p className="prf-hint">
              {daten.sicherung.geheimnisGesetzt
                ? tr(
                    'Noch keine erfolgreiche Sicherung gemeldet. Das neue backup.sh meldet auch Erfolge – bis es auf dem Server liegt, steht hier nichts.',
                  )
                : tr(
                    'BETRIEB_GEHEIMNIS ist in der .env nicht gesetzt – ohne es kann backup.sh nichts melden.',
                  )}
            </p>
          )}
          {daten.sicherung.arten.length > 0 && (
            <ul className="ueb-liste prf-hint">
              {daten.sicherung.arten.map((art) => (
                <li key={art.art}>
                  {tr('{SICHERUNG_ART}: zuletzt gelungen {vorZeit}{letzterFehlschlagAt}', {
                    SICHERUNG_ART: SICHERUNG_ART[art.art] ?? art.art,
                    vorZeit: vorZeit(art.letzterErfolgAt),
                    letzterFehlschlagAt:
                      art.letzterFehlschlagAt &&
                      tr(' · zuletzt gescheitert {vorZeit}{wert}', {
                        vorZeit: vorZeit(art.letzterFehlschlagAt),
                        wert: art.hinweis ? ` (${art.hinweis})` : '',
                      }),
                  })}
                </li>
              ))}
            </ul>
          )}
          <h3 className="ueb-titel">{tr('Dienste')}</h3>
          <ul className="ueb-dienste">
            {daten.dienste.map((dienst) => (
              <li key={dienst.name}>
                <span>{DIENST_NAME[dienst.name] ?? dienst.name}</span>
                <Zustand zustand={dienst.zustand} />
                <span className="prf-hint">
                  {dienst.detail}
                  {dienst.zuletzt && ` · ${vorZeit(dienst.zuletzt)}`}
                </span>
              </li>
            ))}
          </ul>
          <p className="prf-hint">
            {daten.mail.aktiv
              ? tr(
                  'Mail-Warteschlange: {offen} offen ({faellig} fällig) · {gesendet24h} gesendet, {fehlgeschlagen24h} gescheitert in 24 h',
                  {
                    offen: daten.mail.offen,
                    faellig: daten.mail.faellig,
                    gesendet24h: daten.mail.gesendet24h,
                    fehlgeschlagen24h: daten.mail.fehlgeschlagen24h,
                  },
                )
              : tr('Mail-Warteschlange: Mailversand nicht eingerichtet')}
            {daten.mail.drossel.length > 0 &&
              tr(' · gedrosselt: {map}', {
                map: daten.mail.drossel.map((d) => d.schluessel).join(', '),
              })}
          </p>
          <h3 className="ueb-titel">{tr('Fehler')}</h3>
          <p className="prf-hint">
            {tr(
              'Letzte 24 h (höchstens seit dem Start): {error} Fehler, {warn} Warnungen. Alarm-Mail ab {schwelle} Fehlern in 15 Minuten.',
              {
                error: daten.fehler.error,
                warn: daten.fehler.warn,
                schwelle: daten.fehler.schwelle,
              },
            )}
          </p>
          {daten.fehler.letzte.length > 0 && (
            <details>
              <summary>
                {tr('Letzte {anzahl} Meldungen', { anzahl: daten.fehler.letzte.length })}
              </summary>
              <ul className="ueb-fehler">
                {daten.fehler.letzte.map((e, i) => (
                  <li key={`${e.at}-${i}`}>
                    <span className={`ueb-zustand ${e.stufe === 'ERROR' ? 'is-gestoert' : ''}`}>
                      {e.stufe}
                    </span>{' '}
                    <time dateTime={e.at}>{new Date(e.at).toLocaleString(gebiet())}</time>{' '}
                    <code>{e.ziel.replace(/^initiative_api::/, '')}</code>
                    {e.text}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p className="prf-hint">
            {trx('Version {version} · läuft seit {laeuftSeit}', {
              version: (
                <code>
                  {daten.version.replace('unbekannt', '').slice(0, 12) || tr('unbekannt')}
                </code>
              ),
              laeuftSeit: new Date(daten.laeuftSeit).toLocaleString(gebiet()),
            })}
          </p>
        </>
      )}
    </section>
  );
}
