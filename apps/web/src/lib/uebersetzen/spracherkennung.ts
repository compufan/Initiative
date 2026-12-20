/**
 * Welche Sprache hat ein Text? Klein, ohne Modell, ohne Netz.
 *
 * WARUM selbst gebaut: Firefox nimmt dafür fastText mit dem Modell lid.176 –
 * das steht unter CC-BY-SA und wöge knapp 1 MB. Für Nachrichten genügt
 * weniger: Die Schrift verrät die meisten Sprachen schon allein (Griechisch,
 * Hebräisch, Thai, Hangul …), und bei lateinischer Schrift tragen die
 * häufigsten Wörter einer Sprache sie fast immer. Ein Treffer muss nicht
 * perfekt sein – das Gerät zeigt die erkannte Sprache an, und bei Unsicherheit
 * fragt die App lieber den Server oder sagt ehrlich „nicht erkannt“.
 *
 * Ergebnis sind dieselben Codes wie im Modellkatalog (`zh-Hans`, `nb` …).
 */

export interface Erkannt {
  code: string;
  /** Nur bei `true` verlässt sich die App ohne Rückfrage darauf. */
  sicher: boolean;
}

/** Häufige Wörter je Sprache (klein, ohne Satzzeichen). Kurz gehalten: Jedes
 *  Wort soll möglichst NUR in seiner Sprache häufig sein. */
const WOERTER: Record<string, string> = {
  en: 'the and is are you of to in it that this with for not have was what how hello thanks please good morning',
  de: 'und ist ich nicht das die der ein eine du wir sie es mit auf für auch noch wie was hallo danke bitte gut morgen heute',
  fr: 'et est je le la les une des pas vous nous il elle avec pour que qui bonjour merci très bien',
  es: 'y es el la los las una por para con que pero muy hola gracias bien está estoy qué cómo',
  it: 'e il lo gli una per con che non sono ciao grazie molto bene come sei',
  pt: 'e o os as uma um para com não você obrigado obrigada muito bem olá está são',
  nl: 'en het een niet ik je jij wij zijn van met voor dat ook hallo dank goed',
  sv: 'och är jag inte det att en ett med för på hej tack bra mycket',
  da: 'og er jeg ikke det at en et med for på hej tak godt meget',
  nb: 'og er jeg ikke det at en et med for på hei takk bra mye',
  fi: 'ja on ei se että minä sinä hän me kiitos hyvää moi kanssa',
  et: 'ja on ei see et mina sina tema aitäh tere väga',
  pl: 'i jest nie to się na że jak ale dzień dobry dziękuję cześć bardzo',
  cs: 'a je není to se na že jak ale dobrý den děkuji ahoj velmi',
  sk: 'a je nie to sa na že ako ale dobrý deň ďakujem ahoj veľmi',
  sl: 'in je ni to se na da kako ampak dober dan hvala zelo',
  hr: 'i je nije to se na da kako ali dobar dan hvala jako',
  ro: 'și este nu un o pe cu pentru că bună mulțumesc foarte',
  hu: 'és az a nem egy hogy van szia köszönöm nagyon jó',
  tr: 've bir bu da de için ile ne merhaba teşekkürler çok iyi nasılsın',
  az: 'və bir bu da üçün ilə salam təşəkkür çox yaxşı',
  sq: 'dhe është një për me nuk përshëndetje faleminderit shumë mirë',
  lt: 'ir yra ne tai kad su labas ačiū labai gerai',
  lv: 'un ir nav tas ka ar sveiki paldies ļoti labi',
  ca: 'i és el la els les amb per que però molt hola gràcies bé',
  gl: 'e é o a os as unha para con que pero moi ola grazas ben',
  eu: 'eta da ez bat dut duzu kaixo eskerrik asko oso ondo',
  is: 'og er ég ekki það að með fyrir halló takk mjög gott',
  af: 'en is die nie ek jy ons het van met hallo dankie baie goed',
  id: 'dan yang ini itu tidak saya anda dengan untuk halo terima kasih baik',
  ms: 'dan yang ini itu tidak saya awak dengan untuk helo terima kasih baik',
  tl: 'ang ng sa mga at ay hindi ako ikaw salamat po kumusta',
  vi: 'và là không có của tôi bạn này xin chào cảm ơn rất',
  ga: 'agus an na is tá sé sí ar le go ag ní níl conas atá tú mé dia duit maith raibh bhí seo',
  cy: 'a ac yn yr y mae ond diolch bore da sut wyt ti',
  eo: 'kaj estas la de mi vi ne kun por saluton dankon tre bona',
  sw: 'na ni ya wa kwa za habari asante sana nzuri jambo',
  bs: 'i je nije to se na da kako ali dobar dan hvala',
  sr: 'i je nije to se na da kako ali dobar dan hvala',
};

const WOERTERBUCH: Map<string, string[]> = (() => {
  const karte = new Map<string, string[]>();
  for (const [code, liste] of Object.entries(WOERTER)) {
    for (const wort of liste.split(' ')) {
      const da = karte.get(wort) ?? [];
      da.push(code);
      karte.set(wort, da);
    }
  }
  return karte;
})();

/** Zeichen einer Schrift zählen. */
function anteil(text: string, muster: RegExp): number {
  return (text.match(muster) ?? []).length;
}

/** Häufige Zeichen, die es nur in der Langzeichen-Schrift gibt. */
const LANGZEICHEN = /[這們個說時會來為國對與點書學經過還開關門見長東車馬鳥魚語話讓應]/gu;

