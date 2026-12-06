import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, Matches, Max, Min, ValidateNested } from 'class-validator';

export class IrrigationSession {
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) start: string;
  @IsInt() @Min(1) @Max(120) durationMinutes: number;
}
export class IrrigationConfig {
  @IsBoolean() enabled: boolean;
  @IsIn(['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura']) timeZone: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(8) @ValidateNested({each:true}) @Type(() => IrrigationSession)
  sessions: IrrigationSession[];
}
export type IrrigationState = {message: string; checkedAt?: string; stopPending?: boolean; state?: string};
export const defaultIrrigation = (): IrrigationConfig => ({enabled:false,timeZone:'Asia/Makassar',
  sessions:[{start:'07:00',durationMinutes:15},{start:'16:50',durationMinutes:15}]});
export function irrigationActive(c: IrrigationConfig, now = Date.now()): boolean {
  const parts = new Intl.DateTimeFormat('en-GB',{timeZone:c.timeZone,hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(now));
  const part = (key:string) => Number(parts.find(p=>p.type===key)!.value);
  const seconds = part('hour')*3600+part('minute')*60+part('second');
  return c.sessions.some(s=>{
    const [h,m]=s.start.split(':').map(Number);
    return (seconds-(h*3600+m*60)+86400)%86400 < s.durationMinutes*60;
  });
}
