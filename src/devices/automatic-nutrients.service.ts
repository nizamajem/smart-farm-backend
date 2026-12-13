import { BadRequestException, ConflictException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Device } from './device.entity';
import { SensorReading } from './sensor-reading.entity';
import { NutrientsService } from './nutrients.service';
import { AutomaticNutrientsDto, nutrientRange } from './automatic-nutrients';
import { PanelAccessoriesService } from './panel-accessories.service';
import { HaNutrientsService } from '../home-assistant/ha-nutrients.service';

@Injectable()
export class AutomaticNutrientsService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly locks = new Set<number>();
  private stopping = false;
  constructor(@InjectRepository(Device) private devices: Repository<Device>, @InjectRepository(SensorReading) private readings: Repository<SensorReading>, private nutrients: NutrientsService, private accessories: PanelAccessoriesService, private haNutrients?: HaNutrientsService) {}

  async current(d: Device) {
    if (d.haNutrients) {
      if (!this.haNutrients) throw new ConflictException('Kontrol Home Assistant belum tersedia.');
      return this.haNutrients.status(d);
    }
    return {source: 'backend', ...this.status(d)};
  }

  async mode(d: Device) {
    if (!this.haNutrients) throw new ConflictException('Kontrol Home Assistant belum tersedia.');
    return this.haNutrients.mode(d);
  }

  async setMode(d: Device, enabled: boolean) {
    if (!this.haNutrients) throw new ConflictException('Kontrol Home Assistant belum tersedia.');
    return this.haNutrients.setMode(d, enabled);
  }

  private async circulationReady(d: Device): Promise<boolean> {
    try { return await this.accessories.circulationRunning(d); }
    catch { return false; }
  }
  async onModuleInit() {
    // Persist the farmer's mode; interrupted doses are reviewed by evaluate before any retry.
    this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 10000);
  }
  onModuleDestroy() { this.stopping = true; clearInterval(this.timer); }
  status(d: Device) {
    const c = d.automaticNutrients;
    return {config:c?{...c,abRunSeconds:c.abRunSeconds??1,...nutrientRange(c),stages:[],plantedOn:undefined,fromDay:undefined,toDay:undefined}:null,
      state:d.automaticState,hst:null,targets:c?nutrientRange(c):null,history:[]};
  }
  async save(id:number, config:AutomaticNutrientsDto) {
    if (config.enabled === false) {
      const device = await this.devices.findOneByOrFail({id});
      if (device.haNutrients) {
        if (!this.haNutrients) throw new ConflictException('Kontrol Home Assistant belum tersedia.');
        return this.haNutrients.save(device, config);
      }
    }
    if (this.locks.has(id)) throw new ConflictException('Evaluasi otomatis sedang berjalan. Coba lagi sebentar.');
    this.locks.add(id);
    try {
      const d = await this.devices.findOneByOrFail({id});
      if (d.haNutrients) {
        if (!this.haNutrients) throw new ConflictException('Kontrol Home Assistant belum tersedia.');
        return await this.haNutrients.save(d, config);
      }
      if (d.growingMedium === 'soil' && config.enabled) throw new BadRequestException('Media tanah tidak menggunakan pencampuran nutrisi.');
      const range=nutrientRange(config);
      const abRunSeconds=config.abRunSeconds ?? d.automaticNutrients?.abRunSeconds ?? 1;
      if(!Number.isInteger(abRunSeconds) || abRunSeconds<1 || abRunSeconds>60) throw new BadRequestException('Lama A+B sekali jalan harus 1 sampai 60 detik.');
      if (!Number.isInteger(config.settleSeconds) || config.settleSeconds < 60 || config.settleSeconds > 3600) throw new BadRequestException('Waktu pengadukan backend harus 60 sampai 3600 detik.');
      for(const c of [config]) {
        if ((c.ppmMin==null)!==(c.ppmMax==null) || (c.phMin==null)!==(c.phMax==null)) throw new BadRequestException('Isi kedua batas min dan maks.');
        const r=nutrientRange(c);
        if(!Object.values(r).every(Number.isFinite) || r.ppmMin<1 || r.ppmMax>10000 || r.ppmMin>=r.ppmMax || r.phMin<=0 || r.phMax>=14 || r.phMin>=r.phMax) throw new BadRequestException('Batas minimum harus lebih kecil daripada maksimum.');
      }
      config={...config,...range,abRunSeconds,plantedOn:undefined,fromDay:undefined,toDay:undefined,
        targetPpm:(range.ppmMin+range.ppmMax)/2,targetPh:(range.phMin+range.phMax)/2,
        ppmTolerance:(range.ppmMax-range.ppmMin)/2,phTolerance:(range.phMax-range.phMin)/2};
      const stages: [] = [];
      // The evaluation lock prevents another dose while settings and current jobs change.
      if(d.automaticNutrients?.enabled || d.automaticState?.phase) {
        await this.nutrients.stop(id,true); await this.nutrients.stopPh(id,true);
      }
      await this.devices.update(id,{automaticNutrients:{...config,stages},automaticState:{cycles:0,message:config.enabled?'Menunggu pembacaan sensor terbaru.':'Otomatis nonaktif.'},nutrientSettingsHistory:[{savedAt:new Date().toISOString(),config:{...config,stages},recipe:d.nutrientRecipe},...(d.nutrientSettingsHistory||[])].slice(0,50)});
      return this.status(await this.devices.findOneByOrFail({id}));
    } finally {this.locks.delete(id);}
  }
  private async pause(d:Device,message:string,requiresReview=false) {
    const latest=await this.devices.findOneByOrFail({id:d.id});
    if (!latest.automaticNutrients?.enabled) return;
    const running=latest.lastMix?.status==='running' || latest.lastPhDose?.status==='running';
    const review=requiresReview || running;
    if (latest.growingMedium==='soil') {
      await this.devices.update(d.id,{automaticNutrients:{...latest.automaticNutrients,enabled:false}});
    }
    await this.devices.update(d.id,{automaticState:{...latest.automaticState,
      ...(review?{phase:undefined}:{}),cycles:latest.automaticState?.cycles||0,
      paused:true,requiresReview:review,message:review?`${message} Periksa alat lalu tekan Lanjutkan Otomatis.`:message}});
    if(latest.lastMix?.status==='running')await this.nutrients.stop(d.id,true);
    if(latest.lastPhDose?.status==='running')await this.nutrients.stopPh(d.id,true);
  }
  async tick() {
    if(this.stopping)return;
    for(const d of await this.devices.find()) {
      if(d.haNutrients || !d.automaticNutrients?.enabled || this.locks.has(d.id))continue;
      this.locks.add(d.id);
      try {await this.evaluate(d);} catch {const latest=await this.devices.findOneByOrFail({id:d.id});await this.pause(latest,'Otomatis aktif, menunggu pembacaan atau sambungan alat.',!!latest.automaticState?.phase);}
      finally {this.locks.delete(d.id);}
    }
  }
  private async evaluate(d:Device) {
    if (d.growingMedium === 'soil') {await this.pause(d,'Media tanah. Pencampuran nutrisi nonaktif.');return;}
    const c=d.automaticNutrients!;
    if (d.automaticState?.requiresReview) return;
    const state={...(d.automaticState || {cycles:0,message:''}),paused:false,requiresReview:false};
    const targets=this.status(d).targets;
    if(!targets)return;
    // Check even during dosing/settling and before cached-reading early returns.
    if (!await this.circulationReady(d)) {
      await this.pause(d,'Otomatis aktif, menunggu Pompa Sirkulasi menyala dan terkonfirmasi ON.');
      return;
    }
    if(d.lastMix?.status==='running' || d.lastPhDose?.status==='running')return;
    let waitUntil=state.waitUntil;
    if(state.phase) {
      const job=state.phase==='ppm'?d.lastMix:d.lastPhDose;
      if(!job || job.status!=='completed') {await this.pause(d,'Dosis dihentikan atau gagal.',true);return;}
      waitUntil=new Date(Date.parse(job.finishedAt!)+c.settleSeconds*1000).toISOString();
      await this.devices.update(d.id,{automaticState:{...state,phase:undefined,waitUntil,message:'Menunggu pencampuran dan pembacaan baru.'}});
    }
    if(waitUntil && Date.now()<Date.parse(waitUntil))return;
    const reading=await this.readings.findOne({where:{deviceId:d.id},order:{id:'DESC'}});
    if(!reading || reading.source!=='ha' && (Date.now()-reading.createdAt.getTime()>120000 || reading.createdAt.getTime()>Date.now()+5000)) {
      await this.pause(d,'Otomatis aktif, menunggu bacaan sensor terbaru.');return;
    }
    if(reading.source!=='ha' && (reading.id===state.lastReadingId || waitUntil && reading.createdAt.getTime()<=Date.parse(waitUntil)))return;
    let sensorReport: string | undefined;
    // HA sync can insert cached values. Require the underlying sensor to report again.
    if (reading.source === 'ha') {
      const base = (process.env.HA_BASE_URL || '').replace(/\/+$/, '');
      if (!base || !process.env.HA_TOKEN) throw new Error('HA unavailable');
      const response = await fetch(`${base}/api/states`, {headers:{Authorization:`Bearer ${process.env.HA_TOKEN}`},signal:AbortSignal.timeout(5000)});
      if (!response.ok) throw new Error('HA unavailable');
      const samples = await response.json() as {entity_id:string;state:string;last_reported?:string;last_updated:string}[];
      const reports: string[] = [];
      for (const metric of [ ...(c.ppmEnabled ? ['tds'] as const : []), ...(c.phEnabled ? ['ph'] as const : []) ]) {
        const sample = samples.find(s => s.entity_id === d.haEntities?.[metric]);
        const timestamp = Date.parse(sample?.last_reported || sample?.last_updated || '');
        const value = sample?.state.trim() ? Number(sample.state) : NaN;
        if (!Number.isFinite(timestamp) || Date.now()-timestamp>120000 || timestamp>Date.now()+5000 || !Number.isFinite(value)) {
          await this.pause(d,'Otomatis aktif, menunggu laporan sensor PPM/pH terbaru.');return;
        }
        if(waitUntil && timestamp<=Date.parse(waitUntil))return;
        reading[metric]=value;
        reports.push(`${metric}:${timestamp}:${value}`);
      }
      sensorReport = reports.join('|');
      if (sensorReport === state.lastSensorReport) return;
    }

    if(c.ppmEnabled && (reading.tds==null || !Number.isFinite(reading.tds) || reading.tds<0) || c.phEnabled && (reading.ph==null || !Number.isFinite(reading.ph) || reading.ph<=0 || reading.ph>=14)) {
      await this.pause(d,'Otomatis aktif, menunggu nilai sensor PPM/pH yang valid.');return;
    }
    let phase:'ppm'|'ph'|undefined;
    const ppmMid=(targets.ppmMin+targets.ppmMax)/2;
    const phMid=(targets.phMin+targets.phMax)/2;
    // Each fresh sample drives a bounded dose; no assumed ml-to-PPM/pH conversion.
    const ppmCorrecting=c.ppmEnabled && reading.tds!<ppmMid;
    // A small central band avoids alternating Up/Down due to sensor rounding.
    const phBand=Math.min(0.05,(targets.phMax-targets.phMin)/10);
    const phCorrecting=c.phEnabled ? (reading.ph!<phMid-phBand-1e-9?'phUp':reading.ph!>phMid+phBand+1e-9?'phDown':undefined) : undefined;
    if(ppmCorrecting) phase='ppm';
    else if(phCorrecting) phase='ph';
    if(!phase) {
      await this.devices.update(d.id,{automaticState:{cycles:0,lastReadingId:reading.id,lastSensorReport:sensorReport,message:c.ppmEnabled && reading.tds!>targets.ppmMax?'PPM di atas target. Penambahan nutrisi berhenti; periksa pengenceran air.':'Target stabil. Memantau sensor.'}});return;
    }
    if(state.cycles>=c.maxCycles) {await this.pause(d,'Batas siklus tercapai. Periksa sensor dan larutan.',true);return;}
    if(this.stopping || !(await this.devices.findOneByOrFail({id:d.id})).automaticNutrients?.enabled)return;
    if (!await this.circulationReady(await this.devices.findOneByOrFail({id:d.id}))) {
      await this.pause(d,'Otomatis aktif, menunggu konfirmasi Pompa Sirkulasi sebelum menambahkan larutan.');
      return;
    }
    // Reserve durable cycle before dispatch; a restart never repeats the dose.
    await this.devices.update(d.id,{automaticState:{cycles:state.cycles+1,lastReadingId:reading.id,lastSensorReport:sensorReport,ppmCorrecting,phase,message:phase==='ppm'?'Menambahkan nutrisi A + B.':'Menyesuaikan pH.'}});
    if(phase==='ppm') {
      await this.nutrients.start(d.id,{liters:c.abDoseLiters,newWater:false,mode:'correction',requestId:`auto-ppm-${d.id}-${reading.id}-${Date.now()}`,calibrationKey:''},d.ownerId,true);
    } else {
      const channel=phCorrecting!;
      await this.nutrients.startPh(d.id,{channel,ml:c.phDoseMl,requestId:`auto-ph-${d.id}-${reading.id}-${Date.now()}`,calibrationKey:''},d.ownerId,true);
    }
  }
}
