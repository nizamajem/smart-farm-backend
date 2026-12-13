const test=require('node:test');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const {plainToInstance}=require('class-transformer');
const {validate}=require('class-validator');
const {databaseOptions}=require('../dist/database.config');
const {Device}=require('../dist/devices/device.entity');
const {User}=require('../dist/users/user.entity');
const {SensorReading}=require('../dist/devices/sensor-reading.entity');
const {RelayCommand}=require('../dist/devices/relay-command.entity');
const {DevicesService}=require('../dist/devices/devices.service');
const {AutomaticBlowerService,BlowerAutomationDto,isBlowerScheduleActive}=require('../dist/devices/automatic-blower.service');
const {AutomaticBlowerController}=require('../dist/devices/automatic-blower.controller');
const {HaRelayService}=require('../dist/home-assistant/ha-relay.service');
const {logHub}=require('../dist/logs/log-hub');

test('daily window uses the chosen timezone, exact boundaries and overnight ranges',()=>{
 const schedule={start:'10:00',end:'14:00',timeZone:'Asia/Makassar'};
 const active=(time,s=schedule)=>isBlowerScheduleActive(s,Date.parse(`2026-12-02T${time}Z`));
 assert.equal(active('01:59:59'),false);
 assert.equal(active('02:00:00'),true);
 assert.equal(active('05:59:59'),true);
 assert.equal(active('06:00:00'),false);
 assert.equal(active('02:00:00',{...schedule,timeZone:'Asia/Jakarta'}),false);
 assert.equal(active('02:00:00',{...schedule,timeZone:'Asia/Jayapura'}),true);
 const overnight={...schedule,start:'22:00',end:'02:00'};
 assert.equal(active('14:00:00',overnight),true);
 assert.equal(active('17:59:59',overnight),true);
 assert.equal(active('18:00:00',overnight),false);
 assert.equal(active('13:59:59',overnight),false);
});

