import { chunkText } from './note-chunking';

describe('chunkText', () => {
  it('keeps a short note whole', () => {
    expect(chunkText('Deploy on Tuesdays.')).toEqual(['Deploy on Tuesdays.']);
  });

  it('overlaps neighbouring pieces and loses nothing', () => {
    const text = Array.from({ length: 95 }, (_v, i) => i % 10).join('');

    const chunks = chunkText(text, 40, 10);

    expect(chunks.map((chunk) => chunk.length)).toEqual([40, 40, 35]);
    expect(chunks[1].slice(0, 10)).toBe(chunks[0].slice(-10));
    expect(chunks[0] + chunks[1].slice(10) + chunks[2].slice(10)).toBe(text);
  });

  it('adds no extra piece when the text ends on a boundary', () => {
    expect(chunkText('a'.repeat(40), 40, 10)).toHaveLength(1);
    expect(chunkText('a'.repeat(70), 40, 10)).toHaveLength(2);
  });

  it('counts an emoji as one character', () => {
    const chunks = chunkText('🚀'.repeat(5), 4, 1);

    expect(chunks).toEqual(['🚀'.repeat(4), '🚀'.repeat(2)]);
  });

  it('drops pieces that are only white space', () => {
    expect(chunkText(`a${' '.repeat(100)}b`, 40, 10)).toEqual([
      `a${' '.repeat(39)}`,
      `${' '.repeat(11)}b`,
    ]);
  });
});
