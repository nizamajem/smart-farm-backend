import { mcbMetric } from './mcb-metrics';
import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Device, HaRelayMap, RELAY_KEYS } from '../devices/device.entity';
import { RelayCommand } from '../devices/relay-command.entity';
import { MAX_ON_MS } from '../devices/dto';
import { logHub } from '../logs/log-hub';
import { SettingsService } from '../settings/settings.service';
import type { HaState } from './home-assistant.service';
import { HaNutrientsService } from './ha-nutrients.service';

const NAMES = ['Larutan A', 'Larutan B', 'pH Up', 'pH Down'];
const validEntity = (id: string) => /^(switch|light)\.[a-z0-9_]+$/.test(id);
export const MAX_MIX_ON_MS = 60_000;
export const MAX_PH_ON_MS = 3_600_000;
/** Batas tunggu konfirmasi state relay dari HA (di bawah timeout 10 dtk aplikasi). */
const HA_CONFIRM_MS = 4_000;
const HA_CONFIRM_POLL_MS = 400;

/** Direct HA commands have their own route; they never enter the MQTT/HTTP queue. */
@Injectable()
export class HaRelayService implements OnModuleDestroy {
  private readonly active = new Map<string, { cancel: () => void; finished: Promise<void> }>();
  private saving = false;
  private stopping = false;
  private readonly mcbBusy = new Set<number>();
  private readonly manualBusy = new Set<number>();
  private readonly mixes = new Map<number, { token: symbol; cancelled: boolean; kind: 'mix' | 'ph'; released: Promise<void>; release: () => void }>();
  private readonly manualVersion = new Map<number,number>();
  private readonly manualPending = new Map<number,Set<Promise<void>>>();

  reserveMix(id: number, kind: 'mix' | 'ph' = 'mix') {
    if (this.saving || this.stopping || this.mixes.has(id) || this.manualBusy.has(id)) throw new ConflictException('Kontrol panel sedang digunakan');
    const token = Symbol('mix');
    let release!: () => void;
    const released = new Promise<void>(resolve=>{release=resolve;});
    this.mixes.set(id, { token, cancelled: false, kind, released, release });
    return token;
  }
  mixCancelled(id: number, token: symbol) { return this.mixes.get(id)?.token !== token || !!this.mixes.get(id)?.cancelled; }
  releaseMix(id: number, token: symbol) { const mix=this.mixes.get(id);if(mix?.token===token){this.mixes.delete(id);mix.release();} }
  async cancelMix(device: Device, kind?: 'mix' | 'ph') {
    const mix = this.mixes.get(device.id);
    if (mix) mix.cancelled = true;
    for (const id of Object.values(device.haRelays || {})) this.active.get(id)?.cancel();
    const keys = (kind ?? mix?.kind) === 'ph' ? ['relay3', 'relay4'] as const : ['relay1', 'relay2'] as const;
    await Promise.all(keys.map(key => device.haRelays?.[key]).filter((id): id is string => !!id).map(id => this.turnOff(id)));
  }

  constructor(
    @InjectRepository(Device) private readonly devices: Repository<Device>,
    private readonly settings: SettingsService,
    private readonly haNutrients?: HaNutrientsService,
  ) {}

