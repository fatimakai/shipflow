import { ApiProperty } from '@nestjs/swagger';

export class AiStatusResponseDto {
  @ApiProperty({
    description: 'Whether the AI assistant is enabled and configured',
  })
  enabled!: boolean;
}
