import { BadGatewayException, BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Device } from './device.entity';
import { SettingsService } from '../settings/settings.service';
import { AccessoryCommand, defaultAccessories, defaultTanks, PanelAccessories } from './panel-accessories';
import type { HaState } from '../home-assistant/home-assistant.service';
import { irrigationActive } from './irrigation';
import { logHub } from '../logs/log-hub';
import { HaIrrigationService } from '../home-assistant/ha-irrigation.service';

@Injectable()
export class PanelAccessoriesService {
  private busy = new Set<number>();
  private saving = false;
  constructor(@InjectRepository(Device) private devices: Repository<Device>, private settings: SettingsService, private haIrrigation?:HaIrrigationService) {}

  async circulationRunning(device: Device): Promise<boolean> {
    const entity = device.accessories?.plugs?.[1]?.entity;
    if (!entity) return false;
    const states = await this.request('/states');
    return states.some(state => state.entity_id === entity && state.state === 'on');
  }

  private async request(path: string, body?: object): Promise<HaState[]> {
    const base = (process.env.HA_BASE_URL || '').replace(/\/+$/, '');
    if (!base || !process.env.HA_TOKEN) throw new ServiceUnavailableException('Home Assistant belum dihubungkan.');
    try {
      const response = await fetch(`${base}/api${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${process.env.HA_TOKEN}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch { throw new BadGatewayException('Panel belum merespons. Perbarui status sebelum mencoba lagi.'); }
  }

  async save(device: Device, config: PanelAccessories) {
    if (this.saving || this.busy.size) throw new ConflictException('Tunggu perintah selesai.');
    this.saving = true;
    this.busy.add(device.id);
    try {
      if (!config.level || !config.valve) throw new BadRequestException('Lengkapi pengaturan level air dan valve.');
      // Rebuild only fields supported by each device type.
      const clean: PanelAccessories = {
        ...(config.irrigationValve ? {irrigationValve:{name:config.irrigationValve.name.trim(),entity:config.irrigationValve.entity||''}} : {}),
        curtain: { name: config.curtain?.name?.trim() || 'Tirai GH', entity: config.curtain?.entity || '' },
        tanks: (config.tanks || defaultTanks()).map(t => ({ key: t.key, entity: t.entity || '', mode: t.mode, ...(t.mode === 'calibrated' ? {emptyValue: t.emptyValue, fullValue: t.fullValue} : {}) })),
      plugs: config.plugs.map(p => ({ name: p.name.trim(), entity: p.entity || '' })),
        valve: { name: config.valve.name.trim(), entity: config.valve.entity || '' },
        level: { name: config.level.name.trim(), status: config.level.status || '', depth: config.level.depth || '' },
        soils: config.soils.map(s => ({ name: s.name.trim(), moisture: s.moisture || '', temperature: s.temperature || '' })),
      };
      if ([...clean.plugs, clean.valve, clean.level, ...clean.soils, ...(clean.irrigationValve?[clean.irrigationValve]:[])].some(p => !p.name)) throw new BadRequestException('Isi nama setiap perlengkapan.');
      if (new Set(clean.tanks!.map(t => t.key)).size !== 3) throw new BadRequestException('Isi tiga tandon berbeda: utama, A, dan B.');
      for (const tank of clean.tanks!) {
        if (tank.mode === 'calibrated' && (!Number.isFinite(tank.emptyValue) || !Number.isFinite(tank.fullValue) || tank.emptyValue === tank.fullValue)) throw new BadRequestException('Isi nilai kosong dan penuh yang berbeda untuk kalibrasi tandon.');
      }
      const controls = [...clean.plugs, clean.valve, clean.curtain!, ...(clean.irrigationValve?[clean.irrigationValve]:[])];
      const switches = controls.map(p => p.entity).filter(Boolean) as string[];
      const duplicate = switches.find((id, i) => switches.indexOf(id) !== i);
      if (duplicate) throw new BadRequestException(`Entity ${duplicate} dipakai oleh ${controls.filter(p => p.entity === duplicate).map(p => p.name).join(' dan ')}. Pilih entity berbeda untuk setiap kontrol.`);
      const all = await this.devices.find();
      const used = all.flatMap(d => [
        ...Object.entries(d.haRelays || {}).map(([key, entity]) => ({entity, label:`${key} di ${d.name}`})),
        {entity:d.haMcbEntity, label:`MCB di ${d.name}`},
        ...(d.id === device.id ? [] : [...(d.accessories?.plugs || []), d.accessories?.valve, d.accessories?.curtain,d.accessories?.irrigationValve]
          .map(p => ({entity:p?.entity, label:`${p?.name} di ${d.name}`}))),
      ]);
      for (const control of controls) {
        const conflict = control.entity && used.find(p => p.entity === control.entity);
        if (conflict) throw new BadRequestException(`Entity ${control.entity} untuk ${control.name} sudah digunakan oleh ${conflict.label}. Pilih entity lain atau lepas pemetaan sebelumnya.`);
      }
      const ids = [...switches, clean.level.status, clean.level.depth,
        ...clean.soils.flatMap(t => [t.moisture, t.temperature]), ...clean.tanks!.map(t => t.entity)].filter((id): id is string => !!id);
      // Mapping only stores IDs; the previous device state does not block edits.
      if (ids.length) {
        const states = await this.request('/states');
        const missing = ids.filter(id => !states.some(s => s.entity_id === id));
        if (missing.length) throw new BadRequestException(`Entity tidak ditemukan di Home Assistant: ${missing.join(', ')}. Muat ulang daftar entity.`);
      }
      await this.devices.update(device.id, { accessories: clean });
      return clean;
    } finally { this.saving = false; this.busy.delete(device.id); }
  }

  async status(device: Device) {
    const config = device.accessories || defaultAccessories();
    const configured = [...config.plugs, config.valve, config.level, ...config.soils, ...(config.irrigationValve?[config.irrigationValve]:[]), ...(config.curtain ? [config.curtain] : []), ...(config.tanks || []).map(t => ({ name: t.key, entity: t.entity }))]
      .some(p => Object.entries(p).some(([key, value]) => key !== 'name' && !!value));
    const states = configured ? await this.request('/states') : [];
    const read = (id?: string, numeric = false) => {
      const state = states.find(s => s.entity_id === id);
      const available = !!state && !['unknown', 'unavailable', ''].includes(state.state);
      const n = available && numeric ? Number(state.state) : null;
      return { entityId: id || null, state: available ? state!.state : null,
        value: n !== null && Number.isFinite(n) ? n : null,
        unit: state?.attributes?.unit_of_measurement || null, updatedAt: state?.last_updated || null };
    };
    return {
      irrigationValve:{key:'irrigationValve',name:config.irrigationValve?.name||'Smart Valve - Penyiraman',...read(config.irrigationValve?.entity)},
      curtain: { key: 'curtain', name: 'Tirai GH', ...read(config.curtain?.entity) },
      tanks: (config.tanks || defaultTanks()).map(t => {
        const reading = read(t.entity, true);
        let percent: number | null = null;
        if (reading.value != null) {
          if (t.mode === 'percent' && reading.unit === '%' && reading.value >= 0 && reading.value <= 100) percent = reading.value;
          if (t.mode === 'calibrated' && Number.isFinite(t.emptyValue) && Number.isFinite(t.fullValue) && t.emptyValue !== t.fullValue) {
            percent = Math.max(0, Math.min(100, (reading.value - t.emptyValue!) / (t.fullValue! - t.emptyValue!) * 100));
          }
        }
        return {key: t.key, name: t.key === 'main' ? 'Tandon Utama' : t.key === 'a' ? 'Tandon Larutan A' : 'Tandon Larutan B', ...reading, percent};
      }),
      growingMedium: device.growingMedium || 'hydroponic',
      plugs: config.plugs.map((p, i) => ({ key: `plug${i + 1}`, name: p.name, ...read(p.entity) })),
      valve: { key: 'valve', name: config.valve.name, ...read(config.valve.entity) },
      level: { name: config.level.name, status: read(config.level.status), depth: read(config.level.depth, true) },
      soils: config.soils.map(s => ({ name: s.name, moisture: read(s.moisture, true), temperature: read(s.temperature, true) })),
    };
  }

  async command(device: Device, dto: AccessoryCommand, automatic = false) {
    if (this.saving || this.busy.has(device.id)) throw new ConflictException('Tunggu perintah selesai.');
    this.busy.add(device.id);
    let entity: string | undefined;
    let disableFailure:unknown;
    try {
      if (!automatic && ['plug1','irrigationValve'].includes(dto.key)) {
        const latest=await this.devices.findOneByOrFail({id:device.id});
        if(latest.haIrrigation) {
          if(!this.haIrrigation) throw new ConflictException('Kontrol penyiraman HA belum tersedia.');
          try {await this.haIrrigation.setMode(latest,false);}
          catch(error) {if(dto.action==='ON')throw error;disableFailure=error;}
        }
        if(latest.irrigationAutomation) await this.devices.update(device.id,{
          irrigationAutomation:{...latest.irrigationAutomation,enabled:false},
          irrigationState:{stopPending:dto.action==='OFF',message:'Kontrol manual digunakan. Jadwal otomatis nonaktif.'},
        });
      }
      if (device.growingMedium === 'soil' && dto.action === 'ON' && !['plug1','valve','irrigationValve'].includes(dto.key)) throw new BadRequestException('Media tanah hanya menggunakan pompa utama dan smart valve.');
      if (dto.action === 'ON' && !(await this.settings.getBool('ha.enabled'))) throw new ServiceUnavailableException('Integrasi Home Assistant sedang dimatikan.');
      const config = device.accessories || defaultAccessories();
      entity = dto.key === 'irrigationValve' ? config.irrigationValve?.entity : dto.key === 'curtain' ? config.curtain?.entity : dto.key === 'valve' ? config.valve.entity : config.plugs[dto.key === 'plug1' ? 0 : 1].entity;
      if (!entity) throw new BadRequestException('Kontrol ini belum dihubungkan.');
      const before = (await this.request('/states')).find(s => s.entity_id === entity);
      if (!before || !['on', 'off'].includes(before.state)) throw new BadRequestException('Perangkat belum tersedia. Periksa sambungannya.');
      if(automatic) {
        const latest=await this.devices.findOneByOrFail({id:device.id});
        const c=latest.irrigationAutomation;
        const expectedOn=!!c?.enabled && latest.growingMedium==='soil' && irrigationActive(c) && !latest.irrigationState?.stopPending;
        if(latest.haIrrigation || dto.key!=='plug1' || (!c?.enabled && !latest.irrigationState?.stopPending) || expectedOn!==(dto.action==='ON') ||
          latest.accessories?.plugs[0]?.entity!==entity) throw new ConflictException('Jadwal atau kontrol pompa berubah.');
      }
      await this.request(`/services/switch/turn_${dto.action === 'ON' ? 'on' : 'off'}`, { entity_id: entity });
      const result = await this.status(device);
      const state = dto.key === 'irrigationValve' ? result.irrigationValve : dto.key === 'curtain' ? result.curtain : dto.key === 'valve' ? result.valve : result.plugs[dto.key === 'plug1' ? 0 : 1];
      if (state.state !== dto.action.toLowerCase()) throw new BadGatewayException('Perintah terkirim, tetapi status belum terkonfirmasi. Perbarui status.');
      if(!automatic && dto.key==='plug1') {
        const latest=await this.devices.findOneByOrFail({id:device.id});
        if(latest.irrigationAutomation) await this.devices.update(device.id,{irrigationState:{stopPending:false,state:state.state!,
          checkedAt:new Date().toISOString(),message:'Kontrol manual digunakan. Jadwal otomatis nonaktif.'}});
      }
      logHub.push('ha','info','Perintah Perlengkapan',`${device.name} (#${device.id}): ${dto.key} ${dto.action} terkonfirmasi`,{deviceId:device.id,deviceName:device.name,entity,key:dto.key,action:dto.action,automatic,confirmed:state.state});
      if(disableFailure) throw disableFailure;
      return result;
    } catch(error) {
      logHub.push('ha','error','Perintah Perlengkapan',`${device.name} (#${device.id}): ${dto.key} ${dto.action} gagal`,{deviceId:device.id,deviceName:device.name,entity,key:dto.key,action:dto.action,automatic,reason:(error as Error).message});
      throw error;
    } finally { this.busy.delete(device.id); }
  }
}