  private async request<T>(path: string, data?: object): Promise<T> {
    const base = (process.env.HA_BASE_URL || '').replace(/\/+$/, '');
    if (!base || !process.env.HA_TOKEN) throw new ServiceUnavailableException('Home Assistant belum dikonfigurasi');
    try {
      const response = await fetch(`${base}/api${path}`, {
        method: data ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${process.env.HA_TOKEN}`, 'Content-Type': 'application/json' },
        ...(data ? { body: JSON.stringify(data) } : {}),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json() as T;
    } catch (e) {
      logHub.push('ha', 'error', 'Relay', `${data ? 'POST' : 'GET'} ${path}: ${(e as Error).message}`);
      throw new BadGatewayException(`Home Assistant gagal merespons: ${(e as Error).message}`);
    }
  }

  async choices() {
    const states = await this.request<HaState[]>('/states');
    return states.filter((s) => validEntity(s.entity_id)).map((s) => ({
      entity_id: s.entity_id, state: s.state, attributes: { friendly_name: s.attributes?.friendly_name }, last_updated: s.last_updated,
    }));
  }

  async saveMapping(deviceId: number, map: HaRelayMap) {
    if (this.mixes.has(deviceId)) throw new ConflictException('Hentikan campuran sebelum mengubah relay');
    if (this.saving || this.manualBusy.size) throw new ConflictException('Kontrol relay sedang digunakan, coba lagi');
    this.saving = true;
    try {
      const device = await this.devices.findOneBy({ id: deviceId });
      if (!device) throw new NotFoundException('Perangkat tidak ditemukan');
      const cleaned: HaRelayMap = {};
      for (const key of RELAY_KEYS) {
        const id = map[key]?.trim();
        if (!id) continue;
        if (!validEntity(id)) throw new BadRequestException('Pilih entity switch atau light untuk relay');
        cleaned[key] = id;
      }
      const ids = Object.values(cleaned);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Satu entity hanya boleh dipakai oleh satu kanal');
      const previous = Object.values(device.haRelays || {});
      if ([...previous, ...ids].some((id) => this.active.has(id))) throw new ConflictException('Tunggu uji relay selesai sebelum mengubah pemetaan');
      if (previous.length) {
        const states = await this.choices();
        if (states.some(state => previous.includes(state.entity_id) && state.state === 'on')) throw new ConflictException('Matikan relay sebelum mengubah pemetaan');
      }
      if (ids.length) {
        const states = await this.choices();
        if (ids.some((id) => !states.some((s) => s.entity_id === id))) throw new BadRequestException('Entity relay tidak ditemukan di Home Assistant. Muat ulang daftar entity.');
        const other = await this.devices.find();
        if (other.some(d => [...(d.accessories?.plugs || []), d.accessories?.valve, d.accessories?.curtain,d.accessories?.irrigationValve].some(p => p?.entity && ids.includes(p.entity)))) throw new BadRequestException('Entity sudah digunakan oleh perlengkapan panel');
        if (other.some((d) => (d.haMcbEntity && ids.includes(d.haMcbEntity)) || (d.id !== deviceId && Object.values(d.haRelays || {}).some((id) => ids.includes(id))))) {
          throw new BadRequestException('Entity relay sudah dipakai panel lain');
        }
      }
      await this.devices.update(deviceId, {
        haRelays: ids.length ? cleaned : null,
        ...(ids.length ? { relayLabels: [...NAMES] } : {}),
      });
      return this.devices.findOneByOrFail({ id: deviceId });
    } finally { this.saving = false; }
  }

  async status(device: Device) {
    const ids = Object.values(device.haRelays || {});
    const states = ids.length ? await this.choices() : [];
    return RELAY_KEYS.map((key, index) => {
      const entityId = device.haRelays?.[key] || null;
      const state = states.find((s) => s.entity_id === entityId);
      return {
        relay: index + 1, entityId,
        state: state?.state === 'on' || state?.state === 'off' ? state.state : entityId ? 'unavailable' : 'unmapped',
        friendlyName: state?.attributes.friendly_name || entityId,
        updatedAt: state?.last_updated || null,
      };
    });
  }

  async saveMcbMapping(deviceId: number, entityId: string) {
    if (this.saving || this.mcbBusy.has(deviceId)) throw new ConflictException('Tunggu perintah selesai');
    this.saving = true;
    try {
      const device = await this.devices.findOneBy({ id: deviceId });
      if (!device) throw new NotFoundException('Perangkat tidak ditemukan');
      if (entityId) {
        if (!/^switch\.[a-z0-9_]+$/.test(entityId)) throw new BadRequestException('Pilih entity switch untuk Smart MCB');
        const choices = await this.choices();
        if (!choices.some(s => s.entity_id === entityId)) throw new BadRequestException('Entity MCB tidak ditemukan di Home Assistant');
        const all = await this.devices.find();
        if (all.some(d => [...(d.accessories?.plugs || []), d.accessories?.valve, d.accessories?.curtain,d.accessories?.irrigationValve].some(p => p?.entity === entityId))) throw new BadRequestException('Entity sudah digunakan oleh perlengkapan panel');
        if (all.some(d => Object.values(d.haRelays || {}).includes(entityId) || (d.id !== deviceId && d.haMcbEntity === entityId))) {
          throw new BadRequestException('Entity sudah digunakan oleh relay atau MCB panel lain');
        }
      }
      await this.devices.update(deviceId, { haMcbEntity: entityId || null,
        ...(device.blowerAutomation?.enabled && device.haMcbEntity !== entityId ? {
          blowerAutomation: {...device.blowerAutomation, enabled:false},
          blowerAutomationState: {message:'Pemetaan Smart MCB berubah. Periksa blower lalu aktifkan otomatis kembali.'},
        } : {}),
      });
      return this.devices.findOneByOrFail({ id: deviceId });
    } finally { this.saving = false; }
  }

  async mcbStatus(device: Device) {
    const entityId = device.haMcbEntity;
    const states = entityId || Object.values(device.haMcbSensors || {}).some(Boolean) ? await this.request<HaState[]>('/states') : [];
    const state = states.find(s => s.entity_id === entityId);
    const metric = (id: string | undefined, kind: 'power' | 'energy' | 'voltage' | 'current') => mcbMetric(states.find(s => s.entity_id === id), kind);
    return {
      entityId,
      state: state?.state === 'on' || state?.state === 'off' ? state.state : entityId ? 'unavailable' : 'unmapped',
      friendlyName: state?.attributes.friendly_name || entityId,
      updatedAt: state?.last_updated || null,
      power: metric(device.haMcbSensors?.power, 'power'),
      energy: metric(device.haMcbSensors?.energy, 'energy'),
      voltage: metric(device.haMcbSensors?.voltage, 'voltage'),
      current: metric(device.haMcbSensors?.current, 'current'),
      system: {
        power: metric(device.haMcbSensors?.systemPower, 'power'),
        energy: metric(device.haMcbSensors?.systemEnergy, 'energy'),
      },
    };
  }

  async saveMcbSensors(id: number, sensors: { power: string; energy: string; voltage?: string; current?: string; systemPower?: string; systemEnergy?: string }) {
    const device = await this.devices.findOneByOrFail({id});
    // Older clients omit system mappings. Validate the merged result as well.
    sensors = { ...device.haMcbSensors, ...Object.fromEntries(Object.entries(sensors).filter(([, value]) => value !== undefined)) } as typeof sensors;
    const states = Object.values(sensors).some(Boolean) ? await this.request<HaState[]>('/states') : [];
    for (const key of ['power', 'energy', 'voltage', 'current', 'systemPower', 'systemEnergy'] as const) {
      if (!sensors[key]) continue;
      const state = states.find(s => s.entity_id === sensors[key]);
      const kind = key === 'systemPower' ? 'power' : key === 'systemEnergy' ? 'energy' : key;
      const units = {power:['W','kW'],energy:['Wh','kWh'],voltage:['V','mV','kV'],current:['A','mA']}[kind];
      if (!state || !units.includes(state.attributes.unit_of_measurement || '')) throw new BadRequestException(`Pilih sensor ${{power:'daya W/kW',energy:'energi Wh/kWh',voltage:'tegangan V',current:'arus A'}[kind]} yang sesuai`);
    }
    if (new Set(Object.values(sensors).filter(Boolean)).size !== Object.values(sensors).filter(Boolean).length) throw new BadRequestException('Pilih sensor listrik yang berbeda untuk tiap parameter');
    const selected = Object.values(sensors).filter(Boolean);
    if ((await this.devices.find()).some(d => d.id !== id && Object.values(d.haMcbSensors || {}).some(entity => selected.includes(entity)))) throw new BadRequestException('Sensor listrik sudah dipakai panel lain');
    await this.devices.update(id, { haMcbSensors: { ...(await this.devices.findOneByOrFail({id})).haMcbSensors, ...Object.fromEntries(Object.entries(sensors).map(([key,value]) => [key,value || undefined])) } });
    return this.devices.findOneByOrFail({ id });
  }

  async executeMcb(deviceId: number, action: 'ON' | 'OFF', automatic = false) {
    if (this.saving || this.stopping || this.mcbBusy.has(deviceId)) throw new ConflictException('MCB sedang menerima perintah');
    this.mcbBusy.add(deviceId);
    let entity: string | null | undefined;
    try {
      const device = await this.devices.findOneBy({ id: deviceId });
      entity = device?.haMcbEntity;
      if (!device?.haMcbEntity) throw new BadRequestException('Smart MCB belum dipetakan');
      if (automatic && !device.blowerAutomation?.enabled) throw new ConflictException('Mode otomatis blower sudah dinonaktifkan.');
      if (!automatic && device.blowerAutomation?.enabled) await this.devices.update(deviceId, {
        blowerAutomation:{...device.blowerAutomation,enabled:false},
        blowerAutomationState:{message:'Mode manual dipilih melalui kontrol ON/OFF blower.'},
      });
      if (action === 'ON' && !(await this.settings.getBool('ha.enabled'))) throw new ServiceUnavailableException('Integrasi Home Assistant sedang dimatikan');
      await this.set(device.haMcbEntity, action === 'ON');
      const result = await this.mcbStatus(device);
      if (result.state !== action.toLowerCase()) throw new BadGatewayException('Status ON/OFF blower belum terkonfirmasi. Perbarui status.');
      logHub.push('ha','info','Perintah Blower',`${device.name} (#${deviceId}): ${action} terkonfirmasi`,{deviceId,deviceName:device.name,entity,action,automatic,confirmed:result.state});
      return result;
    } catch(error) {
      logHub.push('ha','error','Perintah Blower',`Panel #${deviceId}: ${action} gagal`,{deviceId,entity,action,automatic,reason:(error as Error).message});
      throw error;
    } finally { this.mcbBusy.delete(deviceId); }
  }

  /** Persistent manual switches are separate from calibrated timed dosing. */
  async manualSwitch(deviceId: number, relay: number, action: 'ON' | 'OFF') {
    if (![1, 2, 3, 4].includes(relay) || !['ON', 'OFF'].includes(action)) throw new BadRequestException('Relay atau aksi tidak valid');
    const device = await this.devices.findOneByOrFail({id: deviceId});
    if (device.haNutrients) {
      if (!this.haNutrients) throw new ServiceUnavailableException('Kontrol Home Assistant belum tersedia.');
      if (action === 'ON') return this.haNutrients.manual(device, () => this.manualSwitchLocal(deviceId, relay, action), () => this.manualSwitchLocal(deviceId, relay, 'OFF'), relay >= 3);
      if (relay >= 3) {
        await this.haNutrients.requireManualPhMode(device);
        return this.manualSwitchLocal(deviceId, relay, action);
      }
      let failure: unknown;
      try { await this.haNutrients.disable(device); } catch (e) { failure = e; }
      const result = await this.manualSwitchLocal(deviceId, relay, action);
      if (failure) throw failure;
      return result;
    }
    return this.manualSwitchLocal(deviceId, relay, action);
  }

  private async manualSwitchLocal(deviceId: number, relay: number, action: 'ON' | 'OFF') {
    if (![1, 2, 3, 4].includes(relay) || !['ON', 'OFF'].includes(action)) throw new BadRequestException('Relay atau aksi tidak valid');
    if (action==='ON' && (this.manualBusy.has(deviceId) || this.saving || this.stopping)) throw new ConflictException('Kontrol panel sedang digunakan');
    const version=(this.manualVersion.get(deviceId)||0)+1;
    this.manualVersion.set(deviceId,version);
    const pending=this.manualPending.get(deviceId)||new Set<Promise<void>>();
    const previous=[...pending];
    let finish!:()=>void;
    const finished=new Promise<void>(resolve=>{finish=resolve;});
    pending.add(finished);this.manualPending.set(deviceId,pending);
    this.manualBusy.add(deviceId);
    try {
      const device = await this.devices.findOneByOrFail({ id: deviceId });
      if (device.growingMedium === 'soil' && action === 'ON') throw new BadRequestException('Media tanah tidak menggunakan pompa nutrisi atau pH.');
      if (relay >= 3 && !device.haNutrients && device.automaticNutrients?.enabled) throw new ConflictException('Otomatis sedang berjalan. Matikan otomatis terlebih dahulu untuk kontrol manual.');
      if(device.automaticNutrients?.enabled) await this.devices.update(deviceId,{automaticNutrients:{...device.automaticNutrients,enabled:false},automaticState:{...device.automaticState,cycles:device.automaticState?.cycles||0,message:'Kontrol manual digunakan. Otomatis dinonaktifkan.'}});
      // Cancel automatic/timed jobs and await their final OFF before handing over.
      const job=this.mixes.get(deviceId);
      const active=Object.values(device.haRelays||{}).map(id=>this.active.get(id)).filter((v):v is NonNullable<typeof v>=>!!v);
      const channels = relay <= 2 ? [1, 2] : [relay];
      const entities = channels.map(channel => device.haRelays?.[RELAY_KEYS[channel - 1]]);
      if(action==='OFF') {
        if(job)job.cancelled=true;
        active.forEach(v=>v.cancel());
        // Send OFF immediately, then repeat after older requests have settled.
        await Promise.allSettled(entities.filter((id):id is string=>!!id&&validEntity(id)).map(id=>this.turnOff(id)));
      }
      if(job || active.length) {
        const stopped=await Promise.allSettled([this.cancelMix(device,'mix'),this.cancelMix(device,'ph')]);
        await Promise.allSettled(active.map(v=>v.finished));
        if(job)await job.released;
        const failed=stopped.find((r):r is PromiseRejectedResult=>r.status==='rejected');
        if(failed && action==='ON')throw failed.reason;
      }
      if(action==='OFF')await Promise.allSettled(previous);
      if (action === 'ON') {
        if (entities.some(entity => !entity || !validEntity(entity))) throw new BadRequestException('Relay belum terhubung ke Home Assistant');
        if (!(await this.settings.getBool('ha.enabled'))) throw new ServiceUnavailableException('Integrasi Home Assistant sedang dimatikan');
        if(this.manualVersion.get(deviceId)!==version)throw new ConflictException('Perintah dibatalkan oleh kontrol manual terbaru.');
        // Hand over directly without running opposed pH pumps or an old A/B group.
        const others=RELAY_KEYS.filter((_,i)=>!channels.includes(i+1)).map(key=>device.haRelays?.[key]).filter((id):id is string=>!!id);
        await Promise.all(others.map(id=>this.turnOff(id)));
        if(others.length) {
          const snapshot=await this.waitForStates(device,others,'off');
          if(others.some(id=>snapshot.find(s=>s.entityId===id)?.state!=='off'))throw new ConflictException('Pompa sebelumnya belum terkonfirmasi mati.');
        }
        if(this.manualVersion.get(deviceId)!==version)throw new ConflictException('Perintah dibatalkan oleh kontrol manual terbaru.');
        const results = await Promise.allSettled(entities.map(entity => this.set(entity!, true)));
        const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failed || this.manualVersion.get(deviceId)!==version) {
          await Promise.allSettled(entities.filter((entity): entity is string => !!entity).map(entity => this.turnOff(entity)));
          if(failed)throw failed.reason;
          throw new ConflictException('Perintah dibatalkan oleh kontrol manual terbaru.');
        }
        // HA melaporkan state relay fisik dengan jeda: tunggu konfirmasi, jangan baca sekali saja.
        const states = await this.waitForStates(device, entities as string[], 'on');
        if (channels.some(channel => states.find(state => state.relay === channel)?.state !== 'on')) {
          await Promise.allSettled(entities.filter((entity): entity is string => !!entity).map(entity => this.turnOff(entity)));
          throw new ConflictException(channels.length===2?'Kedua relay belum terkonfirmasi menyala; A/B dihentikan':'Pompa pH belum terkonfirmasi menyala.');
        }
        return states;
      } else {
        // Stop both available channels even if one mapping is missing.
        const mapped = entities.filter((entity): entity is string => !!entity && validEntity(entity));
        if (!mapped.length) throw new BadRequestException('Relay belum terhubung ke Home Assistant');
        const results = await Promise.allSettled(mapped.map(entity => this.execute({ deviceId, relay, action: 'OFF' } as RelayCommand, entity)));
        const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (failed) throw failed.reason;
      }
      const result=await this.waitForStates(device,entities.filter((id):id is string=>!!id&&validEntity(id)),'off');
      if(channels.some(channel=>result.find(s=>s.relay===channel)?.entityId && result.find(s=>s.relay===channel)?.state!=='off'))throw new ConflictException('Pompa belum terkonfirmasi mati.');
      return result;
    } finally {
      pending.delete(finished);finish();
      if(!pending.size){this.manualPending.delete(deviceId);this.manualBusy.delete(deviceId);}
    }
  }

  /**
   * Relay fisik (mis. Tuya/Zigbee) butuh waktu sebelum HA melaporkan state baru.
   * Baca ulang status sampai semua entity sesuai, atau batas waktu habis;
   * hasil terakhir tetap dikembalikan agar pemanggil yang memutuskan gagal.
   */
  private async waitForStates(device: Device, entityIds: string[], want: 'on' | 'off', timeoutMs = HA_CONFIRM_MS) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const snapshot = await this.status(device);
      if (entityIds.every(id => snapshot.find(s => s.entityId === id)?.state === want)) return snapshot;
      if (Date.now() >= deadline) {
        logHub.push('ha', 'warn', 'Relay', `${entityIds.join(', ')} belum ${want.toUpperCase()} setelah ${timeoutMs} ms`);
        return snapshot;
      }
      await new Promise(resolve => setTimeout(resolve, HA_CONFIRM_POLL_MS));
    }
  }

