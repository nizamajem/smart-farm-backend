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
};

@Injectable()
export class HaNutrientsService {
  private busy = new Set<number>();
  private mappingBusy = false;
  private versions = new Map<number, number>();
  private stopping = new Map<number, Promise<void>>();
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
    const config: Record<string, number | boolean> = { enabled: enabled === 'on', ppmEnabled: true, phEnabled: !!(map.targetPh || map.phMin) };
    const limits: Partial<Record<HaNutrientNumber, { min?: number; max?: number; step?: number; stepBase?: number }>> = {};
    for (const key of HA_NUTRIENT_NUMBERS) {
      if (!map[key]) continue;
      const state = find(map[key]!);
      const value = state.state.trim() ? Number(state.state) : NaN;
      if (!Number.isFinite(value)) throw new ServiceUnavailableException(`Nilai ${map[key]} belum valid.`);
      if (['abRunSeconds', 'settleSeconds'].includes(key) && state.attributes.unit_of_measurement && !['s', 'sec', 'seconds', 'detik'].includes(state.attributes.unit_of_measurement)) throw new BadRequestException('Helper durasi Home Assistant harus memakai satuan detik.');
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

  /** Manual controls must disable the HA controller before taking over any pump. */
  async disable(device: Device) {
    if (!device.haNutrients) return;
    this.versions.set(device.id, (this.versions.get(device.id) ?? 0) + 1);
    const pending = this.stopping.get(device.id);
    if (pending) return pending;
    const stop = this.toggle(device.haNutrients.enabled, false);
    this.stopping.set(device.id, stop);
    try { await stop; } finally { this.stopping.delete(device.id); }
  }

  async manual<T>(device: Device, send: () => Promise<T>, cancel: () => Promise<unknown>): Promise<T> {
    if (this.mappingBusy || this.busy.has(device.id) || this.stopping.has(device.id)) throw new ConflictException('Kontrol Home Assistant sedang digunakan.');
    this.busy.add(device.id);
    const version = this.versions.get(device.id) ?? 0;
    try {
      await this.toggle(device.haNutrients!.enabled, false);
      if ((this.versions.get(device.id) ?? 0) !== version) throw new ConflictException('Kontrol manual dibatalkan oleh perintah Hentikan.');
      const result = await send();
      if ((this.versions.get(device.id) ?? 0) !== version) {
        await cancel();
        throw new ConflictException('Kontrol manual dihentikan oleh perintah terbaru.');
      }
      return result;
    }
    finally { this.busy.delete(device.id); }
  }

  async save(device: Device, dto: AutomaticNutrientsDto) {
    // OFF must not depend on numeric helpers, integration enablement, or a save lock.
    // It also invalidates an in-flight ON via disable's version counter.
    if (dto.enabled === false && HA_NUTRIENT_NUMBERS.every(key => dto[key] === undefined)) {
      await this.disable(device);
      return this.status(device);
    }
    if (this.mappingBusy || this.busy.has(device.id) || this.stopping.has(device.id)) throw new ConflictException('Pengaturan Home Assistant sedang disimpan.');
    this.busy.add(device.id);
    const version = this.versions.get(device.id) ?? 0;
    let mutationStarted = false;
    const map = device.haNutrients!;
    try {
      if (!(await this.settings.getBool('ha.enabled'))) throw new ServiceUnavailableException('Integrasi Home Assistant sedang dimatikan.');
      const before = await this.snapshot(map);
      if (dto.enabled && !before.config.enabled) {
        const states = await this.request<State[]>('/states');
        if (Object.values(device.haRelays || {}).some(id => states.find(s => s.entity_id === id)?.state !== 'off')) throw new ConflictException('Hentikan pompa manual sebelum mengaktifkan otomatis Home Assistant.');
      }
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
      // Stop first; a partial write must never resume automatic dosing.
      if (changes.length || !dto.enabled) {
        mutationStarted = true;
        await this.toggle(map.enabled, false);
      }
      for (const [key, value] of changes) {
        await this.request('/services/input_number/set_value', {entity_id: map[key], value});
        const state = await this.request<State>(`/states/${encodeURIComponent(map[key]!)}`);
        if (!state.state.trim() || Math.abs(Number(state.state) - value) > 1e-6 || !Number.isFinite(Number(state.state))) throw new BadGatewayException('Parameter belum terkonfirmasi. Otomatis tetap nonaktif; muat ulang dan periksa nilai yang tersimpan.');
      }
      if ((this.versions.get(device.id) ?? 0) !== version) throw new ConflictException('Penyimpanan dibatalkan oleh perintah Hentikan. Muat ulang parameter.');
      if (dto.enabled && (changes.length || !before.config.enabled)) {
        mutationStarted = true;
        await this.toggle(map.enabled, true);
        if ((this.versions.get(device.id) ?? 0) !== version) {
          await this.toggle(map.enabled, false);
          throw new ConflictException('Otomatis dihentikan oleh perintah terbaru.');
        }
      }
      return await this.snapshot(map);
    } catch (error) {
      if (mutationStarted) {
        try { await this.toggle(map.enabled, false); }
        catch { throw new BadGatewayException('Penyimpanan gagal dan mode OFF belum terkonfirmasi. Periksa Home Assistant serta pompa, lalu muat ulang status.'); }
      }
      throw error;
    } finally { this.busy.delete(device.id); }
  }

  async saveMapping(id: number, dto: HaNutrientsDto) {
    if (this.mappingBusy || this.busy.size || this.stopping.size) throw new ConflictException('Pemetaan Home Assistant sedang digunakan.');
    this.mappingBusy = true;
    this.busy.add(id);
    try {
      const device = await this.devices.findOneByOrFail({id});
      if (device.growingMedium === 'soil') throw new BadRequestException('Pemetaan AB mix hanya untuk greenhouse hidroponik.');
      if (device.automaticNutrients?.enabled || device.lastMix?.status === 'running' || device.lastPhDose?.status === 'running') throw new ConflictException('Matikan otomatis dan hentikan dosing sebelum mengubah pemetaan.');
      if (device.haNutrients && (await this.request<State>(`/states/${encodeURIComponent(device.haNutrients.enabled)}`)).state !== 'off') throw new ConflictException('Matikan otomatis di Home Assistant sebelum mengubah pemetaan.');
      const entries = Object.entries(dto).filter(([key, value]) => ['enabled', ...HA_NUTRIENT_NUMBERS].includes(key) && !!value);
      const map: HaNutrientMap | null = entries.length ? Object.fromEntries(entries) as HaNutrientMap : null;
      if (map) {
        if (!map.enabled || !/^input_boolean\.[a-z0-9_]+$/.test(map.enabled) || !map.abRunSeconds || !map.settleSeconds) throw new BadRequestException('Pilih saklar otomatis, durasi dosis, dan waktu pengadukan.');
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
