import { ApiProperty } from '@nestjs/swagger';

export const NOTE_INDEX_STATUSES = [
  'indexed',
  'indexing',
  'not_indexed',
] as const;
export type NoteIndexStatus = (typeof NOTE_INDEX_STATUSES)[number];

class NoteAuthorDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  displayName!: string | null;
}

export class NoteSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ description: 'The start of the body' })
  excerpt!: string;

  @ApiProperty({ type: NoteAuthorDto, nullable: true })
  author!: NoteAuthorDto | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: Date;

  @ApiProperty({
    enum: NOTE_INDEX_STATUSES,
    description: 'Whether the assistant can currently retrieve this note',
  })
  indexStatus!: NoteIndexStatus;

  @ApiProperty({ description: 'Whether the caller may edit or delete it' })
  canEdit!: boolean;
}

export class NoteResponseDto extends NoteSummaryResponseDto {
  @ApiProperty()
  body!: string;
}

class NotePaginationDto {
  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  totalPages!: number;
}

export class NoteListResponseDto {
  @ApiProperty({ type: NoteSummaryResponseDto, isArray: true })
  items!: NoteSummaryResponseDto[];

  @ApiProperty({ type: NotePaginationDto })
  pagination!: NotePaginationDto;
}

export class NotesStatusResponseDto {
  @ApiProperty({ description: 'Whether saved notes are indexed for search' })
  indexingEnabled!: boolean;

  @ApiProperty()
  noteCount!: number;

  @ApiProperty()
  maxNotes!: number;

  @ApiProperty()
  totalBodyChars!: number;

  @ApiProperty()
  maxTotalBodyChars!: number;
}

export class NoteMessageResponseDto {
  @ApiProperty()
  message!: string;
}