  private async set(entityId: string, on: boolean) {
    const domain = entityId.split('.')[0];
    await this.request(`/services/${domain}/${on ? 'turn_on' : 'turn_off'}`, { entity_id: entityId });
    logHub.push('ha', 'info', 'Relay', `${entityId}: ${on ? 'ON' : 'OFF'} dikirim ke Home Assistant`);
  }

  private async turnOff(entityId: string) {
    let failure: unknown;
    for (let i = 0; i < 3; i++) {
      try { await this.set(entityId, false); return; }
      catch (e) { failure = e; }
    }
    throw failure;
  }

  async execute(command: RelayCommand, entityId: string, mixToken?: symbol) {
    if (!validEntity(entityId)) throw new BadRequestException('Entity relay tidak valid');
    if (command.action === 'OFF') {
      const mix = this.mixes.get(command.deviceId);
      if (mix && !mixToken) mix.cancelled = true;
      this.active.get(entityId)?.cancel();
      await this.turnOff(entityId);
      return;
    }
    const mix = this.mixes.get(command.deviceId);
    if (mix && (mix.token !== mixToken || mix.cancelled)) throw new ConflictException('Campuran sedang berjalan atau dihentikan');
    if (mixToken && !mix) throw new ConflictException('Sesi campuran berakhir');
    if (this.stopping || this.saving) throw new ConflictException('Relay belum siap menerima uji');
    if (this.manualBusy.has(command.deviceId)) throw new ConflictException('Kontrol manual sedang mengambil alih panel.');
    if (!(await this.settings.getBool('ha.enabled'))) throw new ServiceUnavailableException('Integrasi Home Assistant sedang dimatikan');
    if (this.active.has(entityId)) throw new ConflictException('Relay ini sedang diuji. Tunggu selesai atau kirim Matikan.');
    // Only A/B belonging to the same reserved mix may overlap. pH stays exclusive.
    const device = await this.devices.findOneBy({ id: command.deviceId });
    if (!device || device.haRelays?.[RELAY_KEYS[command.relay - 1]] !== entityId) throw new ConflictException('Pemetaan berubah. Muat ulang panel.');
    if (device.haNutrients) throw new ConflictException('Greenhouse ini memakai Home Assistant. Gunakan kontrol manual pompa atau pengaturan otomatis.');
    if (device.growingMedium === 'soil') throw new BadRequestException('Media tanah tidak menggunakan pompa nutrisi atau pH.');
    const parallelAB = !!mixToken && mix?.token === mixToken && mix.kind === 'mix' && [1, 2].includes(command.relay);
    const otherBusy = () => Object.entries(device.haRelays || {}).some(([key, id]) => this.active.has(id) && !(parallelAB && ['relay1', 'relay2'].includes(key)));
    if (this.stopping || this.saving || otherBusy()) throw new ConflictException('Kanal dosing sedang digunakan');
    if (mixToken && this.mixCancelled(command.deviceId, mixToken)) throw new ConflictException('Campuran sudah dihentikan');
    if (this.active.has(entityId)) throw new ConflictException('Relay ini sedang digunakan');
    let cancel!: () => void;
    let finish!: () => void;
    let wasCancelled = false;
    let attemptedOn = false;
    let timer: NodeJS.Timeout | undefined;
    const cancelled = new Promise<void>((resolve) => { cancel = () => { wasCancelled = true; resolve(); }; });
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    this.active.set(entityId, { cancel, finished });
    try {
      const state = await this.request<HaState>(`/states/${encodeURIComponent(entityId)}`);
      if (wasCancelled) return;
      if (state.state !== 'off') throw new ConflictException('Relay harus berstatus Mati sebelum uji. Periksa status atau kirim Matikan terlebih dahulu.');
      const current = await this.devices.findOneBy({ id: command.deviceId });
      if (current?.haRelays?.[RELAY_KEYS[command.relay - 1]] !== entityId) throw new ConflictException('Pemetaan berubah. Muat ulang panel.');
      if (wasCancelled || (mixToken && this.mixCancelled(command.deviceId, mixToken))) return;
      attemptedOn = true;
      await this.set(entityId, true);
      const remaining = Math.min(command.durationMs, mixToken ? (mix?.kind === 'ph' ? MAX_PH_ON_MS : MAX_MIX_ON_MS) : MAX_ON_MS);
      await Promise.race([cancelled, new Promise<void>((resolve) => { timer = setTimeout(resolve, remaining); })]);
    } finally {
      clearTimeout(timer);
      try { if (attemptedOn) await this.turnOff(entityId); }
      finally { this.active.delete(entityId); finish(); }
    }
  }

  async onModuleDestroy() {
    this.stopping = true;
    const pending = [...this.active.values()];
    pending.forEach((p) => p.cancel());
    await Promise.allSettled(pending.map((p) => p.finished));
  }
}
