import { useEffect, useState } from 'react';
import { request } from '../../lib/api.js';
import { toast } from '../../state/ui.js';
import { ConfirmDialog } from '../profile/ConfirmDialog.js';
import { Toggle } from '../profile/Toggle.js';
import { errorMessage } from '../profile/helpers.js';
import { personenApi } from './personen.js';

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
  if (sekunden < 90) return 'unter 2 Min.';
  if (sekunden < 5400) return `etwa ${Math.round(sekunden / 60)} Min.`;
  if (sekunden < 172800) return `etwa ${Math.round(sekunden / 3600)} Std.`;
  return `etwa ${Math.round(sekunden / 86400)} Tage`;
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
      toast(errorMessage(e, 'Speichern fehlgeschlagen'), 'error');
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
    ? 'Nicht eingerichtet: Gesucht wird nach Namen und Datum (siehe Betriebsanleitung, „Inhaltssuche“).'
    : stand.erreichbar
      ? `Dienst läuft${stand.ramMb != null ? ` · ${stand.ramMb} MB Arbeitsspeicher` : ''}${
          stand.geladen.length ? ` · geladen: ${stand.geladen.join(', ')}` : ' · Modelle entladen'
        }${stand.ocr === false ? ' · ohne OCR' : ''}`
      : 'Dienst antwortet nicht – Aufträge bleiben offen.';

  return (
    <section className="card stack" aria-labelledby="adm-inhalt-title" data-testid="inhalt-stand">
      <h2 className="prf-block-title" id="adm-inhalt-title">
        Inhaltssuche
      </h2>
      <p className="prf-hint">{dienst}</p>
      <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {stand.stufen.map((s) => (
          <li key={s.stufe} className="fil-meta per-umbruch">
            <strong>{s.name}</strong>
            {s.aktiv ? (
              <>
                {': '}
                {s.erfasst} erfasst · {s.offen} offen · {s.fehler} fehlgeschlagen
                {s.verschluesselt > 0 &&
                  ` · ${s.verschluesselt} verschlüsselt (${s.aufGeraeten ?? 0} von Geräten erfasst)`}
                {s.ausgenommen > 0 && ` · ${s.ausgenommen} ausgenommen`}
                {s.offen > 0 && s.etaSekunden != null && ` · Rest ${dauerText(s.etaSekunden)}`}
                {s.modell && ` · Modell: ${s.modell}`}
                {s.hinweis && ` · ${s.hinweis}`}
              </>
            ) : (
              ': folgt in einer späteren Stufe'
            )}
          </li>
        ))}
      </ul>
      <p className="prf-hint">
        Neue Uploads werden gleich erfasst, ältere Dateien nachts ({stand.nacht}), höchstens{' '}
        {stand.parallel} gleichzeitig. Dateien auf der Storage Box werden dafür einmal gelesen – für
        Personen noch einmal, wenn jemand neu zustimmt.
      </p>
      {stand.eingerichtet && (
        <>
          <Toggle
            label="Private Gesichtergruppen erlauben"
            description="Aus (Vorgabe): Gespeichert werden nur Gesichter von Mitgliedern, die selbst zugestimmt haben. An: Jedes Mitglied darf auch andere Gesichter für sich benennen – dann speichert der Server biometrische Daten von Leuten, die nicht gefragt wurden. Sehen kann eine Gruppe nur, wer sie angelegt hat. Kläre vorher, ob das bei euch zulässig ist (docs/DSFA-Vorlage.md)."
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
                Anderes Gesichtsmodell: InsightFace buffalo_l …
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => setFrage('sface')}
              >
                Zurück zu YuNet + SFace (frei nutzbar) …
              </button>
            ))}
        </>
      )}
      {frage === 'buffalo' && (
        <div className="card stack" role="group" aria-label="Lizenzhinweis buffalo_l">
          <strong>Lizenz von InsightFace buffalo_l</strong>
          <p className="prf-hint">
            Dieses Modell gehört nicht zur App. InsightFace gibt es nur für nicht-kommerzielle
            Forschung frei („available for non-commercial research purposes only“); für alles andere
            braucht ihr eine eigene Lizenz (recognition-oss-pack@insightface.ai,
            github.com/deepinsight/insightface). Eine Lizenz, die andere Projekte haben, gilt nicht
            für euch. Der Server lädt es erst nach deiner Bestätigung (191 MB von Hugging Face).
            Danach werden alle Gesichter dieser Instanz neu erfasst; wer sein Gesicht nur gezeigt
            und auf keinem Foto bestätigt hat, muss es noch einmal zeigen.
          </p>
          <label className="prf-hint">
            <input type="checkbox" checked={lizenz} onChange={(e) => setLizenz(e.target.checked)} />{' '}
            Unsere Nutzung ist nicht-kommerzielle Forschung, oder wir haben eine Lizenz von
            InsightFace.
          </label>
          <div className="per-zeile">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !lizenz}
              onClick={() => void setzen(() => personenApi.admin.modell('buffalo_l', true))}
            >
              Herunterladen und umstellen
            </button>
            <button type="button" className="btn" onClick={() => setFrage(null)}>
              Abbrechen
            </button>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={frage === 'sface'}
        title="Zurück zu YuNet + SFace?"
        description="Alle Gesichter dieser Instanz werden neu erfasst. Wer sein Gesicht nur gezeigt und auf keinem Foto bestätigt hat, muss es noch einmal zeigen."
        confirmLabel="Umstellen"
        busy={busy}
        onCancel={() => setFrage(null)}
        onConfirm={() => void setzen(() => personenApi.admin.modell('sface', false))}
      />
      <ConfirmDialog
        open={frage === 'privat-aus'}
        title="Private Gesichtergruppen löschen?"
        description={`Alle ${stand.gesichter.privat} privaten Gruppen samt Gesichtsdaten werden sofort gelöscht, bei allen Mitgliedern.`}
        confirmLabel="Ausschalten und löschen"
        danger
        busy={busy}
        onCancel={() => setFrage(null)}
        onConfirm={() => void setzen(() => personenApi.admin.privateGruppen(false))}
      />
    </section>
  );
}
