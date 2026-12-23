import { createHash } from 'node:crypto';
import { ValidateBy, type ValidationOptions } from 'class-validator';

/** Length in code points, matching PostgreSQL's char_length. */
export function codePointLength(value: string): number {
  return [...value].length;
}

/**
 * A string of at most `max` code points without null bytes, which PostgreSQL
 * text columns cannot store.
 */
export function IsStorableText(
  max: number,
  options?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isStorableText',
      validator: {
        validate: (value: unknown): boolean =>
          typeof value === 'string' &&
          codePointLength(value) <= max &&
          !value.includes('\u0000'),
        defaultMessage: () =>
          `$property must be text of at most ${max} characters`,
      },
    },
    options,
  );
}

/** Changes exactly when the text that gets embedded changes. */
export function noteContentHash(title: string, body: string): string {
  return createHash('sha256')
    .update(JSON.stringify([title, body]))
    .digest('hex');
}