test('blower saves without live prerequisites and retries faults while following temperature and owner access',async()=>{
 const oldFetch=global.fetch,oldBase=process.env.HA_BASE_URL,oldToken=process.env.HA_TOKEN;
 process.env.HA_BASE_URL='http://ha.invalid';process.env.HA_TOKEN='test';
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device),readings=db.getRepository(SensorReading);
 let temperature='30',second='25',state='off',age=0,unit='\u00b0C',fail=false,confirm=true;
 const calls=[];
 global.fetch=async(url,init={})=>{
   if(fail)return new Response('{}',{status:503});
   if(init.method==='POST'){
     const path=new URL(url).pathname;
     assert.equal(JSON.parse(init.body).entity_id,'switch.blower');
     calls.push(path);
     if(confirm)state=path.endsWith('turn_on')?'on':'off';
     return Response.json([]);
   }
   const timestamp=new Date(Date.now()-age).toISOString();
   return Response.json([
     {entity_id:'switch.blower',state,attributes:{}},
     {entity_id:'sensor.air',state:temperature,attributes:{unit_of_measurement:unit},last_reported:timestamp},
     {entity_id:'sensor.air2',state:second,attributes:{unit_of_measurement:unit},last_reported:timestamp},
   ]);
 };
 const owner=await db.getRepository(User).save({name:'Test',email:'blower@test.invalid',passwordHash:'unused',role:'user'});
 const d=await devices.save({name:'GH',ownerId:owner.id,apiKey:'blower-test',relayLabels:[],haMcbEntity:'switch.blower',haEntities:{temperature:'sensor.air'}});
 const relays=new HaRelayService(devices,{getBool:async()=>true});
 const service=new AutomaticBlowerService(devices,readings,relays);
 const access=new DevicesService(devices,readings,db.getRepository(RelayCommand),{},{},relays);
 const controller=new AutomaticBlowerController(access,service);
 const config={enabled:true,onTemperature:30,offTemperature:28};
 const latest=()=>devices.findOneByOrFail({id:d.id});
 try {
   assert.equal((await controller.status({sub:owner.id,role:'user'},d.id)).config.enabled,false);
   await assert.rejects(controller.save({sub:owner.id+1,role:'user'},d.id,config),/tidak ditemukan/);
   assert.equal((await validate(plainToInstance(BlowerAutomationDto,config))).length,0);
   assert.ok((await validate(plainToInstance(BlowerAutomationDto,{...config,onTemperature:NaN}))).length);
   await assert.rejects(service.save(d.id,{...config,offTemperature:30}),/lebih rendah/);
   await controller.save({sub:owner.id,role:'user'},d.id,config);
   assert.equal(calls.length,0,'saving mode does not operate blower before evaluation');
   await service.tick();assert.equal(calls.length,0,'at exactly 30 C remains off');
   temperature='30.1';await service.tick();assert.equal(state,'on');assert.equal(calls.length,1);
   await service.tick();assert.equal(calls.length,1,'already ON never receives duplicate ON');
   temperature='29';await service.tick();assert.equal(state,'on','dead band holds ON');
   temperature='28';await service.tick();assert.equal(state,'off');assert.equal(calls.length,2);
   await service.tick();assert.equal(calls.length,2);
   temperature='35';await service.tick();assert.equal(state,'on');
   await relays.executeMcb(d.id,'OFF');assert.equal(state,'off');assert.equal((await latest()).blowerAutomation.enabled,false);
   const manualCount=calls.length;await service.tick();assert.equal(calls.length,manualCount,'manual override is never undone');
   age=130000;await service.save(d.id,config);await service.tick();
   assert.equal((await latest()).blowerAutomation.enabled,true,'old temperature preserves mode while waiting for fresh samples');
   assert.equal(state,'off','stale temperature must not start blower');
   await relays.executeMcb(d.id,'OFF');
   age=0;unit='F';await service.save(d.id,config);await service.tick();
   assert.equal((await latest()).blowerAutomation.enabled,true,'invalid units do not disable saved mode');
   assert.equal(state,'off','invalid units cannot drive the relay');unit='\u00b0C';
   temperature='unavailable';await service.save(d.id,config);await service.tick();
   assert.equal((await latest()).blowerAutomation.enabled,true);
   assert.equal(state,'off','missing temperature waits without switching');
   assert.match((await latest()).blowerAutomationState.message,/Menunggu bacaan/);
   temperature='35';await service.tick();assert.equal(state,'on','recovers automatically when temperature returns');
   await relays.executeMcb(d.id,'OFF');
   await service.save(d.id,config);confirm=false;await service.tick();
   assert.equal((await latest()).blowerAutomation.enabled,true,'unconfirmed command is retried');
   assert.match((await latest()).blowerAutomationState.message,/Akan dicoba lagi/);confirm=true;
   fail=true;await service.save(d.id,config);await service.tick();
   assert.equal((await latest()).blowerAutomation.enabled,true,'HA outage does not block saving or disable mode');
   fail=false;await service.tick();assert.equal(state,'on','recovers after HA outage');
   await relays.executeMcb(d.id,'OFF');
   await devices.update(d.id,{haMcbEntity:null});
   await service.save(d.id,config);await service.tick();
   assert.equal((await latest()).blowerAutomation.enabled,true,'missing MCB does not block saving');
   assert.equal(state,'off');
   await devices.update(d.id,{haMcbEntity:'switch.blower'});
   const savedBase=process.env.HA_BASE_URL;delete process.env.HA_BASE_URL;
   try {
     await service.save(d.id,config);await service.tick();
     assert.equal((await latest()).blowerAutomation.enabled,true,'unconfigured HA does not block saving');
   } finally {process.env.HA_BASE_URL=savedBase;}
   await service.save(d.id,{...config,enabled:false});assert.equal(state,'off','switching mode alone does not change relay');
   await devices.update(d.id,{haEntities:{temperature:'sensor.air',temperature2:'sensor.air2'}});
   temperature='35';second='25';await service.save(d.id,config);await service.tick();assert.equal(state,'off','averages valid air sensors');
   temperature='37';await service.tick();assert.equal(state,'on');
   // Invalid live HA readings cannot be replaced by cached HA database rows.
   temperature='unavailable';second='unavailable';
   await readings.save({deviceId:d.id,temperature:35,source:'ha'});await service.tick();
   assert.equal((await latest()).blowerAutomation.enabled,true);assert.equal(state,'on','missing sensor preserves last relay state');
   age=0;await devices.update(d.id,{haEntities:null});
   await service.save(d.id,config);await service.tick();
   assert.equal(state,'on','cached HA rows do not substitute for a missing mapping');
   await readings.save({deviceId:d.id,temperature:27,source:'http',createdAt:new Date()});
   await service.save(d.id,config);await service.tick();assert.equal(state,'off','fresh direct sensor can drive the blower');

   await devices.update(d.id,{haEntities:{temperature:'sensor.air'}});
   const schedule={start:'10:00',end:'14:00',timeZone:'Asia/Makassar'};
   for (const invalid of [{...schedule,start:'24:00'},{...schedule,end:'10:00'},
     {...schedule,timeZone:'invalid'},{...schedule,start:'9:00'}]) {
     await assert.rejects(service.save(d.id,{...config,schedule:invalid}),/jam mulai/);
   }
   assert.ok((await validate(plainToInstance(BlowerAutomationDto,{...config,schedule:{...schedule,start:'99:00'}}))).length);
   assert.equal((await validate(plainToInstance(BlowerAutomationDto,{...config,schedule}))).length,0);
   const oldNow=Date.now;
   try {
     Date.now=()=>Date.parse('2026-12-02T02:00:00Z');
     temperature='35';
     await service.save(d.id,{...config,schedule});
     await service.tick();assert.equal(state,'on','hot temperature at start of window switches ON');
     temperature='29';await service.tick();assert.equal(state,'on','hysteresis holds within schedule');
     temperature='28';await service.tick();assert.equal(state,'off','low temperature turns OFF within window');
     temperature='35';await service.tick();assert.equal(state,'on');
     await service.save(d.id,{...config,onTemperature:31});
     assert.deepEqual((await latest()).blowerAutomation.schedule,schedule,'temperature-only mobile saves preserve website schedule');
     Date.now=()=>Date.parse('2026-12-02T06:00:00Z');
     age=130000;await service.tick();
     assert.equal(state,'off','window end switches OFF even when temperature is stale');
     assert.equal((await latest()).blowerAutomation.enabled,true,'waiting outside schedule does not disable automation');
     assert.match((await latest()).blowerAutomationState.message,/Di luar/);
     const outsideCalls=calls.length;
     await service.tick();assert.equal(calls.length,outsideCalls,'outside window does not send duplicate OFF');
     age=0;temperature='40';await service.tick();assert.equal(state,'off','high temperature cannot start blower outside schedule');
     // Simulate reloading the service with the persisted configuration next day.
     Date.now=()=>Date.parse('2026-12-03T02:00:00Z');
     const restarted=new AutomaticBlowerService(devices,readings,relays);
     await restarted.tick();assert.equal(state,'on','saved schedule resumes next day after restart');
     restarted.onModuleDestroy();
     await service.save(d.id,{...config,schedule:null});
     assert.equal((await latest()).blowerAutomation.schedule,null,'website can remove schedule explicitly');
     await relays.executeMcb(d.id,'OFF');
     await service.tick();assert.equal(state,'off','manual override still wins with schedule');
   } finally {Date.now=oldNow;}
   const events=logHub.read('ha',0,2000);
   assert.ok(events.some(e=>e.context==='Otomatis Blower' && e.level==='error' && e.data.deviceId===d.id && e.data.reason));
   assert.ok(events.some(e=>e.context==='Perintah Blower' && e.data.confirmed==='on' && e.data.automatic===true));
 }finally{
   service.onModuleDestroy();await db.destroy();global.fetch=oldFetch;
   oldBase===undefined?delete process.env.HA_BASE_URL:process.env.HA_BASE_URL=oldBase;
   oldToken===undefined?delete process.env.HA_TOKEN:process.env.HA_TOKEN=oldToken;
 }
});
