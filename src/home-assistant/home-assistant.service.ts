import { mcbMetric } from './mcb-metrics';
import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Device, HA_METRICS, HA_MAPPING_KEYS, HaEntityMap } from '../devices/device.entity';
import { SensorReading } from '../devices/sensor-reading.entity';
import { logHub, LogLevel } from '../logs/log-hub';
import { SettingsService } from '../settings/settings.service';

const halog = (level: LogLevel, message: string, data?: unknown) => logHub.push('ha', level, 'HomeAssistant', message, data);

export interface HaState {
  entity_id: string;
  state: string;
  attributes: {
    friendly_name?: string;
    unit_of_measurement?: string;
    device_class?: string;
    [key: string]: unknown;
  };
  last_changed: string;
  last_updated: string;
  /** HA ≥ 2024.3: diperbarui walau nilainya sama */
  last_reported?: string;
}

export interface HaReading {
  entity_id: string;
  friendly_name: string;
  value: number | null;
  unit: string;
  device_class: string | null;
  last_updated: string;
}

const toNumber = (state?: string) => {
  if (state == null || state === 'unavailable' || state === 'unknown') return null;
  const n = parseFloat(state);
  return Number.isFinite(n) ? n : null;
};

const toReading = (s: HaState): HaReading => ({
  entity_id: s.entity_id,
  friendly_name: s.attributes?.friendly_name || s.entity_id,
  value: toNumber(s.state),
  unit: s.attributes?.unit_of_measurement || '',
  device_class: s.attributes?.device_class || null,
  last_updated: s.last_updated,
});

/**
 * Integrasi Home Assistant lewat REST API (long-lived access token).
 * Entity HA dipetakan ke metrik perangkat (Device.haEntities) dan disalin berkala ke sensor_readings.
 */
