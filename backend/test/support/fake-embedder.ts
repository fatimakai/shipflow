import { createHash } from 'node:crypto';
import type {
  EmbeddingProvider,
  EmbeddingRequest,
} from '../../src/ai/embedding.types';

/**
 * A hashed bag of words: texts that share words get similar unit vectors, with
 * no network and the same result every run.
 */
export function fakeVector(text: string, dimensions = 768): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const hash = createHash('sha256').update(word).digest();
    vector[hash.readUInt32BE(0) % dimensions] += 1;
  }
  const norm = Math.hypot(...vector);
  if (norm === 0) {
    vector[0] = 1;
    return vector;
  }
  return vector.map((value) => value / norm);
}

export class FakeEmbedder implements EmbeddingProvider {
  /** The texts of every request, in order. */
  calls: string[][] = [];
  failWith: Error | null = null;
  dimensions = 768;
  private nextGate: (() => Promise<void>) | null = null;

  reset(): void {
    this.calls = [];
    this.failWith = null;
    this.dimensions = 768;
    this.nextGate = null;
  }

  /** Makes the next request wait; `started` resolves when it arrives. */
  holdNext(): { started: Promise<void>; release: () => void } {
    let release = (): void => {};
    let arrived = (): void => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (arrived = resolve));
    this.nextGate = () => {
      arrived();
      return released;
    };
    return { started, release: () => release() };
  }

  async embed({ texts, onCall }: EmbeddingRequest): Promise<number[][]> {
    this.calls.push(texts);
    const gate = this.nextGate;
    this.nextGate = null;
    if (gate) await gate();
    if (this.failWith) throw this.failWith;
    await onCall?.({
      inputTokens: null,
      inputChars: texts.reduce((total, text) => total + text.length, 0),
    });
    return texts.map((text) => fakeVector(text, this.dimensions));
  }
}
