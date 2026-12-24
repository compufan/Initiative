import { describe, expect, it } from 'vitest';
import { tonProblem } from './ton.js';

describe('tonProblem', () => {
  const gut = { pakete: 500, energie: 0.4, eigene: 0.2 };
  it('alles da, oder noch zu früh: kein Hinweis', () => {
    expect(tonProblem(gut, 60, false)).toBeNull();
    expect(tonProblem({ pakete: 0, energie: 0, eigene: 0 }, 5, false)).toBeNull();
  });
  it('eigenes Mikrofon ohne Ton – außer man ist stumm', () => {
    expect(tonProblem({ ...gut, eigene: 0 }, 12, false)).toBe('hier');
    expect(tonProblem({ ...gut, eigene: 0 }, 12, true)).toBeNull();
  });
  it('von drüben kommt nichts oder nur Stille', () => {
    expect(tonProblem({ ...gut, pakete: 0, energie: 0 }, 12, false)).toBe('dort');
    expect(tonProblem({ ...gut, energie: 0 }, 12, false)).toBe('dort_still');
  });
  it('Browser ohne diese Zahlen: kein falscher Alarm', () => {
    expect(tonProblem({ pakete: null, energie: null, eigene: null }, 60, false)).toBeNull();
  });
});
