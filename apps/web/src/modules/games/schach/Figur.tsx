/** Die Schachfiguren als Umrisse – eigene Zeichnung, damit kein Gerät ein Emoji daraus macht. */
const FORM: Record<string, string> = {
  p: 'M22.5 9a5.5 5.5 0 0 1 3.6 9.7c3 1.6 4.4 4.6 4.4 7.3 3 1.6 5 5 5 11H9.5c0-6 2-9.4 5-11 0-2.7 1.4-5.7 4.4-7.3A5.5 5.5 0 0 1 22.5 9z',
  r: 'M11 9h5v4h4V9h5v4h4V9h5v8l-4 3 1.5 11 3.5 2v5H10v-5l3.5-2L15 20l-4-3z',
  n: 'M23 8c9 1 13 10 12.5 30H13c0-8 8.5-9.5 7.5-15.5-2 2-4.5 2-6.5 4-1.5 1.5-3 3.5-5 2.5s-2.5-3-1.5-5l6-9c0-3 1-5 2.5-7l3.5 3z',
  b: 'M22.5 5.5a2.5 2.5 0 0 1 1.7 4.4c5 3.8 7.8 8.8 7.8 13.6 0 3-1.5 5.3-3.5 7l1 2.5c2.5.6 4.5 1.5 6 5h-26c1.5-3.5 3.5-4.4 6-5l1-2.5c-2-1.7-3.5-4-3.5-7 0-4.8 2.8-9.8 7.8-13.6a2.5 2.5 0 0 1 1.7-4.4z',
  q: 'M8 14l6 9 1-13 5 12 2.5-15L25 22l5-12 1 13 6-9-3.5 17-1.5 2v5H13v-5l-1.5-2z',
  k: 'M21 4h3v3h3v3h-3v3.5c2.5 1 3 3.5 2 6 4-4 11.5-3 11.5 3 0 4-4 6-5.5 9v6.5H13V31.5c-1.5-3-5.5-5-5.5-9 0-6 7.5-7 11.5-3-1-2.5-.5-5 2-6V10h-3V7h3z',
};
const ZIER: Record<string, string> = {
  r: 'M15 20h15M13.5 31h18',
  n: 'M16.5 17.5h.1',
  b: 'M22.5 16v8M18.5 20h8M16 31h13',
  q: 'M12 31h21',
  k: 'M13 31.5h19M22.5 19v12',
};

export type Farbe = 'w' | 'b';

export function Figur({ art, farbe }: { art: string; farbe: Farbe }) {
  const weiss = farbe === 'w';
  return (
    <svg className="sch-figur" viewBox="0 0 45 45" aria-hidden="true" focusable="false">
      <path
        d={FORM[art]}
        fill={weiss ? '#fdfdfb' : '#2b2933'}
        stroke={weiss ? '#2b2933' : '#0f0e13'}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      {ZIER[art] && (
        <path
          d={ZIER[art]}
          fill="none"
          stroke={weiss ? '#2b2933' : '#e8e6ee'}
          strokeWidth={art === 'n' ? 3 : 1.4}
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}
