import { BadGatewayException, BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Device } from '../devices/device.entity';
import { IrrigationConfig } from '../devices/irrigation';
import { SettingsService } from '../settings/settings.service';
import { HaIrrigationMap } from './ha-irrigation';

type State = {entity_id:string;state:string;attributes:{min?:number;max?:number;step?:number;unit_of_measurement?:string;has_date?:boolean;has_time?:boolean}};

@Injectable()
export class HaIrrigationService {
  private saving = new Set<number>();
  private mapping = false;
  private versions = new Map<number,number>();
  private desired = new Map<number,boolean>();
  constructor(@InjectRepository(Device) private devices:Repository<Device>, private settings:SettingsService) {}

  private async request<T>(path:string, body?:object):Promise<T> {
    const base=(process.env.HA_BASE_URL||'').replace(/\/+$/,'');
    if(!base || !process.env.HA_TOKEN) throw new ServiceUnavailableException('Home Assistant belum dikonfigurasi.');
    try {
      const response=await fetch(`${base}/api${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${process.env.HA_TOKEN}`,'Content-Type':'application/json'},
        ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(5000)});
      if(!response.ok) throw new Error();
      return await response.json() as T;
    } catch {throw new BadGatewayException('Home Assistant belum merespons. Coba muat ulang penyiraman.');}
  }
  private map(d:Device) {
    if(!d.haIrrigation) throw new BadRequestException('Pemetaan penyiraman Home Assistant belum diatur.');
    return d.haIrrigation;
  }
  async mode(d:Device) {
    const map=this.map(d);
    const state=await this.request<State>(`/states/${encodeURIComponent(map.enabled)}`);
    if(!['on','off'].includes(state.state)) throw new ServiceUnavailableException('Mode penyiraman belum terkonfirmasi.');
    return {source:'home_assistant' as const,config:{enabled:state.state==='on'}};
  }
  async setMode(d:Device,enabled:boolean) {
    const map=this.map(d);
    const revision=(this.versions.get(d.id)||0)+1;
    this.versions.set(d.id,revision);this.desired.set(d.id,enabled);
    const toggle=async(on:boolean)=>{
      await this.request(`/services/input_boolean/turn_${on?'on':'off'}`,{entity_id:map.enabled});
      if((await this.mode(d)).config.enabled!==on) throw new BadGatewayException('Mode penyiraman belum terkonfirmasi.');
    };
    await toggle(enabled);
    if(this.versions.get(d.id)!==revision) await toggle(this.desired.get(d.id)??false);
    return this.mode(d);
  }
  async status(d:Device) {
    const map=this.map(d),states=await this.request<State[]>('/states');
    const get=(id:string)=>{
      const s=states.find(s=>s.entity_id===id);
      if(!s || ['unknown','unavailable',''].includes(s.state)) throw new ServiceUnavailableException(`Helper ${id} belum tersedia.`);
      return s;
    };
    const enabled=get(map.enabled).state;
    if(!['on','off'].includes(enabled)) throw new ServiceUnavailableException('Mode penyiraman belum terkonfirmasi.');
    const duration=get(map.durationMinutes!);
    const minutes=Number(duration.state);
    if(!Number.isInteger(minutes) || minutes<1 || minutes>120) throw new BadRequestException('Durasi penyiraman HA harus 1 sampai 120 menit.');
    if(duration.attributes.unit_of_measurement && !['min','minutes','minute','menit'].includes(duration.attributes.unit_of_measurement)) throw new BadRequestException('Helper durasi penyiraman harus memakai satuan menit.');
    const time=(id:string)=>{
      const s=get(id);
      if(s.attributes.has_date || s.attributes.has_time===false || !/^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(s.state)) throw new BadRequestException(`Helper ${id} harus berupa jam HH:MM tanpa tanggal dan detik tambahan.`);
      return s.state.slice(0,5);
    };
    return {source:'home_assistant' as const,config:{enabled:enabled==='on',timeZone:'Asia/Makassar',sessions:[
      {start:time(map.start1!),durationMinutes:minutes},{start:time(map.start2!),durationMinutes:minutes},
    ]},limits:{durationMinutes:{min:Math.max(1,duration.attributes.min??1),max:Math.min(120,duration.attributes.max??120),step:duration.attributes.step??1,base:duration.attributes.min??0}},
      state:{message:enabled==='on'?'Penyiraman otomatis dijalankan oleh Home Assistant.':'Penyiraman otomatis nonaktif.'}};
  }
  async save(d:Device,c:IrrigationConfig) {
    if(this.mapping || this.saving.has(d.id)) throw new ConflictException('Pengaturan penyiraman sedang disimpan.');
    this.saving.add(d.id);
    try {
      if(!await this.settings.getBool('ha.enabled')) throw new ServiceUnavailableException('Integrasi Home Assistant sedang dimatikan.');
      if(c.sessions.length!==2 || c.sessions[0].durationMinutes!==c.sessions[1].durationMinutes) throw new BadRequestException('Isi dua jam penyiraman dengan satu durasi yang sama.');
      const before=await this.status(d),map=this.map(d),limit=before.limits.durationMinutes;
      const minutes=c.sessions[0].durationMinutes;
      if(minutes<limit.min || minutes>limit.max || Math.abs((minutes-limit.base)/limit.step-Math.round((minutes-limit.base)/limit.step))>1e-6) throw new BadRequestException('Durasi tidak sesuai batas atau langkah helper HA.');
      if(minutes!==before.config.sessions[0].durationMinutes) {
        await this.request('/services/input_number/set_value',{entity_id:map.durationMinutes,value:minutes});
        const actual=await this.request<State>(`/states/${encodeURIComponent(map.durationMinutes!)}`);
        if(Number(actual.state)!==minutes) throw new BadGatewayException('Durasi penyiraman belum terkonfirmasi.');
      }
      for(const [i,key] of [[0,'start1'],[1,'start2']] as const) if(c.sessions[i].start!==before.config.sessions[i].start) {
        await this.request('/services/input_datetime/set_datetime',{entity_id:map[key],time:`${c.sessions[i].start}:00`});
        const actual=await this.request<State>(`/states/${encodeURIComponent(map[key]!)}`);
        if(actual.state!==c.sessions[i].start && actual.state!==`${c.sessions[i].start}:00`) throw new BadGatewayException('Jam penyiraman belum terkonfirmasi.');
      }
      // Numeric/time edits leave the independent HA mode unchanged.
      return this.status(d);
    } finally {this.saving.delete(d.id);}
  }
  async saveMapping(id:number,dto:HaIrrigationMap) {
    if(this.mapping || this.saving.size) throw new ConflictException('Pemetaan penyiraman sedang digunakan.');
    this.mapping=true;
    try {
      const d=await this.devices.findOneByOrFail({id});
      if(d.growingMedium!=='soil') throw new BadRequestException('Penyiraman ini tersedia untuk greenhouse media tanah.');
      const entries=Object.entries(dto).filter(([k,v])=>['enabled','durationMinutes','start1','start2'].includes(k)&&!!v);
      const map=entries.length?Object.fromEntries(entries) as unknown as HaIrrigationMap:null;
      if(map) {
        if(!/^input_boolean\.[a-z0-9_]+$/.test(map.enabled||'') || !/^input_number\.[a-z0-9_]+$/.test(map.durationMinutes||'') ||
          !/^input_datetime\.[a-z0-9_]+$/.test(map.start1||'') || !/^input_datetime\.[a-z0-9_]+$/.test(map.start2||'')) throw new BadRequestException('Petakan sakelar otomatis, durasi menit, dan dua jam penyiraman HA.');
        const ids=Object.values(map);
        if(new Set(ids).size!==ids.length) throw new BadRequestException('Setiap parameter harus memakai entity berbeda.');
        if((await this.devices.find()).some(other=>other.id!==id&&Object.values(other.haIrrigation||{}).some(v=>ids.includes(v)))) throw new BadRequestException('Entity penyiraman sudah dipakai greenhouse lain.');
        await this.status({...d,haIrrigation:map});
      }
      await this.devices.update(id,{haIrrigation:map,
        ...(map?{irrigationAutomation:d.irrigationAutomation?{...d.irrigationAutomation,enabled:false}:null,irrigationState:{stopPending:false,message:'Penyiraman mengikuti Home Assistant.'}}:{})});
      return this.devices.findOneByOrFail({id});
    } finally {this.mapping=false;}
  }
}
