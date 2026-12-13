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
const {PanelAccessoriesService}=require('../dist/devices/panel-accessories.service');
const {defaultAccessories}=require('../dist/devices/panel-accessories');
const {IrrigationService}=require('../dist/devices/irrigation.service');
const {IrrigationController}=require('../dist/devices/irrigation.controller');
const {IrrigationConfig,defaultIrrigation,irrigationActive}=require('../dist/devices/irrigation');
const at=(time)=>Date.parse(`2026-12-06T${time}+08:00`);

test('default farmer schedule, timezone, exact end, overnight and validation',async()=>{
 const c=defaultIrrigation();
 assert.deepEqual(c.sessions,[{start:'07:00',durationMinutes:15},{start:'16:50',durationMinutes:15}]);
 for(const [time,expected] of [['06:59:59',false],['07:00:00',true],['07:14:59',true],['07:15:00',false],
   ['16:49:59',false],['16:50:00',true],['17:04:59',true],['17:05:00',false]]) assert.equal(irrigationActive(c,at(time)),expected,time);
 assert.equal(irrigationActive({...c,timeZone:'Asia/Jakarta'},at('07:00:00')),false);
 assert.equal(irrigationActive({...c,timeZone:'Asia/Jayapura'},at('06:00:00')),true);
 const night={...c,sessions:[{start:'23:50',durationMinutes:20}]};
 assert.equal(irrigationActive(night,at('00:09:59')),true);
 assert.equal(irrigationActive(night,at('00:10:00')),false);
 assert.equal((await validate(plainToInstance(IrrigationConfig,c))).length,0);
 for(const patch of [{timeZone:'invalid'},{enabled:'yes'},{sessions:[]},{sessions:[{start:'24:00',durationMinutes:15}]},
   {sessions:[{start:'07:00',durationMinutes:0}]},{sessions:[{start:'07:00',durationMinutes:121}]},
   {sessions:[{start:'07:00',durationMinutes:1.5}]}]) assert.ok((await validate(plainToInstance(IrrigationConfig,{...c,...patch}))).length);
});

test('soil irrigation operates only main pump, stops at end, retries outages and honors manual overrides',async()=>{
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device),readings=db.getRepository(SensorReading),commands=db.getRepository(RelayCommand);
 const owner=await db.getRepository(User).save({name:'Farmer',email:'irrigation@test.invalid',passwordHash:'unused',role:'user'});
 const mapping=defaultAccessories();mapping.plugs[0].entity='switch.irrigation';mapping.valve.entity='switch.fill';
 const d=await devices.save({name:'GH 3 Cabe',ownerId:owner.id,apiKey:'irrigation',growingMedium:'soil',relayLabels:[],accessories:mapping});
 const hydro=await devices.save({name:'GH 1',ownerId:owner.id,apiKey:'hydro',relayLabels:[]});
 const accessory=new PanelAccessoriesService(devices,{getBool:async()=>true});
 let pump='off',offline=false;
 const calls=[];
 accessory.request=async(path,body)=>{
   if(offline)throw new Error('offline');
   if(body) {
     assert.equal(body.entity_id,'switch.irrigation','valve never operates during irrigation');
     pump=path.endsWith('turn_on')?'on':'off';calls.push(pump);
   }
   return [{entity_id:'switch.irrigation',state:pump,attributes:{}},{entity_id:'switch.fill',state:'off',attributes:{}}];
 };
 const service=new IrrigationService(devices,accessory);
 const access=new DevicesService(devices,readings,commands,{},{},{});
 const controller=new IrrigationController(access,service);
 const user={sub:owner.id,role:'user'};
 const latest=()=>devices.findOneByOrFail({id:d.id});
 const config={...defaultIrrigation(),enabled:true};
 const oldNow=Date.now;let clock=at('06:59:59');Date.now=()=>clock;
 try {
   await assert.rejects(controller.save({sub:owner.id+1,role:'user'},d.id,config),/tidak ditemukan/);
   await assert.rejects(service.save(hydro.id,config),/media tanah/);
   for(const sessions of [[{start:'07:00',durationMinutes:15},{start:'07:10',durationMinutes:15}],
     [{start:'23:50',durationMinutes:20},{start:'00:00',durationMinutes:15}]]) await assert.rejects(service.save(d.id,{...config,sessions}),/bertumpuk/);
   offline=true;await controller.save(user,d.id,config);offline=false;
   assert.equal(calls.length,0,'saving does not require HA or operate the pump');
   await service.tick();assert.equal(pump,'off');
   clock=at('07:00:00');await service.tick();assert.deepEqual(calls,['on']);
   await service.tick();assert.equal(calls.length,1,'no duplicate ON');
   clock=at('07:14:59');await service.tick();assert.equal(pump,'on');
   clock=at('07:15:00');await service.tick();assert.equal(pump,'off');
   clock=at('16:49:59');await service.tick();assert.equal(pump,'off');
   clock=at('16:50:00');await service.tick();assert.equal(pump,'on');
   clock=at('17:05:00');offline=true;await service.tick();
   assert.equal((await latest()).irrigationAutomation.enabled,true,'outage retains schedule');
   offline=false;await service.tick();assert.equal(pump,'off','missed OFF is retried');
   clock=at('07:08:00');const restarted=new IrrigationService(devices,accessory);
   await restarted.tick();assert.equal(pump,'on','restart resumes only remaining window');
   clock=at('07:15:00');await restarted.tick();assert.equal(pump,'off');restarted.onModuleDestroy();
   clock=at('07:20:00');await service.tick();assert.equal(pump,'off','missed session is not replayed');
   clock=at('07:02:00');await service.tick();assert.equal(pump,'on');
   await accessory.command(await latest(),{key:'plug1',action:'OFF'});
   assert.equal((await latest()).irrigationAutomation.enabled,false);
   clock=at('16:50:00');await service.tick();assert.equal(pump,'off','manual OFF wins over next scheduled ON');
   clock=at('18:00:00');await accessory.command(await latest(),{key:'plug1',action:'ON'});
   await service.tick();assert.equal(pump,'on','manual ON remains under farmer control');
   clock=at('07:03:00');await service.save(d.id,config);await service.tick();
   await service.save(d.id,{...config,enabled:false});
   offline=true;await service.tick();assert.equal((await latest()).irrigationState.stopPending,true);
   offline=false;await service.tick();assert.equal(pump,'off','disabling retries OFF until confirmed');
   assert.equal((await latest()).irrigationState.stopPending,false);
   await service.save(d.id,config);await devices.update(d.id,{growingMedium:'hydroponic'});
   await service.tick();assert.equal(pump,'off','non soil mode never starts irrigation');
   const events=require('../dist/logs/log-hub').logHub.read('ha',0,2000);
   assert.ok(events.some(e=>e.context==='Otomatis Penyiraman' && e.level==='error' && e.data.deviceId===d.id && e.data.reason==='offline'));
   assert.ok(events.some(e=>e.context==='Perintah Perlengkapan' && e.data.automatic===true && e.data.action==='OFF' && e.data.confirmed==='off'));
 } finally {Date.now=oldNow;service.onModuleDestroy();await db.destroy();}
});
