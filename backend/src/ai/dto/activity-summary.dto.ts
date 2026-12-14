import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  ACTIVITY_SUMMARY_DEFAULT_DAYS,
  ACTIVITY_SUMMARY_MAX_DAYS,
} from '../ai.constants';

export class ActivitySummaryRequestDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: ACTIVITY_SUMMARY_MAX_DAYS,
    default: ACTIVITY_SUMMARY_DEFAULT_DAYS,
    description: 'How many days of workspace activity to summarise.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ACTIVITY_SUMMARY_MAX_DAYS)
  days?: number;
}

export class ActivitySummaryResponseDto {
  @ApiProperty({ example: 'Quiet week with one failed sign-in burst' })
  headline!: string;

  @ApiProperty({ type: [String] })
  highlights!: string[];

  @ApiProperty({ type: [String] })
  risks!: string[];

  @ApiProperty({ example: 7 })
  periodDays!: number;

  @ApiProperty({
    example: 42,
    description: 'Audit events counted by the server, not by the model.',
  })
  eventCount!: number;

  @ApiProperty({
    description:
      'False when there was no activity and the model was not called.',
  })
  aiGenerated!: boolean;

  @ApiProperty({ format: 'date-time' })
  generatedAt!: string;
}
