import { useEffect, useState } from 'react';
import { request } from '../../lib/api.js';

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
 * geschätzte Restzeit, Modell und Arbeitsspeicher des Inhaltsdienstes.
 */
export function InhaltssucheVerwaltungCard() {
  const [stand, setStand] = useState<Stand | null>(null);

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
          <li key={s.stufe} className="fil-meta">
            <strong>{s.name}</strong>
            {s.aktiv ? (
              <>
                {': '}
                {s.erfasst} erfasst · {s.offen} offen · {s.fehler} fehlgeschlagen
                {s.verschluesselt > 0 && ` · ${s.verschluesselt} verschlüsselt (nur Name)`}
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
        {stand.parallel} gleichzeitig. Dateien auf der Storage Box werden dafür einmal gelesen.
      </p>
    </section>
  );
}
