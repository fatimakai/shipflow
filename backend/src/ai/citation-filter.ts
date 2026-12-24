/** `[2]`, `[1, 3]` or `[1-3]`: what a model writes to point at a source. */
const MARKER = /^\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]/;
/** Text that may still turn into a marker once more of it arrives. */
const PARTIAL_MARKER = /^\[[\d\s,–-]*$/;
const MAX_MARKER_CHARS = 40;

/**
 * Removes citation markers that point at no source from a streamed answer, so
 * the reader never sees a reference to something that was not given to the
 * model. Markers may be split across pieces; text is held back only while it
 * could still become one.
 */
export class CitationFilter {
  private held = '';

  /** Sources are numbered from 1 to `sourceCount`. */
  constructor(private readonly sourceCount: number) {}

  /** Returns the text that is now safe to show. */
  push(piece: string): string {
    let rest = this.held + piece;
    let out = '';
    this.held = '';

    for (;;) {
      const at = rest.indexOf('[');
      if (at === -1) break;
      out += rest.slice(0, at);
      rest = rest.slice(at);

      const marker = MARKER.exec(rest)?.[0];
      if (marker) {
        const kept = this.keep(marker);
        // A dropped marker takes the space before it along.
        out = kept ? out + kept : out.replace(/[ \t]+$/, '');
        rest = rest.slice(marker.length);
      } else if (rest.length <= MAX_MARKER_CHARS && PARTIAL_MARKER.test(rest)) {
        // Spaces before it wait too, in case the marker is dropped.
        const spaces = /[ \t]*$/.exec(out)?.[0] ?? '';
        this.held = spaces + rest;
        return out.slice(0, out.length - spaces.length);
      } else {
        out += '[';
        rest = rest.slice(1);
      }
    }

    out += rest;
    const spaces = /[ \t]*$/.exec(out)?.[0] ?? '';
    this.held = spaces;
    return out.slice(0, out.length - spaces.length);
  }

  /** Whatever was still held when the answer ended. */
  flush(): string {
    const rest = this.held;
    this.held = '';
    return rest;
  }

  private keep(marker: string): string {
    const wanted: number[] = [];
    let outside = false;
    for (const item of marker.slice(1, -1).split(',')) {
      const [first, last = first] = item.split(/[-–]/).map(Number);
      if (first < 1 || last > this.sourceCount || first > last) outside = true;
      for (
        let number = Math.max(first, 1);
        number <= Math.min(last, this.sourceCount);
        number += 1
      ) {
        wanted.push(number);
      }
    }
    if (!outside) return marker;
    return wanted.length > 0 ? `[${wanted.join(', ')}]` : '';
  }
}