@Injectable()
export class HomeAssistantService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('HomeAssistant');
  private timer?: NodeJS.Timeout;
  private syncing = false;
  private mappingQueue: Promise<unknown> = Promise.resolve();
  /** Statistik untuk halaman Integrasi */
  lastSyncAt: Date | null = null;
  lastSyncResult: { devices: number; inserted: number; skipped: { deviceId: number; reason: string }[] } | null = null;
  lastSyncError: string | null = null;
  readonly intervalSec = (() => {
    const configured = Number(process.env.HA_SYNC_INTERVAL_SEC ?? 30);
    return Number.isFinite(configured) && configured > 0 ? Math.min(configured, 60) : 0;
  })();

  private mappedIds(d: Device): string[] {
    return [...new Set([
      ...Object.values(d.haEntities || {}), ...Object.values(d.haRelays || {}), d.haMcbEntity,
      ...Object.values(d.haMcbSensors || {}), ...(d.accessories?.plugs || []).map(p=>p.entity),
      d.accessories?.valve?.entity, d.accessories?.curtain?.entity,d.accessories?.irrigationValve?.entity,
      d.accessories?.level?.status, d.accessories?.level?.depth,
      ...(d.accessories?.soils || []).flatMap(s=>[s.moisture,s.temperature]),
      ...(d.accessories?.tanks || []).map(t=>t.entity),
    ].filter((id):id is string=>!!id))];
  }

  constructor(
    @InjectRepository(Device) private readonly devices: Repository<Device>,
    @InjectRepository(SensorReading) private readonly readings: Repository<SensorReading>,
    private readonly settings: SettingsService,
  ) {}

  private get baseUrl() {
    return (process.env.HA_BASE_URL ?? '').replace(/\/+$/, '');
  }

  get configured() {
    return !!this.baseUrl && !!process.env.HA_TOKEN;
  }

  onModuleInit() {
    const seconds = this.intervalSec;
    if (!this.configured || !(seconds > 0)) return;
    // Timer selalu jalan bila HA dikonfigurasi; saklar "ha.enabled" (halaman Integrasi) menentukan sync dilakukan atau tidak
    const run = async () => {
      try {
        if (await this.settings.getBool('ha.enabled')) await this.sync();
      } catch (e) {this.log.warn(`Sync dilewati: ${(e as Error).message}`);}
    };
    this.timer = setInterval(() => {void run();}, seconds * 1000);
    void run();
    this.log.log(`Sync tiap ${seconds} detik dari ${this.baseUrl}`);
  }

  isEnabled() {
    return this.settings.getBool('ha.enabled');
  }

  setEnabled(enabled: boolean) {
    return this.settings.setBool('ha.enabled', enabled);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  // ---------- baca dari Home Assistant ----------

  async health() {
    if (!this.configured) {
      return { status: 'not_configured', message: 'HA_BASE_URL / HA_TOKEN belum diisi' };
    }
    try {
      const res = await this.request<{ message?: string }>('/');
      return { status: 'ok', message: res.message, baseUrl: this.baseUrl };
    } catch (e) {
      return { status: 'error', message: (e as Error).message, baseUrl: this.baseUrl };
    }
  }

  async states(domain?: string) {
    const all = await this.request<HaState[]>('/states');
    return domain ? all.filter((s) => s.entity_id.startsWith(`${domain}.`)) : all;
  }

  state(entityId: string) {
    return this.request<HaState>(`/states/${encodeURIComponent(entityId)}`);
  }

  async sensors(entityIds: string[]) {
    const ids = new Set(entityIds);
    return (await this.states()).filter((s) => ids.has(s.entity_id)).map(toReading);
  }

  async history(entityId: string, start?: string, end?: string) {
    const path = `/history/period${start ? `/${encodeURIComponent(start)}` : ''}`;
    const params: Record<string, string> = { filter_entity_id: entityId, minimal_response: 'true' };
    if (end) params.end_time = end;
    const result = await this.request<HaState[][]>(path, params);
    return Array.isArray(result) ? result[0] ?? [] : [];
  }

  // ---------- pemetaan & sinkronisasi ----------

  async setDeviceEntities(deviceId: number, map: HaEntityMap) {
    const write = this.mappingQueue.then(async () => {
      const device = await this.devices.findOne({ where: { id: deviceId } });
      if (!device) throw new NotFoundException('Perangkat tidak ditemukan');
      const cleaned: HaEntityMap = { ...device.haEntities };
      for (const metric of HA_MAPPING_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(map, metric) || map[metric] == null) continue;
        const id = map[metric]!.trim();
        if (id) cleaned[metric] = id;
        else delete cleaned[metric];
      }
      await this.devices.update(deviceId, { haEntities: Object.keys(cleaned).length ? cleaned : null });
      return this.devices.findOneByOrFail({ id: deviceId });
    });
    this.mappingQueue = write.catch(() => undefined);
    return write;
  }

  /** Ambil state terbaru semua entity yang dipetakan lalu simpan sebagai SensorReading. */
  async sync() {
    if (this.syncing) return { status: 'busy' as const };
    this.syncing = true;
    try {
      const result = await this.runSync();
      this.lastSyncAt = new Date();
      this.lastSyncResult = result;
      this.lastSyncError = null;
      return { status: 'success' as const, ...result };
    } catch (e) {
      this.lastSyncAt = new Date();
      this.lastSyncError = (e as Error).message;
      halog('error', `Sync gagal: ${this.lastSyncError}`);
      throw e;
    } finally {
      this.syncing = false;
    }
  }

  private readonly deviceSyncs = new Map<number, Promise<{ devices: number; inserted: number; connected: number; skipped: { deviceId: number; reason: string }[] }>>();
  async syncDevice(device: Device) {
    const pending = this.deviceSyncs.get(device.id);
    if (pending) return pending;
    if (!(await this.settings.getBool('ha.enabled'))) throw new ServiceUnavailableException('Sinkronisasi panel sedang dinonaktifkan. Hubungi pengelola kebun.');
    if (!this.mappedIds(device).length) throw new ServiceUnavailableException('Sensor panel belum dihubungkan. Hubungi pengelola kebun.');
    const task = this.runSync([device]);
    this.deviceSyncs.set(device.id, task);
    try { return await task; } finally { if (this.deviceSyncs.get(device.id) === task) this.deviceSyncs.delete(device.id); }
  }

  private async runSync(selected?: Device[]) {
    const devices = (selected ?? await this.devices.find()).filter((d) => this.mappedIds(d).length);
    if (!devices.length) {
      halog('debug', 'Sync: belum ada perangkat yang dipetakan ke entity HA');
      return { devices: 0, inserted: 0, connected: 0, skipped: [] as { deviceId: number; reason: string }[] };
    }
    halog('info', `Sync mulai — ${devices.length} perangkat terpetakan`);

    const byId = new Map((await this.states()).map((s) => [s.entity_id, s]));
    let inserted = 0, connected = 0;
    const skipped: { deviceId: number; reason: string }[] = [];

    for (const device of devices) {
      // Connectivity is a successful current HA observation, independent of sensor value changes.
      if (this.mappedIds(device).some(id => {
        const state=byId.get(id)?.state;
        return state != null && !['unknown','unavailable',''].includes(state);
      })) {
        await this.devices.update(device.id,{lastSeenAt:new Date()});
        connected++;
      }
      const values: Partial<Record<(typeof HA_METRICS)[number] | 'mcbPower' | 'mcbVoltage' | 'mcbCurrent' | 'mcbEnergy' | 'systemPower' | 'systemEnergy', number>> = {};
      const missing: string[] = [];
      const raw: Record<string, unknown> = {};
      let latest = 0;
      for (const metric of HA_METRICS) {
        const entityId = device.haEntities?.[metric];
        if (!entityId && !((metric === 'temperature' || metric === 'humidity') && (device.haEntities?.[`${metric}2`] || device.haEntities?.[`${metric}3`]))) continue;
        if (metric === 'temperature' || metric === 'humidity') {
          const ids = [...new Set([entityId, device.haEntities?.[`${metric}2`], device.haEntities?.[`${metric}3`]].filter((id): id is string => !!id))];
          const samples = ids.map(id => byId.get(id)).filter((state): state is HaState => !!state);
          const numbers = samples.map(state => toNumber(state.state)).filter((n): n is number => n != null && Number.isFinite(n));
          if (numbers.length) values[metric] = numbers.reduce((a, b) => a + b, 0) / numbers.length;
          for (const state of samples) {
            latest = Math.max(latest, Date.parse(state.last_reported ?? state.last_updated) || 0);
            raw[state.entity_id] = { state: state.state, unit: state.attributes?.unit_of_measurement };
          }
          continue;
        }
        const s = byId.get(entityId!);
        if (!s) {
          missing.push(entityId!);
          continue;
        }
        let v = toNumber(s.state);
        if ((metric === 'flowIn' || metric === 'flowOut') && v != null) {
          const unit = String(s.attributes?.unit_of_measurement || '').toLowerCase().replace(/\s/g, '');
          if (unit === 'l/h') v /= 60;
          else if (unit === 'm³/h' || unit === 'm3/h') v *= 1000 / 60;
          else if (unit !== 'l/min') v = null;
          if (v != null && v < 0) v = null;
        }
        if (metric === 'flowOutTotal' && v != null) {
          const unit = String(s.attributes?.unit_of_measurement || '').toLowerCase().replace(/\s/g, '');
          if (unit === 'm3' || unit === 'm\u00b3') v *= 1000;
          else if (unit === 'ml') v /= 1000;
          else if (unit !== 'l') v = null;
          if (v != null && v < 0) v = null;
        }
        if (v != null) values[metric] = v;
        latest = Math.max(latest, Date.parse(s.last_reported ?? s.last_updated) || 0);
        raw[entityId!] = { state: s.state, unit: s.attributes?.unit_of_measurement, last_updated: s.last_updated };
      }
      for (const [key, kind, column] of [['power','power','mcbPower'],['energy','energy','mcbEnergy'],['voltage','voltage','mcbVoltage'],['current','current','mcbCurrent'],['systemPower','power','systemPower'],['systemEnergy','energy','systemEnergy']] as const) {
        const entity = device.haMcbSensors?.[key];
        if (!entity) continue;
        const state = byId.get(entity);
        const metric = mcbMetric(state, kind);
        if (metric) {
          values[column] = metric.value;
          latest = Math.max(latest, Date.parse(state?.last_reported ?? state?.last_updated ?? '') || 0);
        }
      }
      if (!Object.keys(values).length) {
        const reason = missing.length ? `entity tidak ada: ${missing.join(', ')}` : 'semua nilai kosong / unavailable';
        skipped.push({ deviceId: device.id, reason });
        halog('warn', `Dilewati "${device.name}" — ${reason}`, raw);
        continue;
      }
      await this.readings.save(this.readings.create({ deviceId: device.id, ...values,
        mcbEnergyMeter: values.mcbEnergy != null ? device.haMcbSensors?.energy : null,
        systemEnergyMeter: values.systemEnergy != null ? device.haMcbSensors?.systemEnergy : null,
        source: 'ha' }));
      halog('info', `✓ Data "${device.name}" tersimpan`, { tersimpan: values, mentah: raw });
      inserted++;
    }

    return { devices: devices.length, inserted, connected, skipped };
  }

  // ---------- HTTP ----------

  private async request<T>(path: string, params?: Record<string, string>): Promise<T> {
    if (!this.configured) {
      throw new ServiceUnavailableException('Home Assistant belum dikonfigurasi (HA_BASE_URL / HA_TOKEN)');
    }
    const url = new URL(`${this.baseUrl}/api${path}`);
    for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v);
    const label = `GET ${url.pathname}${url.search}`;
    const start = Date.now();

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${process.env.HA_TOKEN}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      const err = e as Error & { cause?: { code?: string } };
      const detail = err.cause?.code ?? err.message;
      this.log.error(`HA tidak terjangkau: ${detail}`);
      halog('error', `${label} → GAGAL terhubung (${Date.now() - start} ms): ${detail}`);
      throw new BadGatewayException({ code: 'HA_API_ERROR', message: `Gagal terhubung ke Home Assistant: ${detail}` });
    }
    if (!res.ok) {
      const hint = res.status === 401 ? ' (token salah / kedaluwarsa)' : res.status === 404 ? ' (entity tidak ditemukan)' : '';
      halog('error', `${label} → ${res.status}${hint} (${Date.now() - start} ms)`, await res.text().catch(() => ''));
      throw new BadGatewayException({
        code: 'HA_API_ERROR',
        message: `Home Assistant membalas ${res.status}${hint}`,
        status: res.status,
      });
    }
    const body = (await res.json()) as T;
    halog(
      'info',
      `${label} → ${res.status} (${Date.now() - start} ms)${Array.isArray(body) ? `, ${body.length} entity` : ''}`,
      Array.isArray(body) ? undefined : body,
    );
    return body;
  }
}
