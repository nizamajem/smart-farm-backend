import { IsOptional, IsString, Matches } from 'class-validator';

export const HA_NUTRIENT_NUMBERS = ['targetPpm', 'ppmMin', 'ppmMax', 'targetPh', 'phMin', 'phMax', 'abRunSeconds', 'settleSeconds', 'phRunSeconds', 'phSettleSeconds'] as const;
export type HaNutrientNumber = typeof HA_NUTRIENT_NUMBERS[number];
export type HaNutrientMap = { enabled: string; phEnabled?: string } & Partial<Record<HaNutrientNumber, string>>;

export class HaNutrientsDto {
  @IsString() @Matches(/^(input_boolean\.[a-z0-9_]+)?$/) enabled: string;
  @IsOptional() @IsString() @Matches(/^(input_boolean\.[a-z0-9_]+)?$/) phEnabled?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) phRunSeconds?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) phSettleSeconds?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) targetPpm?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) ppmMin?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) ppmMax?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) targetPh?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) phMin?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) phMax?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) abRunSeconds?: string;
  @IsOptional() @IsString() @Matches(/^(input_number\.[a-z0-9_]+)?$/) settleSeconds?: string;
}
