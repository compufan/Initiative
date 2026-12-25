import { useEffect, useRef, useState } from 'react';
import { LangText } from '../../components/LangText.js';
import {
  EIGENER_TON_MAX,
  MELODIEN,
  VIBRATIONEN,
  eigenenTonAblegen,
  eigenenTonLoeschen,
  klingelnLesen,
  klingelnSetzen,
  type KlingelEinstellung,
} from '../../lib/klingelEinstellung.js';
import { rauschfilterMerken, useRauschfilter } from '../../lib/rauschfilter.js';
import { tr } from '../../lib/sprache.js';
import { toast } from '../../state/ui.js';
import { klingeltonAn, klingeltonAus, tonLesbar } from '../anruf/klingelton.js';
import { KlingelAppBlock } from './KlingelAppBlock.js';
import { KlappKarte } from './KlappKarte.js';
import { Toggle } from './Toggle.js';

const MELODIE_NAME: Record<KlingelEinstellung['melodie'], string> = {
  glocken: tr('Glocken'),
  klassisch: tr('Klassisches Telefon'),
  marimba: tr('Marimba'),
  aufsteigend: tr('Aufsteigend'),
  sanft: tr('Sanft'),
  eigen: tr('Eigener Ton'),
};

const VIBRATION_NAME: Record<KlingelEinstellung['vibration'], string> = {
  aus: tr('Aus'),
  kurz: tr('Kurz'),
  lang: tr('Lang'),
  herzschlag: tr('Herzschlag'),
  dringend: tr('Dringend'),
};

/** So lange spielt „Probe hören“ höchstens. */
const PROBE_MS = 6_000;

