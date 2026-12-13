import { logHub } from './log-hub';

/** Record failures on change, then every five minutes while retrying. */
const last = new Map<string, {signature: string; at: number}>();
export function automationLog(kind: string, device: {id:number;name:string}, outcome: 'done' | 'failed' | 'recovered' | 'settings', detail: Record<string, unknown>) {
  const key = `${kind}:${device.id}`;
  const signature = JSON.stringify({outcome, ...detail});
  const previous = last.get(key);
  if (outcome === 'failed' && previous?.signature === signature && Date.now()-previous.at < 300000) return;
  last.set(key,{signature,at:Date.now()});
  logHub.push('ha', outcome === 'failed' ? 'error' : 'info', `Otomatis ${kind}`,
    `${device.name} (#${device.id}): ${outcome === 'failed' ? 'GAGAL, akan dicoba lagi' : outcome === 'recovered' ? 'Sambungan pulih' : outcome === 'settings' ? 'Pengaturan disimpan' : 'Perintah terkonfirmasi'}`,
    {deviceId:device.id,deviceName:device.name,outcome,...detail});
}
