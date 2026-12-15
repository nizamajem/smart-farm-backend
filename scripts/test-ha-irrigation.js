const test=require('node:test');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const {databaseOptions}=require('../dist/database.config');
const {Device}=require('../dist/devices/device.entity');
const {User}=require('../dist/users/user.entity');
const {HaIrrigationService}=require('../dist/home-assistant/ha-irrigation.service');
const {IrrigationService}=require('../dist/devices/irrigation.service');
const {PanelAccessoriesService}=require('../dist/devices/panel-accessories.service');
const {defaultAccessories}=require('../dist/devices/panel-accessories');

test('HA owns GH3 irrigation helpers and separate filling and irrigation valves',async()=>{
 const original=global.fetch,base=process.env.HA_BASE_URL,token=process.env.HA_TOKEN;
 process.env.HA_BASE_URL='http://ha.invalid';process.env.HA_TOKEN='test';
 const db=new DataSource({...databaseOptions(),database:':memory:'});
 await db.initialize();await db.runMigrations();
 try {
  const devices=db.getRepository(Device);
  const owner=await db.getRepository(User).save({name:'Test',email:'ha-irrigation@test.invalid',passwordHash:'unused',role:'user'});
  const mapping={enabled:'input_boolean.gh3_irrigation',durationMinutes:'input_number.gh3_duration',start1:'input_datetime.gh3_start1',start2:'input_datetime.gh3_start2'};
  const config={...defaultAccessories(),plugs:[{name:'Pompa',entity:'switch.pump'},{name:'Unused'}],valve:{name:'Isi Air',entity:'switch.fill'},irrigationValve:{name:'Penyiraman',entity:'switch.irrigation'}};
  let d=await devices.save({name:'GH3',ownerId:owner.id,apiKey:'ha-irrigation',relayLabels:[],growingMedium:'soil',accessories:config,irrigationAutomation:{enabled:true,timeZone:'Asia/Makassar',sessions:[{start:'00:00',durationMinutes:120}]}});
  const other=await devices.save({name:'GH4',ownerId:owner.id,apiKey:'ha-irrigation-other',relayLabels:[],growingMedium:'soil'});
  const states=new Map();const add=(id,state,attributes={})=>states.set(id,{entity_id:id,state:String(state),attributes});
  add(mapping.enabled,'on');add(mapping.durationMinutes,15,{min:1,max:120,step:1,unit_of_measurement:'min'});
  add(mapping.start1,'07:00:00',{has_date:false,has_time:true});add(mapping.start2,'16:30:00',{has_date:false,has_time:true});
  for(const id of ['switch.pump','switch.fill','switch.irrigation'])add(id,'off');
  const calls=[];let ignore;
  global.fetch=async(url,init={})=>{
   const path=new URL(url).pathname;
   if(init.method==='POST') {
    const body=JSON.parse(init.body);calls.push({path,...body});
    if(body.entity_id!==ignore)states.get(body.entity_id).state=path.endsWith('set_value')?String(body.value):path.endsWith('set_datetime')?body.time:path.endsWith('turn_on')?'on':'off';
    return Response.json([]);
   }
   return Response.json(path==='/api/states'?[...states.values()]:states.get(decodeURIComponent(path.split('/').at(-1))));
  };
  const ha=new HaIrrigationService(devices,{getBool:async()=>true});
  d=await ha.saveMapping(d.id,mapping);
  assert.deepEqual(d.haIrrigation,mapping);assert.equal(calls.length,0);
  assert.equal(d.irrigationAutomation.enabled,false);
  await assert.rejects(ha.saveMapping(other.id,mapping),/greenhouse lain/);
  const irrigation=new IrrigationService(devices,{status:async()=>{throw Error('Local scheduler must not operate HA panels');}},ha);
  await devices.update(d.id,{irrigationAutomation:{...d.irrigationAutomation,enabled:true}});
  await irrigation.tick();assert.equal(calls.length,0);
  const live=await irrigation.status(d);assert.equal(live.source,'home_assistant');
  assert.deepEqual(live.config.sessions,[{start:'07:00',durationMinutes:15},{start:'16:30',durationMinutes:15}]);
  const next={...live.config,sessions:[{start:'07:30',durationMinutes:20},{start:'16:45',durationMinutes:20}]};
  await irrigation.save(d.id,next);
  assert.equal(states.get(mapping.enabled).state,'on');
  assert.deepEqual(calls.map(c=>c.path),['/api/services/input_number/set_value','/api/services/input_datetime/set_datetime','/api/services/input_datetime/set_datetime']);
  assert.equal((await ha.status(d)).config.sessions[1].start,'16:45');
  const count=calls.length;
  await assert.rejects(irrigation.save(d.id,{...next,sessions:[{start:'07:00',durationMinutes:15},{start:'16:30',durationMinutes:20}]}),/durasi yang sama/);
  assert.equal(calls.length,count);
  ignore=mapping.durationMinutes;
  await assert.rejects(ha.save(d,{...next,sessions:next.sessions.map(s=>({...s,durationMinutes:25}))}),/belum terkonfirmasi/);
  ignore=undefined;
  states.get(mapping.durationMinutes).state='unavailable';
  assert.equal((await irrigation.mode(d,false)).config.enabled,false,'mode OFF is independent of numeric helpers');
  states.get(mapping.durationMinutes).state='20';
  const accessories=new PanelAccessoriesService(devices,{getBool:async()=>true},ha);
  await accessories.save(d,config);
  await ha.setMode(d,true);calls.length=0;
  await accessories.command(d,{key:'irrigationValve',action:'ON'});
  assert.equal(states.get(mapping.enabled).state,'off');
  assert.equal(states.get('switch.irrigation').state,'on');assert.equal(states.get('switch.fill').state,'off');
  assert.equal(calls[0].entity_id,mapping.enabled);
  await accessories.command(d,{key:'valve',action:'ON'});
  await accessories.command(d,{key:'irrigationValve',action:'OFF'});
  assert.equal(states.get('switch.fill').state,'on','filling valve remains independent');
  assert.equal(states.get('switch.irrigation').state,'off');
  await assert.rejects(accessories.save(d,{...config,irrigationValve:{name:'Wrong',entity:'switch.fill'}}),/entity berbeda/);
 }finally {
  global.fetch=original;await db.destroy();
  if(base===undefined)delete process.env.HA_BASE_URL;else process.env.HA_BASE_URL=base;
  if(token===undefined)delete process.env.HA_TOKEN;else process.env.HA_TOKEN=token;
 }
});
