import { useEffect, useState } from 'react';
import { request } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { Toggle } from '../profile/Toggle.js';
import { errorMessage } from '../profile/helpers.js';
import { personenApi } from './personen.js';
import { tr } from '../../lib/sprache.js';

interface Stufe {
  stufe: string;
  name: string;
  aktiv: boolean;
  erfasst: number;
  offen: number;
  fehler: number;
  ausgenommen: number;
  nichtLesbar: number;
  verschluesselt: number;
  /** Davon von Geräten der Mitglieder erfasst. */
  aufGeraeten?: number;
  etaSekunden: number | null;
  modell: string | null;
  hinweis: string | null;
}

interface Stand {
  eingerichtet: boolean;
  erreichbar: boolean;
  ramMb: number | null;
  geladen: string[];
  ocr: boolean | null;
  parallel: number;
  nacht: string;
  stufen: Stufe[];
  gesichter: {
    privateGruppen: boolean;
    modell: 'sface' | 'buffalo_l';
    zugestimmt: number;
    privat: number;
  };
}

/** „etwa 3 Std.“ – grob, es ist eine Schätzung der Rechenzeit. */
export function dauerText(sekunden: number): string {
  if (sekunden < 90) return tr('unter 2 Min.');
  if (sekunden < 5400) return tr('etwa {sekunden} Min.', { sekunden: Math.round(sekunden / 60) });
  if (sekunden < 172800)
    return tr('etwa {sekunden} Std.', { sekunden: Math.round(sekunden / 3600) });
  return tr('etwa {sekunden} Tage', { sekunden: Math.round(sekunden / 86400) });
}

/**
 * Verwaltung → „Inhaltssuche“: je Stufe erfasst / offen / fehlgeschlagen,
 * geschätzte Restzeit, Modell und Arbeitsspeicher des Inhaltsdienstes. Dazu
 * die Schalter der Personensuche; ihr Modell wechselt nur ein globaler Admin.
 */
