import { BadGatewayException, BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Device } from '../devices/device.entity';
import { AutomaticNutrientsDto } from '../devices/automatic-nutrients';
import { SettingsService } from '../settings/settings.service';
import { HA_NUTRIENT_NUMBERS, HaNutrientMap, HaNutrientNumber, HaNutrientsDto } from './ha-nutrients';

type State = { entity_id: string; state: string; attributes: { min?: number; max?: number; step?: number; unit_of_measurement?: string } };
const APP_LIMITS: Record<HaNutrientNumber, [number, number]> = {
  targetPpm: [1, 10000], ppmMin: [1, 10000], ppmMax: [1, 10000],
  targetPh: [.01, 13.99], phMin: [.01, 13.99], phMax: [.01, 13.99],
  abRunSeconds: [1, 60], settleSeconds: [1, 3600],
  phRunSeconds: [1, 60], phSettleSeconds: [1, 3600],
};

@Injectable()
export class HaNutrientsService {
  private busy = new Set<number>();
  private mappingBusy = false;
  private versions = new Map<number, number>();
  private desiredMode = new Map<string, boolean>();
  constructor(@InjectRepository(Device) private devices: Repository<Device>, private settings: SettingsService) {}

  private async request<T>(path: string, body?: object): Promise<T> {
    const base = (process.env.HA_BASE_URL || '').replace(/\/+$/, '');
    if (!base || !process.env.HA_TOKEN) throw new ServiceUnavailableException('Home Assistant belum dikonfigurasi.');
    try {
      const response = await fetch(`${base}/api${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${process.env.HA_TOKEN}`, 'Content-Type': 'application/json' },
        ...(body ? {body: JSON.stringify(body)} : {}), signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error();
      return await response.json() as T;
    } catch { throw new BadGatewayException('Home Assistant belum merespons. Periksa sambungan lalu muat ulang pengaturan.'); }
  }

  private async snapshot(map: HaNutrientMap) {
    const states = await this.request<State[]>('/states');
    const find = (id: string) => {
      const state = states.find(s => s.entity_id === id);
      if (!state || ['unknown', 'unavailable'].includes(state.state)) throw new ServiceUnavailableException(`Parameter ${id} belum tersedia di Home Assistant.`);
      return state;
    };
    const enabled = find(map.enabled).state;
    if (!['on', 'off'].includes(enabled)) throw new ServiceUnavailableException('Status otomatis Home Assistant belum terkonfirmasi.');
    const phMode = map.phEnabled ? find(map.phEnabled).state : null;
    if (phMode !== null && !['on', 'off'].includes(phMode)) throw new ServiceUnavailableException('Status otomatis pH belum terkonfirmasi.');
    const config: Record<string, number | boolean> = { enabled: enabled === 'on', ppmEnabled: true, phEnabled: phMode !== null ? phMode === 'on' : !!(map.targetPh || map.phMin) };
    const limits: Partial<Record<HaNutrientNumber, { min?: number; max?: number; step?: number; stepBase?: number }>> = {};
    for (const key of HA_NUTRIENT_NUMBERS) {
      if (!map[key]) continue;
      const state = find(map[key]!);
      const value = state.state.trim() ? Number(state.state) : NaN;
      if (!Number.isFinite(value)) throw new ServiceUnavailableException(`Nilai ${map[key]} belum valid.`);
      if (['abRunSeconds', 'settleSeconds', 'phRunSeconds', 'phSettleSeconds'].includes(key) && state.attributes.unit_of_measurement && !['s', 'sec', 'seconds', 'detik'].includes(state.attributes.unit_of_measurement)) throw new BadRequestException('Helper durasi Home Assistant harus memakai satuan detik.');
      config[key] = value;
      limits[key] = { min: Math.max(APP_LIMITS[key][0], state.attributes.min ?? APP_LIMITS[key][0]), max: Math.min(APP_LIMITS[key][1], state.attributes.max ?? APP_LIMITS[key][1]), step: state.attributes.step, stepBase: state.attributes.min ?? 0 };
    }
    return { source: 'home_assistant' as const, config, parameters: Object.keys(map), limits,
      state: { cycles: 0, message: config.enabled ? 'Otomatis dijalankan oleh Home Assistant.' : 'Otomatis Home Assistant nonaktif.' }, history: [], hst: null };
  }

