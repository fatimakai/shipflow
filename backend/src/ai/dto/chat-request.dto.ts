import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AI_MESSAGE_ABSOLUTE_MAX_CHARS } from '../ai.constants';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class AiChatRequestDto {
  @ApiProperty({
    example: 'What does the Admin role let someone do?',
    minLength: 1,
    maxLength: AI_MESSAGE_ABSOLUTE_MAX_CHARS,
    description:
      'The configured AI_MAX_INPUT_CHARS limit may be lower than this maximum.',
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(AI_MESSAGE_ABSOLUTE_MAX_CHARS)
  message!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Continue one of your own conversations in this organization.',
  })
  @IsOptional()
  @IsUUID()
  conversationId?: string;

  @ApiPropertyOptional({
    description:
      'Answer from the organization’s workspace notes, with citations.',
  })
  @IsOptional()
  @IsBoolean()
  useNotes?: boolean;
}
