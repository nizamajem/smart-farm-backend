// Run against the intended database with the backend stopped. Never operates relays.
require('dotenv').config();
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/database.config');
const { Device } = require('../dist/devices/device.entity');

async function main() {
  const id = Number(process.argv[2]);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Usage: node scripts/apply-measured-pumps.js DEVICE_ID');
  const db = new DataSource(databaseOptions());
  await db.initialize();
  try {
    await db.runMigrations();
    await db.transaction(async manager => {
      const repo = manager.getRepository(Device);
      const device = await repo.findOneByOrFail({ id });
      if (device.lastMix?.status === 'running' || device.lastPhDose?.status === 'running' || device.automaticNutrients?.enabled) {
        throw new Error('Hentikan dosing dan otomatis sebelum mengubah kalibrasi.');
      }
      // Pooled flow: (90 + 50 + 25) ml / (15 + 10 + 5) seconds, per pump.
      const ab = { seconds: 30, ml: 165 };
      const ph = { seconds: 117.3, ml: 160 };
      await repo.update(id, { dosingPumps: { ...device.dosingPumps, a: ab, b: ab, phUp: ph, phDown: ph } });
      console.log(`Panel ${id} (${device.name}): A/B masing-masing 5,5 ml/detik; pH Up/Down masing-masing ${(160/117.3).toFixed(6)} ml/detik.`);
    });
  } finally { await db.destroy(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
