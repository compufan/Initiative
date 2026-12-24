import { Fragment, createElement, type ReactNode } from 'react';
import { vorlage } from '@initiative/shared/sprache';

type Wert = ReactNode | ((inhalt: ReactNode) => ReactNode);

/**
 * Wie `tr`, aber mit Elementen im Satz:
 * `trx('Weiter mit <b>{name}</b>', { name, b: (x) => <strong>{x}</strong> })`.
 */
export function trx(text: string, werte: Record<string, Wert>): ReactNode {
  const bauen = (satz: string): ReactNode[] => {
    const teile: ReactNode[] = [];
    const muster = /<(\w+)>([\s\S]*?)<\/\1>|\{(\w+)\}/g;
    let stelle = 0;
    for (const treffer of satz.matchAll(muster)) {
      const [ganz, marke, innen, name] = treffer;
      const wert = werte[(marke ?? name)!];
      if (wert === undefined && !Object.hasOwn(werte, (marke ?? name)!)) continue;
      if (treffer.index > stelle) teile.push(satz.slice(stelle, treffer.index));
      stelle = treffer.index + ganz.length;
      if (marke) {
        const inhalt = bauen(innen ?? '');
        teile.push(
          typeof wert === 'function' ? wert(createElement(Fragment, null, ...inhalt)) : innen,
        );
      } else if (typeof wert !== 'function') teile.push(wert);
    }
    if (stelle < satz.length) teile.push(satz.slice(stelle));
    return teile;
  };
  return createElement(Fragment, null, ...bauen(vorlage(text)));
}
