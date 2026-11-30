const test = require('node:test');
const assert = require('node:assert/strict');
const {DataSource} = require('typeorm');
const {databaseOptions} = require('../dist/database.config');
const {Device} = require('../dist/devices/device.entity');
const {SensorReading} = require('../dist/devices/sensor-reading.entity');
const {User} = require('../dist/users/user.entity');
const {HomeAssistantService} = require('../dist/home-assistant/home-assistant.service');
const {HaRelayService} = require('../dist/home-assistant/ha-relay.service');

test('independent blower/system meters persist energy history, preserve legacy mappings and never actuate', async () => {
  const oldFetch=global.fetch, oldBase=process.env.HA_BASE_URL, oldToken=process.env.HA_TOKEN;
  process.env.HA_BASE_URL='http://ha.invalid'; process.env.HA_TOKEN='test';
  const db=new DataSource({...databaseOptions(),database:':memory:'});
  await db.initialize(); await db.runMigrations();
  const source={
    'sensor.blower_power':['0.125','kW'], 'sensor.blower_energy':['1500','Wh'],
    'sensor.system_power':['45','W'], 'sensor.system_energy':['8.75','kWh'],
    'sensor.replacement':['9','kWh'],
  };
  global.fetch=async (url, init) => {
    assert.notEqual(init.method,'POST','history/mapping must never operate hardware');
    return Response.json(Object.entries(source).map(([entity_id,[state,unit]])=>({entity_id,state,attributes:{unit_of_measurement:unit},last_updated:new Date().toISOString()})));
  };
  try {
    const owner=await db.getRepository(User).save({name:'Test',email:'electricity@test.invalid',passwordHash:'unused',role:'user'});
    const devices=db.getRepository(Device), readings=db.getRepository(SensorReading);
    const d=await devices.save({name:'GH',apiKey:'electricity-test',ownerId:owner.id,relayLabels:[]});
    const relays=new HaRelayService(devices,{getBool:async()=>true});
    const sync=new HomeAssistantService(devices,readings,{getBool:async()=>true});
    const blower={power:'sensor.blower_power',energy:'sensor.blower_energy'};
    let mapped=await relays.saveMcbSensors(d.id,{...blower,systemPower:'sensor.system_power',systemEnergy:'sensor.system_energy'});
    let status=await relays.mcbStatus(mapped);
    assert.equal(status.power.value,125); assert.equal(status.energy.value,1.5);
    assert.equal(status.system.power.value,45); assert.equal(status.system.energy.value,8.75);
    mapped=await relays.saveMcbSensors(d.id,blower);
    assert.equal(mapped.haMcbSensors.systemEnergy,'sensor.system_energy','old client preserves system meter');
    mapped=await relays.saveMcbSensors(d.id,{...blower,systemPower:undefined,systemEnergy:undefined});
    assert.equal(mapped.haMcbSensors.systemEnergy,'sensor.system_energy','omitted DTO fields cannot clear system meter');
    await assert.rejects(relays.saveMcbSensors(d.id,{...blower,systemEnergy:blower.energy}),/berbeda/);
    await assert.rejects(relays.saveMcbSensors(d.id,{...blower,systemEnergy:'sensor.system_power'}),/energi/);
    await sync.syncDevice(mapped);
    const first=await readings.findOneByOrFail({deviceId:d.id});
    assert.equal(first.mcbPower,125); assert.equal(first.mcbEnergy,1.5);
    assert.equal(first.systemPower,45); assert.equal(first.systemEnergy,8.75);
    assert.equal(first.mcbEnergyMeter,blower.energy); assert.equal(first.systemEnergyMeter,'sensor.system_energy');
    source['sensor.blower_energy'][0]='1600'; source['sensor.system_energy'][0]='8.9';
    await sync.syncDevice(mapped);
    source['sensor.blower_energy'][0]='unavailable'; source['sensor.system_power'][0]='unknown';
    await sync.syncDevice(mapped);
    const latest=await readings.findOne({where:{deviceId:d.id},order:{id:'DESC'}});
    assert.equal(latest.mcbEnergy,null); assert.equal(latest.mcbEnergyMeter,null);
    assert.equal(latest.systemPower,null); assert.equal(latest.systemEnergy,8.9);
    mapped=await relays.saveMcbSensors(d.id,{...blower,systemEnergy:'sensor.replacement'});
    await sync.syncDevice(mapped);
    const replaced=await readings.findOne({where:{deviceId:d.id},order:{id:'DESC'}});
    assert.equal(replaced.systemEnergyMeter,'sensor.replacement');
    assert.equal((await readings.findOneByOrFail({id:first.id})).systemEnergyMeter,'sensor.system_energy','history keeps original meter');
    const other=await devices.save({name:'Other',apiKey:'other-electricity',ownerId:owner.id,relayLabels:[]});
    await assert.rejects(relays.saveMcbSensors(other.id,{power:'',energy:'',systemEnergy:'sensor.replacement'}),/panel lain/);
  } finally {
    global.fetch=oldFetch;
    oldBase===undefined?delete process.env.HA_BASE_URL:process.env.HA_BASE_URL=oldBase;
    oldToken===undefined?delete process.env.HA_TOKEN:process.env.HA_TOKEN=oldToken;
    await db.destroy();
  }
});