/** Klingelton, Lautstärke und Vibration – gilt für dieses Gerät. */
export function AnrufeCard() {
  const [e, setE] = useState(klingelnLesen);
  const rauschen = useRauschfilter((s) => s.an);
  const [probe, setProbe] = useState(false);
  const [laedt, setLaedt] = useState(false);
  const datei = useRef<HTMLInputElement | null>(null);
  const uhr = useRef<number | null>(null);

  function probeAus() {
    if (uhr.current === null) return;
    window.clearTimeout(uhr.current);
    uhr.current = null;
    klingeltonAus();
    setProbe(false);
  }

  function probeAn(einstellung: KlingelEinstellung) {
    probeAus();
    klingeltonAn('eingehend', einstellung);
    setProbe(true);
    uhr.current = window.setTimeout(probeAus, PROBE_MS);
  }

  // Karte zu oder Seite verlassen: still.
  useEffect(
    () => () => {
      if (uhr.current === null) return;
      window.clearTimeout(uhr.current);
      klingeltonAus();
    },
    [],
  );

  function setzen(teil: Partial<KlingelEinstellung>) {
    const neu = klingelnSetzen(teil);
    setE(neu);
    // Läuft die Probe, hört man die Änderung gleich.
    if (uhr.current !== null) probeAn(neu);
  }

  async function tonWaehlen(gewaehlt: File | undefined) {
    if (!gewaehlt) return;
    if (gewaehlt.size > EIGENER_TON_MAX) {
      toast(
        tr('Der Ton darf höchstens {mb} MB groß sein.', { mb: EIGENER_TON_MAX / 1024 / 1024 }),
        'error',
      );
      return;
    }
    setLaedt(true);
    try {
      if (!(await tonLesbar(gewaehlt))) {
        toast(tr('Diese Datei kann der Browser nicht abspielen.'), 'error');
      } else if (!(await eigenenTonAblegen(gewaehlt))) {
        toast(tr('Der Ton ließ sich auf diesem Gerät nicht speichern.'), 'error');
      } else {
        setzen({ melodie: 'eigen', eigenerName: gewaehlt.name });
      }
    } finally {
      setLaedt(false);
    }
  }

  async function tonEntfernen() {
    await eigenenTonLoeschen();
    setzen({ eigenerName: null, ...(e.melodie === 'eigen' ? { melodie: 'glocken' } : {}) });
  }

  return (
    <KlappKarte titelId="prf-anrufe-title" titel={tr('Anrufe')} id="anrufe">
      <LangText className="prf-hint">
        {tr(
          'Gilt für dieses Gerät. Dein Klingelton spielt nur, solange die App offen ist. Ist sie zu, nimmt das Telefon seinen Mitteilungston und dessen Lautstärke, und „Nicht stören“ gilt; die Mitteilung kommt dann bis zu 45 Sekunden lang alle 10 Sekunden wieder. Mehr erlauben Telefone einer Web-App nicht; auf Android hilft die Klingel-App. Die Vibration lässt sich nur auf Android einstellen.',
        )}
      </LangText>

      {/Android/.test(navigator.userAgent) && <KlingelAppBlock />}

      <label className="field">
        <span className="field-label">{tr('Klingelton')}</span>
        <select
          className="input"
          value={e.melodie}
          onChange={(ereignis) => {
            const melodie = ereignis.target.value as KlingelEinstellung['melodie'];
            if (melodie === 'eigen' && !e.eigenerName) datei.current?.click();
            else setzen({ melodie });
          }}
        >
          {[...MELODIEN, 'eigen' as const].map((m) => (
            <option key={m} value={m}>
              {MELODIE_NAME[m]}
              {m === 'eigen' && !e.eigenerName ? ' …' : ''}
            </option>
          ))}
        </select>
      </label>

      <input
        ref={datei}
        type="file"
        accept="audio/*"
        hidden
        data-testid="klingelton-datei"
        onChange={(ereignis) => {
          const gewaehlt = ereignis.target.files?.[0];
          ereignis.target.value = '';
          void tonWaehlen(gewaehlt);
        }}
      />
      <div className="row prf-anrufe-ton">
        <button
          type="button"
          className="btn btn-sm"
          disabled={laedt}
          onClick={() => datei.current?.click()}
        >
          {laedt
            ? tr('Wird geprüft …')
            : e.eigenerName
              ? tr('Anderen Ton wählen')
              : tr('Eigenen Ton wählen')}
        </button>
        {e.eigenerName && (
          <>
            <span className="truncate prf-anrufe-name">{e.eigenerName}</span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => void tonEntfernen()}
            >
              {tr('Entfernen')}
            </button>
          </>
        )}
      </div>

      <label className="field">
        <span className="field-label">
          {tr('Lautstärke: {prozent} %', { prozent: e.lautstaerke })}
        </span>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={e.lautstaerke}
          aria-label={tr('Lautstärke des Klingeltons')}
          onChange={(ereignis) => setzen({ lautstaerke: Number(ereignis.target.value) })}
        />
      </label>

      <label className="field">
        <span className="field-label">{tr('Vibration')}</span>
        <select
          className="input"
          value={e.vibration}
          onChange={(ereignis) =>
            setzen({ vibration: ereignis.target.value as KlingelEinstellung['vibration'] })
          }
        >
          {VIBRATIONEN.map((v) => (
            <option key={v} value={v}>
              {VIBRATION_NAME[v]}
            </option>
          ))}
        </select>
      </label>

      <button
        type="button"
        className="btn"
        aria-pressed={probe}
        onClick={() => (probe ? probeAus() : probeAn(e))}
      >
        {probe ? tr('⏹ Probe beenden') : tr('🔔 Probe hören')}
      </button>

      <Toggle
        label={tr('Gruppenanrufe klingeln')}
        description={tr('Aus: Beginnt in einer Gruppe ein Anruf, kommt nur eine Mitteilung.')}
        checked={e.gruppen}
        onChange={(gruppen) => setzen({ gruppen })}
      />
      <Toggle
        label={tr('Rauschfilter')}
        description={tr(
          'Entfernt in Anrufen Störgeräusche wie Lüfter oder Tastatur aus deinem Mikrofon. Gerechnet wird auf diesem Gerät. Für Musik ausschalten.',
        )}
        checked={rauschen}
        onChange={rauschfilterMerken}
      />
    </KlappKarte>
  );
}
