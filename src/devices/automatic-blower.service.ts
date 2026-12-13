import { BadRequestException, ConflictException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { IsBoolean, IsNumber, IsOptional, IsIn, Matches, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Device } from './device.entity';
import { SensorReading } from './sensor-reading.entity';
import { HaRelayService } from '../home-assistant/ha-relay.service';
import { automationLog } from '../logs/automation-log';

export class BlowerScheduleDto {
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) start: string;
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) end: string;
  @IsIn(['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura']) timeZone: string;
}

export class BlowerAutomationDto {
  @IsBoolean() enabled: boolean;
  @IsNumber() @Min(1) @Max(60) onTemperature: number;
  @IsNumber() @Min(0) @Max(59) offTemperature: number;
  @IsOptional() @ValidateNested() @Type(() => BlowerScheduleDto)
  schedule?: BlowerScheduleDto | null;
}

// Start inclusive, end exclusive; a range crossing midnight continues the next day.
export function isBlowerScheduleActive(schedule: BlowerScheduleDto, now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-GB', {timeZone: schedule.timeZone,
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts(new Date(now));
  const time = `${parts.find(p => p.type === 'hour')!.value}:${parts.find(p => p.type === 'minute')!.value}`;
  return schedule.start < schedule.end ? time >= schedule.start && time < schedule.end :
    time >= schedule.start || time < schedule.end;
}