  async status(device: Device) {
    if (!device.haNutrients) throw new BadRequestException('Pemetaan otomatis Home Assistant belum diatur.');
    return this.snapshot(device.haNutrients);
  }

  private async toggle(entity: string, on: boolean) {
    await this.request(`/services/input_boolean/turn_${on ? 'on' : 'off'}`, {entity_id: entity});
    const state = await this.request<State>(`/states/${encodeURIComponent(entity)}`);
    if (state.state !== (on ? 'on' : 'off')) throw new BadGatewayException('Mode otomatis Home Assistant belum terkonfirmasi. Muat ulang status.');
  }

  async mode(device: Device, channel: 'ab' | 'ph' = 'ab') {
    if (!device.haNutrients) throw new BadRequestException('Pemetaan otomatis Home Assistant belum diatur.');
    const entity = channel === 'ph' ? device.haNutrients.phEnabled : device.haNutrients.enabled;
    if (!entity) throw new BadRequestException('Saklar otomatis pH belum dipetakan.');
    const state = await this.request<State>(`/states/${encodeURIComponent(entity)}`);
    if (!['on', 'off'].includes(state.state)) throw new ServiceUnavailableException('Status otomatis Home Assistant belum tersedia.');
    return {source: 'home_assistant' as const, config: {enabled: state.state === 'on'}};
  }

  async setMode(device: Device, enabled: boolean, channel: 'ab' | 'ph' = 'ab') {
    if (!device.haNutrients) throw new BadRequestException('Pemetaan otomatis Home Assistant belum diatur.');
    const entity = channel === 'ph' ? device.haNutrients.phEnabled : device.haNutrients.enabled;
    if (!entity) throw new BadRequestException('Saklar otomatis pH belum dipetakan.');
    const modeKey = `${device.id}:${channel}`;
    const version = (this.versions.get(device.id) ?? 0) + 1;
    this.versions.set(device.id, version);
    this.desiredMode.set(modeKey, enabled);
    await this.toggle(entity, enabled);
    if (this.versions.get(device.id) !== version) {
      await this.toggle(entity, this.desiredMode.get(modeKey) ?? false);
    }
    return this.mode(device, channel);
  }

