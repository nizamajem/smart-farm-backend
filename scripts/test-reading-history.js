const test = require('node:test');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/database.config');
const { Device } = require('../dist/devices/device.entity');
const { User } = require('../dist/users/user.entity');
const { SensorReading } = require('../dist/devices/sensor-reading.entity');
const { RelayCommand } = require('../dist/devices/relay-command.entity');
const { DevicesService } = require('../dist/devices/devices.service');

test('reading history: ownership, local-day boundaries, paging and legacy ordering', async () => {
  const db = new DataSource({ ...databaseOptions(), database: ':memory:' });
  await db.initialize();
  try {
    await db.runMigrations();
    const owner = await db.getRepository(User).save({ name: 'History', email: 'history@example.invalid', passwordHash: 'test-only', role: 'user' });
    const device = await db.getRepository(Device).save({ name: 'History tank', ownerId: owner.id, apiKey: 'history-test-only', relayLabels: ['A', 'B', 'Up', 'Down'] });
    const readings = db.getRepository(SensorReading);
    const from = '2026-10-28T00:00:00+08:00', to = '2026-10-29T00:00:00+08:00';
    const at = [new Date('2026-10-27T15:59:59Z'), new Date(from), new Date('2026-10-28T04:00:00Z'), new Date(to)];
    for (let i = 0; i < at.length; i++) await readings.save({ deviceId: device.id, createdAt: at[i], ph: 6 + i / 10, tds: 700 + i });
    const service = new DevicesService(db.getRepository(Device), readings, db.getRepository(RelayCommand), {}, {}, {});
    const user = { sub: owner.id, role: 'user' };
    const range = await service.readingsFor(user, device.id, 200, { from, to });
    assert.deepEqual(range.map(r => r.tds), [701, 702]);
    const first = await service.readingsFor(user, device.id, 1, { from, to });
    const second = await service.readingsFor(user, device.id, 1, { from, to, offset: 1 });
    assert.deepEqual(first.map(r => r.tds), [702]);
    assert.deepEqual(second.map(r => r.tds), [701]);
    const legacy = await service.readingsFor(user, device.id, 2);
    assert.deepEqual(legacy.map(r => r.tds), [702, 703]);
    await assert.rejects(service.readingsFor({ sub: owner.id + 1, role: 'user' }, device.id, 200, { from, to }), /tidak ditemukan/i);
    await assert.rejects(service.readingsFor(user, device.id, 200, { from: to, to: from }), /Tanggal akhir/);

    // Burst readings collapse before paging, with deterministic timestamp/id ties.
    for (const [time, tds] of [['08:00:00',800],['08:14:59',814],['08:15:00',815],['08:29:59',829],['08:45:00',845],['08:59:59',859],['08:59:59',860]]) {
      await readings.save({deviceId:device.id,createdAt:new Date(`2026-10-28T${time}+08:00`),tds});
    }
    const quarterRange = {from:'2026-10-28T08:00:00+08:00',to:'2026-10-28T09:00:00+08:00',intervalMinutes:15};
    const quarters = await service.readingsFor(user,device.id,200,quarterRange);
    assert.deepEqual(quarters.map(r=>r.tds),[814,829,860]);
    assert.equal(quarters[0].createdAt.toISOString(),'2026-10-28T00:14:59.000Z');
    assert.deepEqual((await service.readingsFor(user,device.id,2,quarterRange)).map(r=>r.tds),[829,860]);
    assert.deepEqual((await service.readingsFor(user,device.id,2,{...quarterRange,offset:2})).map(r=>r.tds),[814]);
    assert.equal((await service.readingsFor(user,device.id,200,{...quarterRange,intervalMinutes:undefined})).length,7,'raw telemetry is preserved');
    const otherDevice = await db.getRepository(Device).save({name:'Second tank',ownerId:owner.id,apiKey:'second-history',relayLabels:[]});
    const privateOwner = await db.getRepository(User).save({name:'Private',email:'private-history@example.invalid',passwordHash:'test',role:'user'});
    const privateDevice = await db.getRepository(Device).save({name:'Private',ownerId:privateOwner.id,apiKey:'private-history',relayLabels:[]});
    await readings.save({deviceId:otherDevice.id,createdAt:new Date('2026-10-28T08:14:59+08:00'),tds:900});
    await readings.save({deviceId:privateDevice.id,createdAt:new Date('2026-10-28T08:14:59+08:00'),tds:999});
    const global = await service.allReadingsFor(user,quarterRange);
    assert.equal(global.length,4);
    assert.ok(global.some(r=>r.deviceId===otherDevice.id));
    assert.ok(global.every(r=>r.deviceId!==privateDevice.id && !('device' in r)));
    assert.deepEqual((await service.allReadingsFor(user,{...quarterRange,limit:2,offset:2})).map(r=>r.tds).sort(),[814,900]);
  } finally {
    await db.destroy();
  }
});
