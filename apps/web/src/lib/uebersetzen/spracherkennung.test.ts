import { describe, expect, it } from 'vitest';
import { spracheErkennen } from './spracherkennung.js';

describe('spracheErkennen', () => {
  it.each([
    ['Γεια σου, τι κάνεις;', 'el'],
    ['你好，今天天气很好。', 'zh-Hans'],
    ['這是我們的國家', 'zh-Hant'],
    ['こんにちは、元気ですか', 'ja'],
    ['안녕하세요', 'ko'],
    ['שלום, מה שלומך?', 'he'],
    ['Привет, как дела? Это хорошо.', 'ru'],
    ['Привіт, як справи? Їжак і ґанок', 'uk'],
    ['مرحبا كيف حالك', 'ar'],
    ['Dia duit, conas atá tú? Tá mé go maith.', 'ga'],
    ['Guten Morgen, wie geht es dir heute?', 'de'],
    ['Good morning, how are you? Thanks for the message.', 'en'],
    ['Bonjour, merci pour le message, très bien', 'fr'],
    ['Merhaba, nasılsın? Teşekkürler, çok iyi.', 'tr'],
    ['Dzień dobry, dziękuję bardzo', 'pl'],
    ['Saluton, dankon, mi fartas tre bone ĉar', 'eo'],
    ['Xin chào, cảm ơn bạn rất nhiều', 'vi'],
  ])('%s → %s', (text, code) => {
    expect(spracheErkennen(text)?.code).toBe(code);
  });

  it('ohne Wörter oder Hinweise: nicht erkannt', () => {
    expect(spracheErkennen('12345 !!! 🙂')).toBeNull();
    expect(spracheErkennen('https://example.org/xyz')).toBeNull();
    expect(spracheErkennen('Qwrtz Plmnb')).toBeNull();
  });

  it('knappe Fälle sind nicht „sicher“', () => {
    const ergebnis = spracheErkennen('hej');
    expect(ergebnis === null || ergebnis.sicher === false).toBe(true);
  });
});
