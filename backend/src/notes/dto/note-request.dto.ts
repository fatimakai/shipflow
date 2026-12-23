import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, MinLength, ValidateIf } from 'class-validator';
import { IsStorableText } from '../note-content';
import { NOTE_BODY_MAX_CHARS, NOTE_TITLE_MAX_CHARS } from '../notes.constants';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Validates a field whenever it is present, including as `null`. */
const whenPresent = (_object: unknown, value: unknown): boolean =>
  value !== undefined;

export class CreateNoteDto {
  @ApiProperty({
    example: 'Release checklist',
    minLength: 1,
    maxLength: NOTE_TITLE_MAX_CHARS,
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @IsStorableText(NOTE_TITLE_MAX_CHARS)
  title!: string;

  @ApiProperty({ minLength: 1, maxLength: NOTE_BODY_MAX_CHARS })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @IsStorableText(NOTE_BODY_MAX_CHARS)
  body!: string;
}

export class UpdateNoteDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: NOTE_TITLE_MAX_CHARS })
  @Transform(trim)
  @ValidateIf(whenPresent)
  @IsString()
  @MinLength(1)
  @IsStorableText(NOTE_TITLE_MAX_CHARS)
  title?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: NOTE_BODY_MAX_CHARS })
  @Transform(trim)
  @ValidateIf(whenPresent)
  @IsString()
  @MinLength(1)
  @IsStorableText(NOTE_BODY_MAX_CHARS)
  body?: string;
}