  /** Manual controls must disable the HA controller before taking over any pump. */
  async disable(device: Device) {
    if (!device.haNutrients) return;
    const results = await Promise.allSettled([
      this.setMode(device, false),
      ...(device.haNutrients.phEnabled ? [this.setMode(device, false, 'ph')] : []),
    ]);
    const failed = results.find(r => r.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }

  async requireManualPhMode(device: Device) {
    const modes = await Promise.all([this.mode(device), ...(device.haNutrients?.phEnabled ? [this.mode(device, 'ph')] : [])]);
    if (modes.some(mode => mode.config.enabled)) throw new ConflictException('Otomatis sedang berjalan. Matikan otomatis terlebih dahulu untuk kontrol manual.');
  }

  async manual<T>(device: Device, send: () => Promise<T>, cancel: () => Promise<unknown>, requireAutomaticOff = false): Promise<T> {
    if (this.mappingBusy || this.busy.has(device.id)) throw new ConflictException('Kontrol Home Assistant sedang digunakan.');
    this.busy.add(device.id);
    try {
      if (requireAutomaticOff) {
        await this.requireManualPhMode(device);
      } else await this.disable(device);
      const mode = await this.mode(device);
      const version = this.versions.get(device.id) ?? 0;
      if (mode.config.enabled) throw new ConflictException('Kontrol manual dibatalkan oleh perubahan mode terbaru.');
      const result = await send();
      if ((this.versions.get(device.id) ?? 0) !== version) {
        await cancel();
        throw new ConflictException('Kontrol manual dihentikan oleh perintah terbaru.');
      }
      return result;
    }
    finally { this.busy.delete(device.id); }
  }

  private phDevice(device: Device): Device {
    const map = device.haNutrients;
    if (!map?.phEnabled || !map.phMin || !map.phMax) throw new BadRequestException('Petakan saklar pH Otomatis, pH Minimum, dan pH Maksimum terlebih dahulu.');
    return {...device, haNutrients: {enabled: map.phEnabled, phMin: map.phMin, phMax: map.phMax,
      ...(map.phRunSeconds ? {phRunSeconds: map.phRunSeconds} : {}),
      ...(map.phSettleSeconds ? {phSettleSeconds: map.phSettleSeconds} : {})}};
  }

  async phStatus(device: Device) {
    const live = await this.status(this.phDevice(device));
    return {source: live.source, configured: true, enabled: live.config.enabled, status: 'configured',
      settings: {phMin: live.config.phMin, phMax: live.config.phMax,
        ...(live.config.phRunSeconds !== undefined ? {upSeconds: live.config.phRunSeconds, downSeconds: live.config.phRunSeconds} : {}),
        ...(live.config.phSettleSeconds !== undefined ? {settleSeconds: live.config.phSettleSeconds} : {})},
      message: live.config.enabled ? 'Otomatis pH aktif di Home Assistant.' : 'Otomatis pH nonaktif.'};
  }

  async savePh(device: Device, settings: {phMin?: number; phMax?: number; upSeconds?: number; downSeconds?: number; settleSeconds?: number; targetPh?: number}) {
    if (settings.targetPh !== undefined) throw new BadRequestException('Gunakan pH minimum dan maksimum.');
    if (settings.downSeconds !== undefined && settings.downSeconds !== settings.upSeconds) throw new BadRequestException('Durasi pH Up dan Down harus sama.');
    const dto = {phMin: settings.phMin, phMax: settings.phMax,
      phRunSeconds: settings.upSeconds, phSettleSeconds: settings.settleSeconds};
    if (Object.values(dto).every(v => v === undefined)) throw new BadRequestException('Isi parameter pH yang ingin diubah.');
    await this.save(this.phDevice(device), dto as AutomaticNutrientsDto);
    return this.phStatus(device);
  }

  async save(device: Device, dto: AutomaticNutrientsDto) {
    // Older clients can still send a mode-only body to this endpoint.
    // New clients use setMode directly without loading numeric helpers.
    if (HA_NUTRIENT_NUMBERS.every(key => dto[key] === undefined)) {
      await this.setMode(device, dto.enabled);
      return this.status(device);
    }
    if (this.mappingBusy || this.busy.has(device.id)) throw new ConflictException('Pengaturan Home Assistant sedang disimpan.');
    this.busy.add(device.id);
    const map = device.haNutrients!;
    try {
      if (!(await this.settings.getBool('ha.enabled'))) throw new ServiceUnavailableException('Integrasi Home Assistant sedang dimatikan.');
      const before = await this.snapshot(map);
      const changes: [HaNutrientNumber, number][] = [];
      for (const key of HA_NUTRIENT_NUMBERS) {
        if (!map[key] && dto[key] !== undefined) throw new BadRequestException(`Parameter ${key} belum dipetakan ke Home Assistant. Muat ulang aplikasi atau periksa pemetaan.`);
        if (!map[key]) continue;
        const value = dto[key];
        // A mode-only change preserves the current parameters in HA.
        if (value === undefined) continue;
        const limit = before.limits[key]!;
        if (!Number.isFinite(value) || (limit.min != null && value < limit.min) || (limit.max != null && value > limit.max)) throw new BadRequestException(`Nilai ${key} di luar batas Home Assistant.`);
        if (limit.step && Math.abs((value - (limit.stepBase ?? 0)) / limit.step - Math.round((value - (limit.stepBase ?? 0)) / limit.step)) > 1e-6) throw new BadRequestException(`Nilai ${key} harus mengikuti langkah ${limit.step}.`);
        if (value !== before.config[key]) changes.push([key, value]);
      }
      for (const [min, max] of [['ppmMin', 'ppmMax'], ['phMin', 'phMax']] as const) {
        if (map[min] && Number(dto[min] ?? before.config[min]) >= Number(dto[max] ?? before.config[max])) throw new BadRequestException('Batas minimum harus lebih kecil daripada maksimum.');
      }
      // Editing a numeric helper does not change the independent mode switch.
      for (const [key, value] of changes) {
        await this.request('/services/input_number/set_value', {entity_id: map[key], value});
        const state = await this.request<State>(`/states/${encodeURIComponent(map[key]!)}`);
        if (!state.state.trim() || Math.abs(Number(state.state) - value) > 1e-6 || !Number.isFinite(Number(state.state))) throw new BadGatewayException('Parameter belum terkonfirmasi. Muat ulang dan periksa nilai yang tersimpan.');
      }
      return await this.snapshot(map);
    } finally { this.busy.delete(device.id); }
  }

  async saveMapping(id: number, dto: HaNutrientsDto) {
    if (this.mappingBusy || this.busy.size) throw new ConflictException('Pemetaan Home Assistant sedang digunakan.');
    this.mappingBusy = true;
    this.busy.add(id);
    try {
      const device = await this.devices.findOneByOrFail({id});
      if (device.growingMedium === 'soil') throw new BadRequestException('Pemetaan AB mix hanya untuk greenhouse hidroponik.');
      if (device.automaticNutrients?.enabled || device.lastMix?.status === 'running' || device.lastPhDose?.status === 'running') throw new ConflictException('Matikan otomatis dan hentikan dosing sebelum mengubah pemetaan.');
      if (device.haNutrients && (await this.request<State>(`/states/${encodeURIComponent(device.haNutrients.enabled)}`)).state !== 'off') throw new ConflictException('Matikan otomatis di Home Assistant sebelum mengubah pemetaan.');
      if (device.haNutrients?.phEnabled && (await this.mode(device, 'ph')).config.enabled) throw new ConflictException('Matikan otomatis pH di Home Assistant sebelum mengubah pemetaan.');
      const entries = Object.entries(dto).filter(([key, value]) => ['enabled', 'phEnabled', ...HA_NUTRIENT_NUMBERS].includes(key) && !!value);
      const map: HaNutrientMap | null = entries.length ? Object.fromEntries(entries) as HaNutrientMap : null;
      if (map) {
        if (!map.enabled || !/^input_boolean\.[a-z0-9_]+$/.test(map.enabled) || !map.abRunSeconds || !map.settleSeconds) throw new BadRequestException('Pilih saklar otomatis, durasi dosis, dan waktu pengadukan.');
        if (map.phEnabled && (!/^input_boolean\.[a-z0-9_]+$/.test(map.phEnabled) || !map.phMin || !map.phMax || map.targetPh)) throw new BadRequestException('Otomatis pH memakai saklar sendiri serta pH minimum dan maksimum.');
        if ((map.phRunSeconds || map.phSettleSeconds) && !map.phEnabled) throw new BadRequestException('Petakan saklar otomatis pH sebelum durasi pH.');
        for (const key of HA_NUTRIENT_NUMBERS) if (map[key] && !/^input_number\.[a-z0-9_]+$/.test(map[key]!)) throw new BadRequestException('Parameter angka harus memakai input_number.');
        for (const [target, min, max, required] of [['targetPpm','ppmMin','ppmMax',true], ['targetPh','phMin','phMax',false]] as const) {
          if (!!map[min] !== !!map[max] || (map[target] && (map[min] || map[max])) || (required && !map[target] && !map[min])) throw new BadRequestException('Pilih satu target atau sepasang batas min–maks untuk TDS/pH.');
        }
        const ids = Object.values(map);
        if (new Set(ids).size !== ids.length) throw new BadRequestException('Setiap parameter harus memakai entity berbeda.');
        if ((await this.devices.find()).some(d => d.id !== id && Object.values(d.haNutrients || {}).some(entity => ids.includes(entity)))) throw new BadRequestException('Entity parameter sudah digunakan oleh greenhouse lain.');
        await this.snapshot(map);
      }
      await this.devices.update(id, {haNutrients: map});
      return this.devices.findOneByOrFail({id});
    } finally { this.busy.delete(id); this.mappingBusy = false; }
  }
}