function nachSchrift(text: string): Erkannt | null {
  const buchstaben = anteil(text, /\p{L}/gu);
  if (buchstaben === 0) return null;
  const mehr = (muster: RegExp) => anteil(text, muster) / buchstaben > 0.3;
  if (mehr(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)) return { code: 'ja', sicher: true };
  if (mehr(/\p{Script=Hangul}/gu)) return { code: 'ko', sicher: true };
  if (mehr(/\p{Script=Han}/gu)) {
    return { code: anteil(text, LANGZEICHEN) > 0 ? 'zh-Hant' : 'zh-Hans', sicher: true };
  }
  if (mehr(/\p{Script=Greek}/gu)) return { code: 'el', sicher: true };
  if (mehr(/\p{Script=Hebrew}/gu)) return { code: 'he', sicher: true };
  if (mehr(/\p{Script=Thai}/gu)) return { code: 'th', sicher: true };
  if (mehr(/\p{Script=Bengali}/gu)) return { code: 'bn', sicher: true };
  if (mehr(/\p{Script=Tamil}/gu)) return { code: 'ta', sicher: true };
  if (mehr(/\p{Script=Telugu}/gu)) return { code: 'te', sicher: true };
  if (mehr(/\p{Script=Kannada}/gu)) return { code: 'kn', sicher: true };
  if (mehr(/\p{Script=Malayalam}/gu)) return { code: 'ml', sicher: true };
  if (mehr(/\p{Script=Gujarati}/gu)) return { code: 'gu', sicher: true };
  if (mehr(/\p{Script=Devanagari}/gu)) {
    // Marathi teilt die Schrift mit Hindi; „आहे“ (ist) ist typisch Marathi.
    return { code: /आहे|मी |तुम्ही/u.test(text) ? 'mr' : 'hi', sicher: false };
  }
  if (mehr(/\p{Script=Arabic}/gu)) {
    if (/[ٹڈڑںےھ]/u.test(text)) return { code: 'ur', sicher: true };
    if (/[پچژگکی]/u.test(text)) return { code: 'fa', sicher: false };
    return { code: 'ar', sicher: true };
  }
  if (mehr(/\p{Script=Cyrillic}/gu)) {
    if (/[ђћџљњј]/iu.test(text)) return { code: 'sr', sicher: true };
    if (/[ў]/iu.test(text)) return { code: 'be', sicher: true };
    if (/[їєґ]/iu.test(text) || (/і/iu.test(text) && !/[ыэъ]/iu.test(text))) {
      return { code: 'uk', sicher: true };
    }
    if (/ъ/iu.test(text) && !/[ыэ]/iu.test(text)) return { code: 'bg', sicher: false };
    return { code: 'ru', sicher: /[ыэ]/iu.test(text) };
  }
  return null;
}

function nachWoertern(text: string): Erkannt | null {
  const woerter = text
    .toLowerCase()
    .normalize('NFC')
    .split(/[^\p{L}']+/u)
    .filter(Boolean);
  if (woerter.length === 0) return null;
  const punkte = new Map<string, number>();
  for (const wort of woerter) {
    const sprachen = WOERTERBUCH.get(wort);
    if (!sprachen) continue;
    // Ein Wort, das viele Sprachen teilen („a“, „e“), zählt entsprechend wenig.
    for (const code of sprachen) punkte.set(code, (punkte.get(code) ?? 0) + 1 / sprachen.length);
  }
  // Eindeutige Buchstaben geben Vorsprung.
  const hinweise: [RegExp, string, number][] = [
    [/[ß]/u, 'de', 2],
    [/[äöü]/u, 'de', 0.5],
    [/[ğış]/u, 'tr', 2],
    [/[ąęłńśźż]/u, 'pl', 2],
    [/[řůě]/u, 'cs', 2],
    [/[ľĺŕô]/u, 'sk', 2],
    [/[őű]/u, 'hu', 2],
    [/[ãõ]/u, 'pt', 2],
    [/[ñ¿¡]/u, 'es', 2],
    [/[șț]/u, 'ro', 2],
    [/[ąčęėįšųūž]/u, 'lt', 0.5],
    [/[āēīūļķņ]/u, 'lv', 1],
    [/[ŵŷ]/u, 'cy', 2],
    [/[ĉĝĥĵŝŭ]/u, 'eo', 3],
    [/[ơưđ]|[ạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/u, 'vi', 3],
    [/[ð]/u, 'is', 2],
    [/[ə]/u, 'az', 3],
    [/[øæ]/u, 'nb', 0.5],
    [/[øæ]/u, 'da', 0.5],
    [/[åäö]/u, 'sv', 0.3],
    [/[õ]/u, 'et', 1],
  ];
  for (const [muster, code, wert] of hinweise) {
    if (muster.test(text)) punkte.set(code, (punkte.get(code) ?? 0) + wert);
  }
  const rangliste = [...punkte.entries()].sort((a, b) => b[1] - a[1]);
  const [erster, zweiter] = rangliste;
  if (!erster || erster[1] < 0.9) return null;
  const vorsprung = erster[1] - (zweiter?.[1] ?? 0);
  return { code: erster[0], sicher: vorsprung >= 1 };
}

/** Die erkannte Sprache – oder `null`, wenn der Text nichts verrät. */
export function spracheErkennen(text: string): Erkannt | null {
  const sauber = text.replace(/https?:\/\/\S+/g, ' ').replace(/[@#]\S+/g, ' ');
  return nachSchrift(sauber) ?? nachWoertern(sauber);
}