@Injectable()
export class AutomaticBlowerService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private stopping = false;
  private readonly locks = new Set<number>();
  private readonly failures = new Set<number>();
  constructor(@InjectRepository(Device) private devices: Repository<Device>,
    @InjectRepository(SensorReading) private readings: Repository<SensorReading>,
    private relays: HaRelayService) {}

  onModuleInit() {
    this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 10000);
    void this.tick().catch(() => {});
  }
  onModuleDestroy() { this.stopping = true; clearInterval(this.timer); }
  status(d: Device) {
    return {config: d.blowerAutomation || {enabled: false, onTemperature: 30, offTemperature: 28},
      state: d.blowerAutomationState || {message: 'Mode manual. Anda mengatur ON/OFF blower.'}};
  }
  async save(id: number, config: BlowerAutomationDto) {
    if (this.locks.has(id)) throw new ConflictException('Blower sedang diperiksa. Coba lagi sebentar.');
    if (!Number.isFinite(config.onTemperature) || !Number.isFinite(config.offTemperature) ||
        config.onTemperature < 1 || config.onTemperature > 60 || config.offTemperature < 0 ||
        config.offTemperature >= config.onTemperature) {
      throw new BadRequestException('Suhu untuk berhenti harus lebih rendah daripada suhu untuk menyala.');
    }
    this.locks.add(id);
    try {
      const d = await this.devices.findOneByOrFail({id});
      // Temperature-only clients keep the schedule set on the website.
      const schedule = config.schedule === undefined ? d.blowerAutomation?.schedule : config.schedule;
      if (schedule && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.start) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.end) || schedule.start === schedule.end ||
          !['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura'].includes(schedule.timeZone))) {
        throw new BadRequestException('Isi jam mulai dan selesai yang berbeda serta zona waktu WIB, WITA, atau WIT.');
      }
      await this.devices.update(id, {blowerAutomation: {enabled: config.enabled,
        onTemperature: config.onTemperature, offTemperature: config.offTemperature, schedule}, blowerAutomationState: {
        message: config.enabled ? 'Otomatis aktif. Menunggu pemeriksaan suhu berikutnya.' : 'Mode manual. Anda mengatur ON/OFF blower.',
      }});
      automationLog('Blower', d, 'settings', {config: {...config, schedule},entity:d.haMcbEntity});
      return this.status(await this.devices.findOneByOrFail({id}));
    } finally { this.locks.delete(id); }
  }
  private async states(): Promise<{entity_id:string;state:string;attributes?:{unit_of_measurement?:string};last_reported?:string;last_updated?:string}[]> {
    const base = (process.env.HA_BASE_URL || '').replace(/\/+$/, '');
    if (!base || !process.env.HA_TOKEN) throw new BadRequestException('Home Assistant belum tersedia. Periksa sambungan blower.');
    const response = await fetch(`${base}/api/states`, {headers:{Authorization:`Bearer ${process.env.HA_TOKEN}`},signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw new BadRequestException('Status blower belum bisa diperiksa.');
    return response.json();
  }
  private switchState(d: Device, states: Awaited<ReturnType<AutomaticBlowerService['states']>>) {
    const value = states.find(s => s.entity_id === d.haMcbEntity)?.state;
    if (value !== 'on' && value !== 'off') throw new BadRequestException('Smart MCB blower tidak tersedia.');
    return value;
  }
  private async temperature(d: Device, states: Awaited<ReturnType<AutomaticBlowerService['states']>>) {
    const ids = [...new Set([d.haEntities?.temperature, d.haEntities?.temperature2, d.haEntities?.temperature3].filter(Boolean))];
    if (ids.length) {
      const values: number[] = [];
      for (const id of ids) {
        const s = states.find(s => s.entity_id === id);
        const value = s?.state.trim() ? Number(s.state) : NaN;
        const unit = s?.attributes?.unit_of_measurement;
        const reportedAt = Date.parse(s?.last_reported || s?.last_updated || '');
        const fresh = Number.isFinite(reportedAt) && Date.now()-reportedAt <= 120000 && reportedAt-Date.now() <= 5000;
        if (fresh && Number.isFinite(value) && value>=-40 && value<=80 && (unit==='\u00b0C' || unit==='C')) values.push(value);
      }
      if (values.length) return values.reduce((a,b)=>a+b,0)/values.length;
    } else {
      const r = await this.readings.findOne({where:{deviceId:d.id},order:{id:'DESC'}});
      // Cached HA rows cannot substitute for a missing live HA mapping.
      if (r && r.source !== 'ha' && r.createdAt && Date.now()-r.createdAt.getTime() <= 120000 && r.createdAt.getTime()-Date.now() <= 5000 && r.temperature != null && Number.isFinite(r.temperature) && r.temperature>=-40 && r.temperature<=80) return r.temperature;
    }
    throw new BadRequestException('Menunggu bacaan suhu udara terbaru (maksimal 2 menit), valid, dan bersatuan Celsius.');
  }
  async tick() {
    if (this.stopping) return;
    for (const d of await this.devices.find()) {
      if (!d.blowerAutomation?.enabled || this.locks.has(d.id)) continue;
      this.locks.add(d.id);
      try {
        const states = await this.states();
        const current = this.switchState(d, states);
        const c = d.blowerAutomation;
        const inSchedule = !c.schedule || isBlowerScheduleActive(c.schedule);
        // Outside the window, OFF must not depend on a fresh temperature report.
        const temperature = inSchedule ? await this.temperature(d, states) : undefined;
        const action = !inSchedule ? (current === 'on' ? 'OFF' : undefined) :
          temperature! > c.onTemperature && current === 'off' ? 'ON' :
          temperature! <= c.offTemperature && current === 'on' ? 'OFF' : undefined;
        if (this.stopping) continue;
        let confirmed: string = current;
        if (action) confirmed = (await this.relays.executeMcb(d.id, action, true)).state;
        if (action) automationLog('Blower', d, 'done', {action,confirmed,temperature,entity:d.haMcbEntity,config:c,inSchedule});
        else if (this.failures.has(d.id)) automationLog('Blower',d,'recovered',{confirmed,temperature,entity:d.haMcbEntity});
        this.failures.delete(d.id);
        if (!(await this.devices.findOneByOrFail({id:d.id})).blowerAutomation?.enabled) continue;
        await this.devices.update(d.id, {blowerAutomationState: {temperature, checkedAt:new Date().toISOString(),state:confirmed,
          message: !inSchedule ? 'Blower mati. Di luar rentang jam otomatis.' :
            confirmed === 'on' ? 'Blower menyala untuk membantu menurunkan suhu.' : 'Blower mati. Suhu belum melewati batas menyala.'}});
      } catch (error) {
        this.failures.add(d.id);
        automationLog('Blower',d,'failed',{reason:(error as Error).message,entity:d.haMcbEntity,config:d.blowerAutomation});
        const latest = await this.devices.findOneByOrFail({id:d.id});
        if (latest.blowerAutomation?.enabled) await this.devices.update(d.id, {
          blowerAutomationState:{message:`Otomatis aktif. ${(error as Error).message} Akan dicoba lagi.`,checkedAt:new Date().toISOString()},
        });
      } finally { this.locks.delete(d.id); }
    }
  }
}
