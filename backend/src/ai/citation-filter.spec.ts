import { CitationFilter } from './citation-filter';

function filtered(pieces: string[], sources = 2): string {
  const filter = new CitationFilter(sources);
  return pieces.map((piece) => filter.push(piece)).join('') + filter.flush();
}

describe('CitationFilter', () => {
  it.each([
    ['Tuesdays [1].', 'Tuesdays [1].'],
    ['Tuesdays [3].', 'Tuesdays.'],
    ['Zero [0] and ten [10] go', 'Zero and ten go'],
    ['Both [1, 2] stay', 'Both [1, 2] stay'],
    ['Mixed [2, 7].', 'Mixed [2].'],
    ['A range [1-4].', 'A range [1, 2].'],
    ['Backwards [2-1].', 'Backwards.'],
    ['Huge [99999999999999999999].', 'Huge.'],
    ['Adjacent [1][5][2].', 'Adjacent [1][2].'],
    ['Not markers: [a], [ ], [1a] and [', 'Not markers: [a], [ ], [1a] and ['],
    ['Nested [[9]] here', 'Nested [] here'],
    ['Trailing space ', 'Trailing space '],
  ])('filters %j', (input, expected) => {
    expect(filtered([input])).toBe(expected);
  });

  it('gives the same result however the answer is split', () => {
    const answer = 'On Tuesdays [1], never Fridays [4]. See [2, 9] and [x].';
    const expected = 'On Tuesdays [1], never Fridays. See [2] and [x].';

    expect(filtered([...answer])).toBe(expected);
    for (let at = 0; at <= answer.length; at += 1) {
      expect(filtered([answer.slice(0, at), answer.slice(at)])).toBe(expected);
    }
  });

  it('never shows part of a marker that will be removed', () => {
    const filter = new CitationFilter(1);
    const shown: string[] = [];
    for (const piece of 'Done [7]. Next') shown.push(filter.push(piece));

    expect(shown.join('')).not.toContain('[');
    expect(shown.join('') + filter.flush()).toBe('Done. Next');
  });

  it('does not hold back a long bracketed list', () => {
    const list = `[${'1, '.repeat(30)}`;

    expect(new CitationFilter(1).push(list)).toBe(list.trimEnd());
  });
});