export function InhaltssucheVerwaltungCard({ global }: { global: boolean }) {
  const [stand, setStand] = useState<Stand | null>(null);
  const [frage, setFrage] = useState<'privat-aus' | 'buffalo' | 'sface' | null>(null);
  const [busy, setBusy] = useState(false);
  const [lizenz, setLizenz] = useState(false);

  async function setzen(was: () => Promise<unknown>) {
    setBusy(true);
    try {
      await was();
      setStand(await request<Stand>('GET', '/admin/inhaltssuche'));
    } catch (e) {
      toast(errorMessage(e, tr('Speichern fehlgeschlagen')), 'error');
    } finally {
      setBusy(false);
      setFrage(null);
      setLizenz(false);
    }
  }

  useEffect(() => {
    let aus = false;
    const holen = () =>
      request<Stand>('GET', '/admin/inhaltssuche')
        .then((s) => !aus && setStand(s))
        .catch(() => undefined);
    void holen();
    const t = setInterval(() => void holen(), 30_000);
    return () => {
      aus = true;
      clearInterval(t);
    };
  }, []);

  if (!stand) return null;

  const dienst = !stand.eingerichtet
    ? tr(
        'Nicht eingerichtet: Gesucht wird nach Namen und Datum (siehe Betriebsanleitung, „Inhaltssuche“).',
      )
    : stand.erreichbar
      ? tr('Dienst läuft{wert}{wert2}{wert3}', {
          wert:
            stand.ramMb != null ? tr(' · {ramMb} MB Arbeitsspeicher', { ramMb: stand.ramMb }) : '',
          wert2: stand.geladen.length
            ? tr(' · geladen: {geladen}', { geladen: stand.geladen.join(', ') })
            : tr(' · Modelle entladen'),
          wert3: stand.ocr === false ? tr(' · ohne OCR') : '',
        })
      : tr('Dienst antwortet nicht – Aufträge bleiben offen.');

  return (
    <section className="card stack" aria-labelledby="adm-inhalt-title" data-testid="inhalt-stand">
      <h2 className="prf-block-title" id="adm-inhalt-title">
        {tr('Inhaltssuche')}
      </h2>
      <p className="prf-hint">{dienst}</p>
      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {stand.stufen.map((s) => (
          <li key={s.stufe} className="fil-meta per-umbruch">
            <strong>{s.name}</strong>
            {s.aktiv ? (
              <>
                {tr(': {erfasst} erfasst · {offen} offen · {fehler} fehlgeschlagen', {
                  erfasst: s.erfasst,
                  offen: s.offen,
                  fehler: s.fehler,
                })}
                {s.verschluesselt > 0 &&
                  tr(' · {verschluesselt} verschlüsselt ({aufGeraeten} von Geräten erfasst)', {
                    verschluesselt: s.verschluesselt,
                    aufGeraeten: s.aufGeraeten ?? 0,
                  })}
                {s.ausgenommen > 0 &&
                  tr(' · {ausgenommen} ausgenommen', { ausgenommen: s.ausgenommen })}
                {s.offen > 0 &&
                  s.etaSekunden != null &&
                  tr(' · Rest {dauerText}', { dauerText: dauerText(s.etaSekunden) })}
                {s.modell && tr(' · Modell: {modell}', { modell: s.modell })}
                {s.hinweis && ` · ${s.hinweis}`}
              </>
            ) : (
              tr(': folgt in einer späteren Stufe')
            )}
          </li>
        ))}
      </ul>
      <p className="prf-hint">
        {tr(
          'Neue Uploads werden gleich erfasst, ältere Dateien nachts ({nacht}), höchstens {parallel} gleichzeitig. Dateien auf der Storage Box werden dafür einmal gelesen – für Personen noch einmal, wenn jemand neu zustimmt.',
          {
            nacht: tr('{start} Uhr', { start: stand.nacht.split(' ')[0]! }),
            parallel: stand.parallel,
          },
        )}
      </p>
      {stand.eingerichtet && (
        <>
          <Toggle
            label={tr('Private Gesichtergruppen erlauben')}
            description={tr(
              'Aus (Vorgabe): Gespeichert werden nur Gesichter von Mitgliedern, die selbst zugestimmt haben. An: Jedes Mitglied darf auch andere Gesichter für sich benennen – dann speichert der Server biometrische Daten von Leuten, die nicht gefragt wurden. Sehen kann eine Gruppe nur, wer sie angelegt hat. Kläre vorher, ob das bei euch zulässig ist (docs/DSFA-Vorlage.md).',
            )}
            checked={stand.gesichter.privateGruppen}
            busy={busy}
            onChange={(an) =>
              an || stand.gesichter.privat === 0
                ? void setzen(() => personenApi.admin.privateGruppen(an))
                : setFrage('privat-aus')
            }
          />
          {global &&
            (stand.gesichter.modell === 'sface' ? (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => setFrage('buffalo')}
              >
                {tr('Anderes Gesichtsmodell: InsightFace buffalo_l …')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => setFrage('sface')}
              >
                {tr('Zurück zu YuNet + SFace (frei nutzbar) …')}
              </button>
            ))}
        </>
      )}
      {frage === 'buffalo' && (
        <div className="card stack" role="group" aria-label={tr('Lizenzhinweis buffalo_l')}>
          <strong>{tr('Lizenz von InsightFace buffalo_l')}</strong>
          <p className="prf-hint">
            {tr(
              'Dieses Modell gehört nicht zur App. InsightFace gibt es nur für nicht-kommerzielle Forschung frei („available for non-commercial research purposes only“); für alles andere braucht ihr eine eigene Lizenz (recognition-oss-pack@insightface.ai, github.com/deepinsight/insightface). Eine Lizenz, die andere Projekte haben, gilt nicht für euch. Der Server lädt es erst nach deiner Bestätigung (191 MB von Hugging Face). Danach werden alle Gesichter dieser Instanz neu erfasst; wer sein Gesicht nur gezeigt und auf keinem Foto bestätigt hat, muss es noch einmal zeigen.',
            )}
          </p>
          <label className="prf-hint">
            <input type="checkbox" checked={lizenz} onChange={(e) => setLizenz(e.target.checked)} />{' '}
            {tr(
              'Unsere Nutzung ist nicht-kommerzielle Forschung, oder wir haben eine Lizenz von InsightFace.',
            )}
          </label>
          <div className="per-zeile">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !lizenz}
              onClick={() => void setzen(() => personenApi.admin.modell('buffalo_l', true))}
            >
              {tr('Herunterladen und umstellen')}
            </button>
            <button type="button" className="btn" onClick={() => setFrage(null)}>
              {tr('Abbrechen')}
            </button>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={frage === 'sface'}
        title={tr('Zurück zu YuNet + SFace?')}
        description={tr(
          'Alle Gesichter dieser Instanz werden neu erfasst. Wer sein Gesicht nur gezeigt und auf keinem Foto bestätigt hat, muss es noch einmal zeigen.',
        )}
        confirmLabel={tr('Umstellen')}
        busy={busy}
        onCancel={() => setFrage(null)}
        onConfirm={() => void setzen(() => personenApi.admin.modell('sface', false))}
      />
      <ConfirmDialog
        open={frage === 'privat-aus'}
        title={tr('Private Gesichtergruppen löschen?')}
        description={tr(
          'Alle {privat} privaten Gruppen samt Gesichtsdaten werden sofort gelöscht, bei allen Mitgliedern.',
          { privat: stand.gesichter.privat },
        )}
        confirmLabel={tr('Ausschalten und löschen')}
        danger
        busy={busy}
        onCancel={() => setFrage(null)}
        onConfirm={() => void setzen(() => personenApi.admin.privateGruppen(false))}
      />
    </section>
  );
}
