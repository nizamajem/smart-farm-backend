import { IsNumber, IsInt, Max, Min } from 'class-validator';

/** Draft settings only. No HA entity or automatic actuation exists yet. */
export class PhAutomationSettingsDto {
  @IsNumber() @Min(.01) @Max(13.99) targetPh: number;
  @IsInt() @Min(1) @Max(60) upSeconds: number;
  @IsInt() @Min(1) @Max(60) downSeconds: number;
  @IsInt() @Min(1) @Max(3600) settleSeconds: number;
}
