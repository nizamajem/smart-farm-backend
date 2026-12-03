// Read-only verification of the configured backend database.
require('dotenv').config({quiet: true});
const Database = require('better-sqlite3');
const path = require('node:path');
const file = path.resolve(process.env.DB_PATH || 'smartfarm.sqlite');
const db = new Database(file, {readonly: true});
try {
  const devices = db.prepare('SELECT id, name, dosingPumps, lastMix, lastPhDose, automaticNutrients, nutrientRecipe, haRelays, haMcbEntity, haEntities, accessories, lastSeenAt FROM devices').all();
  console.log(JSON.stringify({database: file, devices: devices.map(d => ({
    id: d.id, name: d.name, pumps: JSON.parse(d.dosingPumps || 'null'),
    mixStatus: JSON.parse(d.lastMix || 'null')?.status,
    phStatus: JSON.parse(d.lastPhDose || 'null')?.status,
    automaticEnabled: JSON.parse(d.automaticNutrients || 'null')?.enabled || false,
    recipe: JSON.parse(d.nutrientRecipe || 'null'),
    relays: JSON.parse(d.haRelays || 'null'),
    blower: d.haMcbEntity,
    sensors: JSON.parse(d.haEntities || 'null'),
    accessories: JSON.parse(d.accessories || 'null'),
    lastSeenAt: d.lastSeenAt,
  }))}, null, 2));
} finally { db.close(); }
