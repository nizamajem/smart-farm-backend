import { IsOptional, IsString, Matches } from 'class-validator';

export class HaIrrigationMap {
  @IsString() @Matches(/^(input_boolean\.[a-z0-9_]+)?$/) enabled: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) durationMinutes?: string;
  @IsOptional() @IsString() @Matches(/^(input_datetime\.[a-z0-9_]+)?$/) start1?: string;
  @IsOptional() @IsString() @Matches(/^(input_datetime\.[a-z0-9_]+)?$/) start2?: string;
}
