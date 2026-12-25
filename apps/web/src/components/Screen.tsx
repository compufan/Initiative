import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { SuchKnopf } from './Seitensuche.js';
import { VorleseKnopf } from './VorleseKnopf.js';
import { tr } from '../lib/sprache.js';

interface ScreenProps {
  title: ReactNode;
  subtitle?: ReactNode;
  /** Eine Funktion: Die Seite geht selbst zurück (etwa nach dem Speichern). */
  back?: boolean | string | (() => void);
  actions?: ReactNode;
  children: ReactNode;
  /** Disable the default padded body (chat view brings its own layout). */
  bare?: boolean;
  /** Die Seite hat im Kopf schon ihre eigene Suche. */
  eigeneSuche?: boolean;
}

/** Standard page frame: sticky header + scrollable body. */
export function Screen({
  title,
  subtitle,
  back,
  actions,
  children,
  bare,
  eigeneSuche,
}: ScreenProps) {
  const navigate = useNavigate();
  return (
    <div className="app-main">
      <header className="app-header">
        {back && (
          <button
            type="button"
            className="icon-btn"
            aria-label={tr('Zurück')}
            data-tipp={tr('Zurück')}
            onClick={() => {
              if (typeof back === 'function') back();
              else if (typeof back === 'string') navigate(back);
              else navigate(-1);
            }}
          >
            ‹
          </button>
        )}
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 className="truncate">{title}</h1>
          {subtitle && <div className="subtitle truncate">{subtitle}</div>}
        </div>
        <VorleseKnopf />
        {!eigeneSuche && <SuchKnopf />}
        {actions}
      </header>
      {bare ? (
        children
      ) : (
        <div className="page">
          <div className="page-body">{children}</div>
        </div>
      )}
    </div>
  );
}
