const test = require('node:test');
const assert = require('node:assert/strict');
const { DataSource } = require('typeorm');
const { databaseOptions } = require('../dist/database.config');
const { Device } = require('../dist/devices/device.entity');
const { User } = require('../dist/users/user.entity');
const { PanelAccessoriesService } = require('../dist/devices/panel-accessories.service');
const { defaultAccessories, PanelAccessories, AccessoryCommand } = require('../dist/devices/panel-accessories');
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');

test('accessory mapping validates required slots and restricts physical controls', async () => {
  assert.equal((await validate(plainToInstance(PanelAccessories, defaultAccessories()))).length, 0);
  for (const config of [{...defaultAccessories(), soils:[]}, {...defaultAccessories(), plugs:[]}, {...defaultAccessories(), level:undefined}, {...defaultAccessories(), valve:{name:'Valve',entity:'sensor.other'}}]) {
    assert.ok((await validate(plainToInstance(PanelAccessories,config))).length > 0);
  }
  assert.ok((await validate(plainToInstance(AccessoryCommand,{key:'relay1',action:'ON'}))).length > 0);
  const soil=plainToInstance(PanelAccessories,{...defaultAccessories(),soils:[{
    name:'Soil 1',moisture:'sensor.soil_humidity',temperature:'sensor.soil_temperature',entity:'switch.unrelated',depth:'sensor.depth',
  }]});
  assert.equal((await validate(soil,{whitelist:true})).length,0);
  assert.deepEqual(Object.keys(soil.soils[0]).sort(),['moisture','name','temperature']);
});

test('settings report the exact conflicting MCB and persist a corrected mapping after reload', async () => {
  const db = new DataSource({...databaseOptions(),database:':memory:'});
  await db.initialize();await db.runMigrations();
  try {
    const owner=await db.getRepository(User).save({name:'Test',email:'mapping-save@test.invalid',passwordHash:'unused',role:'user'});
    const devices=db.getRepository(Device);
    const mcb='switch.green_house_2_mcb_panel_02_1';
    const main='switch.green_house_2_smartplug_02_1';
    const circulation='switch.green_house_2_smartplug_02_2';
    const valve='switch.green_house_2_smart_valve_02';
    const curtain='switch.gh2_curtain';
    const d=await devices.save({name:'GH2',ownerId:owner.id,apiKey:'save-test',relayLabels:[],haMcbEntity:mcb});
    const service=new PanelAccessoriesService(devices,{});
    const requests=[];
    service.request=async(path,body)=>{
      requests.push({path,body});
      assert.equal(body,undefined,'saving settings must not actuate equipment');
      return [mcb,main,circulation,valve,curtain].map(entity_id=>({entity_id,state:'off',attributes:{}}));
    };
    const config={...defaultAccessories(),plugs:[{name:'Pompa Air Utama',entity:mcb},{name:'Pompa Sirkulasi',entity:circulation}],valve:{name:'Katup Air Tandon',entity:valve},curtain:{name:' Tirai GH2 ',entity:curtain}};
    await assert.rejects(service.save(d,config),error=>{
      assert.match(error.message,/switch.green_house_2_mcb_panel_02_1/);
      assert.match(error.message,/Pompa Air Utama.*MCB di GH2/);
      return true;
    });
    assert.equal((await devices.findOneByOrFail({id:d.id})).accessories,null);
    config.plugs[0].entity=main;
    const saved=await service.save(d,config);
    const reloaded=await devices.findOneByOrFail({id:d.id});
    assert.deepEqual(reloaded.accessories,saved);
    assert.equal(reloaded.accessories.curtain.name,'Tirai GH2');
    assert.equal(reloaded.accessories.plugs[0].entity,main);
    const status=await service.status(reloaded);
    assert.equal(status.plugs[0].entityId,main);
    assert.equal(status.valve.entityId,valve);
    assert.ok(requests.every(r=>r.path==='/states'));
    await assert.rejects(service.save(reloaded,{...saved,valve:{...saved.valve,entity:'switch.missing_valve'}}),/switch.missing_valve/);
    assert.deepEqual((await devices.findOneByOrFail({id:d.id})).accessories,saved,'a failed save preserves previous settings');
  } finally {await db.destroy();}
});

