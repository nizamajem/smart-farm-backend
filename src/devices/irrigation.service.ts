import { BadRequestException, ConflictException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Device } from './device.entity';
import { PanelAccessoriesService } from './panel-accessories.service';
import { defaultIrrigation, IrrigationConfig, irrigationActive } from './irrigation';
import { automationLog } from '../logs/automation-log';
import { HaIrrigationService } from '../home-assistant/ha-irrigation.service';

@Injectable()
export class IrrigationService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private stopping=false;
  private locks=new Set<number>();
  private failures=new Set<number>();
  constructor(@InjectRepository(Device) private devices:Repository<Device>, private accessories:PanelAccessoriesService, private ha?:HaIrrigationService) {}
  onModuleInit() {
    this.timer=setInterval(()=>{void this.tick().catch(()=>{});},5000);
    void this.tick().catch(()=>{});
  }
  onModuleDestroy() {this.stopping=true;clearInterval(this.timer);}
  status(d:Device) {
    if(d.haIrrigation) {
      if(!this.ha) throw new ConflictException('Kontrol penyiraman HA belum tersedia.');
      return this.ha.status(d);
    }
    return {source:'backend' as const,config:d.irrigationAutomation||defaultIrrigation(),state:d.irrigationState||{message:'Penyiraman otomatis nonaktif.'}};
  }
  async mode(d:Device,enabled?:boolean) {
    if(!d.haIrrigation || !this.ha) throw new BadRequestException('Petakan otomatis penyiraman Home Assistant terlebih dahulu.');
    return enabled===undefined?this.ha.mode(d):this.ha.setMode(d,enabled);
  }
  async save(id:number,c:IrrigationConfig) {
    if(this.locks.has(id))throw new ConflictException('Penyiraman sedang diperiksa. Coba lagi sebentar.');
    if(typeof c.enabled!=='boolean' || !['Asia/Jakarta','Asia/Makassar','Asia/Jayapura'].includes(c.timeZone) ||
      !Array.isArray(c.sessions) || !c.sessions.length || c.sessions.length>8 || c.sessions.some(s=>
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.start) || !Number.isInteger(s.durationMinutes) || s.durationMinutes<1 || s.durationMinutes>120)) {
      throw new BadRequestException('Isi jam penyiraman dan durasi 1 sampai 120 menit.');
    }
    // Reject overlaps, including sessions crossing midnight.
    const minutes=new Set<number>();
    for(const s of c.sessions) {
      const [h,m]=s.start.split(':').map(Number);
      for(let i=0;i<s.durationMinutes;i++) {
        const minute=(h*60+m+i)%1440;
        if(minutes.has(minute))throw new BadRequestException('Jadwal penyiraman tidak boleh bertumpuk.');
        minutes.add(minute);
      }
    }
    this.locks.add(id);
    try {
      const d=await this.devices.findOneByOrFail({id});
      if(d.growingMedium!=='soil')throw new BadRequestException('Jadwal penyiraman tersedia untuk media tanah.');
      if(d.haIrrigation) {
        if(!this.ha) throw new ConflictException('Kontrol penyiraman HA belum tersedia.');
        return this.ha.save(d,c);
      }
      const stopPending=!!d.irrigationState?.stopPending || !!d.irrigationAutomation?.enabled && !c.enabled;
      await this.devices.update(id,{irrigationAutomation:{...c,sessions:c.sessions.map(s=>({...s}))},irrigationState:{stopPending,
        message:c.enabled?'Otomatis aktif. Mengikuti jadwal penyiraman.':stopPending?'Menunggu konfirmasi pompa mati.':'Penyiraman otomatis nonaktif.'}});
      automationLog('Penyiraman',d,'settings',{config:c,stopPending,entity:d.accessories?.plugs[0]?.entity});
      return this.status(await this.devices.findOneByOrFail({id}));
    } finally {this.locks.delete(id);}
  }
  async tick() {
    if(this.stopping)return;
    for(const initial of await this.devices.find()) {
      if(initial.haIrrigation || (!initial.irrigationAutomation?.enabled && !initial.irrigationState?.stopPending) || this.locks.has(initial.id))continue;
      this.locks.add(initial.id);
      try {
        const d=await this.devices.findOneByOrFail({id:initial.id});
        if(d.haIrrigation) continue;
        const c=d.irrigationAutomation;
        const on=!!c?.enabled && d.growingMedium==='soil' && irrigationActive(c) && !d.irrigationState?.stopPending;
        const status=await this.accessories.status(d);
        const pump=status.plugs.find(p=>p.key==='plug1');
        if(!pump || !['on','off'].includes(pump.state||''))throw new Error('Pompa penyiraman belum tersedia.');
        if(this.stopping)return;
        if(pump.state!==(on?'on':'off')) {
          await this.accessories.command(d,{key:'plug1',action:on?'ON':'OFF'},true);
          automationLog('Penyiraman',d,'done',{action:on?'ON':'OFF',config:c,entity:d.accessories?.plugs[0]?.entity});
        }
        if(this.failures.delete(d.id))automationLog('Penyiraman',d,'recovered',{state:on?'on':'off'});
        const latest=await this.devices.findOneByOrFail({id:d.id});
        if(JSON.stringify(latest.irrigationAutomation)!==JSON.stringify(c))continue;
        await this.devices.update(d.id,{irrigationState:{state:on?'on':'off',stopPending:false,checkedAt:new Date().toISOString(),
          message:on?'Sedang menyiram. Pompa berhenti saat jadwal selesai.':c?.enabled?'Menunggu jadwal penyiraman berikutnya.':'Penyiraman otomatis nonaktif. Pompa mati.'}});
      } catch(error) {
        this.failures.add(initial.id);
        automationLog('Penyiraman',initial,'failed',{reason:(error as Error).message,config:initial.irrigationAutomation,stopPending:initial.irrigationState?.stopPending,entity:initial.accessories?.plugs[0]?.entity});
        await this.devices.update(initial.id,{irrigationState:{...(await this.devices.findOneByOrFail({id:initial.id})).irrigationState,
          message:`${(error as Error).message} Akan dicoba lagi.`,checkedAt:new Date().toISOString()}});
      } finally {this.locks.delete(initial.id);}
    }
  }
}
