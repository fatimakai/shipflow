import { NOTE_CHUNK_CHARS, NOTE_CHUNK_OVERLAP_CHARS } from './notes.constants';

/**
 * Splits a note into overlapping pieces, so a sentence cut at one boundary is
 * whole in the next piece. Counts characters, never splitting one in half.
 */
export function chunkText(
  text: string,
  size: number = NOTE_CHUNK_CHARS,
  overlap: number = NOTE_CHUNK_OVERLAP_CHARS,
): string[] {
  const characters = Array.from(text);
  const chunks: string[] = [];
  for (let start = 0; start < characters.length; start += size - overlap) {
    const chunk = characters.slice(start, start + size).join('');
    if (chunk.trim()) chunks.push(chunk);
    if (start + size >= characters.length) break;
  }
  return chunks;
}