test('mapping can change or clear active controls without ON/OFF commands', async () => {
  const db=new DataSource({...databaseOptions(),database:':memory:'});
  await db.initialize();await db.runMigrations();
  try {
    const owner=await db.getRepository(User).save({name:'Test',email:'active-remap@test.invalid',passwordHash:'unused',role:'user'});
    const devices=db.getRepository(Device);
    const original={...defaultAccessories(),plugs:[{name:'Pompa Utama',entity:'switch.old_pump'},{name:'Pompa Sirkulasi',entity:'switch.old_circulation'}],valve:{name:'Valve',entity:'switch.old_valve'},curtain:{name:'Tirai',entity:'switch.old_curtain'}};
    let d=await devices.save({name:'GH2',ownerId:owner.id,apiKey:'active-remap',relayLabels:[],accessories:original});
    const service=new PanelAccessoriesService(devices,{});
    const states=[
      ['switch.old_pump','on'],['switch.old_circulation','on'],['switch.old_valve','on'],['switch.old_curtain','on'],
      ['switch.new_pump','off'],['switch.new_circulation','off'],['switch.new_valve','off'],['switch.new_curtain','off'],
    ].map(([entity_id,state])=>({entity_id,state,attributes:{}}));
    const before=JSON.stringify(states);
    let reads=0;
    service.request=async(path,body)=>{
      assert.equal(path,'/states');assert.equal(body,undefined,'saving must never actuate any equipment');
      reads++;return states;
    };
    const config={...original,plugs:[{name:'Pompa Utama',entity:'switch.new_pump'},{name:'Pompa Sirkulasi',entity:'switch.new_circulation'}],valve:{name:'Valve',entity:'switch.new_valve'},curtain:{name:'Tirai',entity:'switch.new_curtain'}};
    const saved=await service.save(d,config);
    d=await devices.findOneByOrFail({id:d.id});
    assert.deepEqual(d.accessories,saved);
    assert.equal(d.accessories.plugs[0].entity,'switch.new_pump');
    assert.equal(JSON.stringify(states),before,'old active equipment keeps its state');
    // Clearing all mappings does not depend on the old equipment or HA being reachable.
    service.request=async()=>{throw Error('Unmapping must not contact HA');};
    await service.save(d,defaultAccessories());
    assert.equal(reads,1);
    assert.equal((await devices.findOneByOrFail({id:d.id})).accessories.plugs[0].entity,'');
  } finally {await db.destroy();}
});

test('migration, two plugs, valve, multiple soils and missing readings remain panel scoped', async () => {
  const originalFetch = global.fetch;
  const previous = {HA_BASE_URL:process.env.HA_BASE_URL, HA_TOKEN:process.env.HA_TOKEN};
  process.env.HA_BASE_URL='http://ha-test.invalid'; process.env.HA_TOKEN='test';
  const db = new DataSource({...databaseOptions(),database:':memory:'});
  await db.initialize(); await db.runMigrations();
  try {
    const owner = await db.getRepository(User).save({name:'Test',email:'accessories@test.invalid',passwordHash:'unused',role:'user'});
    const devices = db.getRepository(Device);
    const first = await devices.save({name:'Green House 1',ownerId:owner.id,apiKey:'a1',relayLabels:[]});
    const second = await devices.save({name:'Green House 2',ownerId:owner.id,apiKey:'a2',relayLabels:[]});
    let commands=[];
    let states = [
      ['switch.plug1','off',''], ['switch.plug2','on',''], ['switch.valve','off',''],
      ['binary_sensor.level','off',''], ['sensor.depth','0.10','m'],
      ['sensor.soil1','0','%'], ['sensor.soil2','unavailable','%'], ['sensor.soil_temp','25','°C'],
    ].map(([entity_id,state,unit])=>({entity_id,state,attributes:{unit_of_measurement:unit},last_updated:'2026-11-11T00:00:00Z'}));
    global.fetch = async (url,init) => {
      if(init?.method==='POST') {
        commands.push(JSON.parse(init.body).entity_id);
        states.find(s=>s.entity_id===commands.at(-1)).state=url.endsWith('turn_on')?'on':'off';
        return Response.json([]);
      }
      return Response.json(states);
    };
    let enabled=true;
    const service = new PanelAccessoriesService(devices,{getBool:async()=>enabled});
    assert.equal((await service.status(first)).plugs.length,2);
    const config = {...defaultAccessories(),plugs:[{name:'Pompa 1',entity:'switch.plug1'},{name:'Pompa 2',entity:'switch.plug2'}],valve:{name:'Valve',entity:'switch.valve'},level:{name:'Level',status:'binary_sensor.level',depth:'sensor.depth'},soils:[{name:'Bed 1',moisture:'sensor.soil1',temperature:'sensor.soil_temp'},{name:'Bed 2',moisture:'sensor.soil2'}]};
    await service.save(first,config);
    const saved=await devices.findOneByOrFail({id:first.id});
    assert.equal(saved.accessories.soils.length,2);
    let live=await service.status(saved);
    assert.equal(live.soils[0].moisture.value,0);
    assert.equal(live.soils[1].moisture.value,null);
    assert.equal(live.level.depth.value,0.1);
    assert.equal(live.level.depth.unit,'m');
    assert.equal((await service.status(second)).plugs[0].entityId,null);
    await assert.rejects(service.save(second,config));
    await assert.rejects(service.command(second,{key:'plug1',action:'ON'}));
    live=await service.command(saved,{key:'plug1',action:'ON'});
    assert.equal(live.plugs[0].state,'on');
    assert.deepEqual(commands,['switch.plug1']);
    enabled=false;
    await assert.rejects(service.command(saved,{key:'valve',action:'ON'}));
    assert.deepEqual(commands,['switch.plug1']);
    enabled=true;
    live=await service.command(saved,{key:'valve',action:'ON'});
    assert.equal(live.valve.state,'on');
    states.find(s=>s.entity_id==='switch.plug1').state='unavailable';
    await assert.rejects(service.command(saved,{key:'plug1',action:'OFF'}));
    assert.deepEqual(commands,['switch.plug1','switch.valve']);
  } finally {
    global.fetch=originalFetch;
    for (const [key,value] of Object.entries(previous)) value===undefined?delete process.env[key]:process.env[key]=value;
    await db.destroy();
  }
});
