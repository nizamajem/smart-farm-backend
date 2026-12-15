import { IsNumber, IsInt, IsOptional, Max, Min } from 'class-validator';

/** HA uses a min/max range; targetPh is accepted only for legacy drafts. */
export class PhAutomationSettingsDto {
  @IsOptional() @IsNumber() @Min(.01) @Max(13.99) targetPh?: number;
  @IsOptional() @IsNumber() @Min(.01) @Max(13.99) phMin?: number;
  @IsOptional() @IsNumber() @Min(.01) @Max(13.99) phMax?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) upSeconds?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) downSeconds?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3600) settleSeconds?: number;
}
