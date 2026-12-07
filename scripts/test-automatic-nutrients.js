const test=require('node:test');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const {databaseOptions}=require('../dist/database.config');
const {Device}=require('../dist/devices/device.entity');
const {User}=require('../dist/users/user.entity');
const {SensorReading}=require('../dist/devices/sensor-reading.entity');
const {AutomaticNutrientsService}=require('../dist/devices/automatic-nutrients.service');
const {AutomaticNutrientsDto,plantAge}=require('../dist/devices/automatic-nutrients');
const {plainToInstance}=require('class-transformer');
const {validate}=require('class-validator');
const config={enabled:true,ppmEnabled:true,phEnabled:true,targetPpm:800,targetPh:6,ppmTolerance:20,phTolerance:.1,abDoseLiters:1,phDoseMl:1,settleSeconds:60,maxCycles:2};

test('automatic DTO and HST boundaries validate',async()=>{
 assert.equal((await validate(plainToInstance(AutomaticNutrientsDto,config))).length,0);
 for(const invalid of [{settleSeconds:0},{maxCycles:0},{phDoseMl:-1},{abRunSeconds:0},{abRunSeconds:61},{abRunSeconds:1.5},{stages:[{fromDay:0,toDay:7,targetPpm:0,targetPh:6}]}]) assert.ok((await validate(plainToInstance(AutomaticNutrientsDto,{...config,...invalid}))).length);
 assert.equal(plantAge('2026-11-01',new Date('2026-11-07T15:59:59Z')),6);
 assert.equal(plantAge('2026-11-01',new Date('2026-11-07T16:00:00Z')),7);
});
test('automatic control handles dosing, fresh feedback, HST, stop, restart, faults and cycle limits',async()=>{
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device),readings=db.getRepository(SensorReading);
 const owner=await db.getRepository(User).save({name:'Test',email:'automatic@test.invalid',passwordHash:'unused',role:'user'});
 const d=await devices.save({name:'GH',apiKey:'auto-test',ownerId:owner.id,relayLabels:[]});
 const calls=[];
 const nutrients={
  plan:()=>({ready:true,issues:[],calibrationKey:'ab'}),phPlan:()=>({ready:true,seconds:1,issues:[],calibrationKey:'ph'}),
  start:async(id,dto,user,automatic)=>{assert.equal(automatic,true);calls.push(['ppm',dto]);await devices.update(id,{lastMix:{requestId:dto.requestId,status:'completed',liters:1,aSeconds:1,bSeconds:1,startedAt:new Date().toISOString(),finishedAt:new Date(Date.now()-61000).toISOString()}});},
  startPh:async(id,dto,user,automatic)=>{assert.equal(automatic,true);calls.push([dto.channel,dto]);await devices.update(id,{lastPhDose:{...dto,status:'completed',seconds:1,startedAt:new Date().toISOString(),finishedAt:new Date(Date.now()-61000).toISOString()}});},
  stop:async()=>{},stopPh:async()=>{},
 };
 const service=new AutomaticNutrientsService(devices,readings,nutrients,{circulationRunning:async()=>true});
 const latest=()=>devices.findOneByOrFail({id:d.id});
 const sample=async(tds,ph,age=0,source='http')=>readings.save({deviceId:d.id,tds,ph,source,createdAt:new Date(Date.now()-age)});
 try{
  await service.save(d.id,config);await sample(700,6);await service.tick();assert.equal(calls.length,1);assert.equal(calls[0][0],'ppm');
  await service.tick();assert.equal(calls.length,1,'cached reading cannot dose twice');
  await sample(700,6);await service.tick();assert.equal(calls.length,2);
  await sample(700,6);await service.tick();assert.equal((await latest()).automaticNutrients.enabled,true,'cycle limit retains farmer mode');assert.equal((await latest()).automaticState.requiresReview,true);const limitCount=calls.length;await service.tick();assert.equal(calls.length,limitCount);
  await service.save(d.id,config);await sample(800,5.5);await service.tick();assert.equal(calls.at(-1)[0],'phUp');
  await service.save(d.id,config);await sample(800,6.5);await service.tick();assert.equal(calls.at(-1)[0],'phDown');
  await service.save(d.id,config);await sample(810,6.01);const before=calls.length;await service.tick();assert.equal(calls.length,before);assert.match((await latest()).automaticState.message,/stabil/);
  await sample(900,6);await service.tick();assert.equal(calls.length,before);assert.match((await latest()).automaticState.message,/pengenceran/);
  await service.save(d.id,config);await sample(700,6,130000);await service.tick();assert.equal((await latest()).automaticNutrients.enabled,true,'stale reading retains mode');assert.equal((await latest()).automaticState.paused,true);assert.equal((await latest()).automaticState.requiresReview,false);
  await service.save(d.id,config);await sample(700,null);await service.tick();assert.equal((await latest()).automaticNutrients.enabled,true);assert.equal((await latest()).automaticState.paused,true);
  const plantedOn=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  await service.save(d.id,{...config,plantedOn,fromDay:65,toDay:1,stages:[{fromDay:1,toDay:7,targetPpm:600,targetPh:6}]});
  await sample(700,6);await service.tick();assert.equal(calls.length,before+1,'legacy HST stages do not override base targets');
  assert.equal(service.status(await latest()).hst,null);
  assert.deepEqual((await latest()).automaticNutrients.stages,[]);
  await service.save(d.id,{...config,enabled:false});await sample(500,5);
  const stoppedCount=calls.length;await service.tick();assert.equal(calls.length,stoppedCount);
  const oldFetch=global.fetch,oldBase=process.env.HA_BASE_URL,oldToken=process.env.HA_TOKEN;
  process.env.HA_BASE_URL='http://ha.invalid';process.env.HA_TOKEN='test';
  try {
    await devices.update(d.id,{haEntities:{tds:'sensor.ppm',ph:'sensor.ph'}});
    await service.save(d.id,config);await sample(700,6,600000,'ha');
    let reported=new Date().toISOString();
    global.fetch=async()=>Response.json([{entity_id:'sensor.ppm',state:'700',last_reported:reported,last_updated:reported},{entity_id:'sensor.ph',state:'6',last_reported:reported,last_updated:reported}]);
    const count=calls.length;
    await service.tick();assert.equal(calls.length,count+1,'fresh physical HA report works even if cached DB row is old');
    await service.tick();assert.equal(calls.length,count+1,'identical physical report never repeats dose');
    reported=new Date(Date.now()-130000).toISOString();
    await service.tick();assert.equal((await latest()).automaticNutrients.enabled,true,'stale physical report waits without changing mode');assert.equal((await latest()).automaticState.paused,true);
  } finally {global.fetch=oldFetch;oldBase===undefined?delete process.env.HA_BASE_URL:process.env.HA_BASE_URL=oldBase;oldToken===undefined?delete process.env.HA_TOKEN:process.env.HA_TOKEN=oldToken;}
  await sample(500,6);
  await service.save(d.id,config);nutrients.start=async()=>{throw new Error('failed');};await sample(500,6);await service.tick();assert.equal((await latest()).automaticNutrients.enabled,true);assert.equal((await latest()).automaticState.requiresReview,true);
  await service.save(d.id,config);await service.onModuleInit();assert.equal((await latest()).automaticNutrients.enabled,true,'restart preserves farmer mode');service.onModuleDestroy();
 } finally {service.onModuleDestroy();await db.destroy();}
});

test('min-max midpoints drive repeated PPM and pH feedback, legacy HST independence and history',async()=>{
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device),readings=db.getRepository(SensorReading);
 const owner=await db.getRepository(User).save({name:'Test',email:'range@test.invalid',passwordHash:'unused',role:'user'});
 const d=await devices.save({name:'Range GH',apiKey:'range-test',ownerId:owner.id,relayLabels:[]});
 const calls=[];
 const nutrients={plan:()=>({ready:true,issues:[],calibrationKey:'ab'}),phPlan:()=>({ready:true,seconds:1,issues:[],calibrationKey:'ph'}),stop:async()=>{},stopPh:async()=>{},
 start:async(id,dto)=>{calls.push('ppm');await devices.update(id,{lastMix:{requestId:dto.requestId,status:'completed',liters:1,aSeconds:1,bSeconds:1,startedAt:new Date().toISOString(),finishedAt:new Date(Date.now()-61000).toISOString()}});},
 startPh:async(id,dto)=>{calls.push(dto.channel);await devices.update(id,{lastPhDose:{...dto,status:'completed',seconds:1,startedAt:new Date().toISOString(),finishedAt:new Date(Date.now()-61000).toISOString()}});}};
 const service=new AutomaticNutrientsService(devices,readings,nutrients,{circulationRunning:async()=>true});
 const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
 const c={...config,ppmMin:800,ppmMax:1000,phMin:5.8,phMax:6.5,plantedOn:today,fromDay:0,toDay:65,maxCycles:10};
 const sample=async(tds,ph)=>readings.save({deviceId:d.id,tds,ph,source:'http',createdAt:new Date()});
 try {
  await service.save(d.id,c);await sample(800,6.15);await service.tick();assert.deepEqual(calls,['ppm'],'minimum still needs correction toward midpoint');
  await sample(850,6.15);await service.tick();assert.deepEqual(calls,['ppm','ppm'],'inside range continues toward midpoint');
  await service.tick();assert.equal(calls.length,2,'cached feedback cannot trigger another dose');
  await sample(900,6.15);await service.tick();assert.equal(calls.length,2,'midpoint stops before maximum');
  await sample(1000,6.15);await service.tick();assert.equal(calls.length,2,'high PPM never adds concentrate');
  await sample(900,5.8);await service.tick();assert.equal(calls.at(-1),'phUp','pH at minimum still corrected');
  await sample(900,6.0);await service.tick();assert.equal(calls.at(-1),'phUp','pH continues inside range toward midpoint');
  const atCenter=calls.length;
  await sample(900,6.15);await service.tick();assert.equal(calls.length,atCenter,'pH midpoint stops');
  await sample(900,6.18);await service.tick();assert.equal(calls.length,atCenter,'small central band prevents pump chatter');
  await sample(900,6.5);await service.tick();assert.equal(calls.at(-1),'phDown');
  await sample(900,6.3);await service.tick();assert.equal(calls.at(-1),'phDown','down continues toward midpoint');
  await sample(900,6.15);await service.tick();assert.equal(calls.length,atCenter+2);
  await assert.rejects(service.save(d.id,{...c,ppmMin:1000,ppmMax:800}));
  await assert.rejects(service.save(d.id,{...c,phMin:7,phMax:5}));

  let saved=await devices.findOneByOrFail({id:d.id});assert.equal(saved.nutrientSettingsHistory.length,1);assert.equal(saved.nutrientSettingsHistory[0].config.ppmMin,800);
  // Persisted legacy HST dates must not expire automatic mixing.
  const oldDay=new Date(Date.now()+8*3600000-66*86400000).toISOString().slice(0,10);
  await devices.update(d.id,{automaticNutrients:{...c,plantedOn:oldDay}});
  await service.tick();saved=await devices.findOneByOrFail({id:d.id});assert.equal(saved.automaticNutrients.enabled,true);assert.equal(service.status(saved).targets.ppmMin,800);
 }finally{service.onModuleDestroy();await db.destroy();}
});


test('real automatic dosing runs timed A/B and pH pulses without recipe or calibration', async () => {
 const {NutrientsService}=require('../dist/devices/nutrients.service');
 const {RelayCommand}=require('../dist/devices/relay-command.entity');
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device),readings=db.getRepository(SensorReading);
 const owner=await db.getRepository(User).save({name:'Test',email:'pulse@test.invalid',passwordHash:'unused',role:'user'});
 const d=await devices.save({name:'No calibration',ownerId:owner.id,apiKey:'pulse',relayLabels:[],
   haRelays:{relay1:'switch.a',relay2:'switch.b',relay3:'switch.up',relay4:'switch.down'}});
 const dispatched=[];
 const relay={
   reserveMix:()=>Symbol(), releaseMix:()=>{}, mixCancelled:()=>false, cancelMix:async()=>{},
   status:async()=>[1,2,3,4].map(relay=>({relay,entityId:'switch.'+relay,state:'off'})),
   execute:async(command)=>{dispatched.push({relay:command.relay,durationMs:command.durationMs});},
 };
 const nutrients=new NutrientsService(devices,db.getRepository(RelayCommand),relay);
 const service=new AutomaticNutrientsService(devices,readings,nutrients,{circulationRunning:async()=>true});
 const sample=(tds,ph)=>readings.save({deviceId:d.id,tds,ph,source:'http',createdAt:new Date()});
 const finished=async(field)=>{
   for(let i=0;i<100;i++) {
     const value=(await devices.findOneByOrFail({id:d.id}))[field];
     if(value?.status==='completed') return value;
     await new Promise(resolve=>setImmediate(resolve));
   }
   assert.fail('Timed dose did not complete');
 };
 try {
   await service.save(d.id,{...config,plantedOn:'2000-01-01',fromDay:0,toDay:1});
   await sample(700,6);await service.tick();
   const mix=await finished('lastMix');
   assert.deepEqual([...dispatched].sort((a,b)=>a.relay-b.relay),[{relay:1,durationMs:1000},{relay:2,durationMs:1000}]);
   assert.equal(mix.aMl,undefined);assert.equal(mix.bMl,undefined);assert.equal(mix.liters,undefined);
   assert.equal(mix.recipe,null);
   await devices.update(d.id,{lastMix:{...mix,finishedAt:new Date(Date.now()-61000).toISOString()}});
   await sample(800,5.5);await service.tick();
   const ph=await finished('lastPhDose');
   assert.deepEqual(dispatched.at(-1),{relay:3,durationMs:1000});assert.equal(ph.ml,undefined);
   assert.equal((await devices.findOneByOrFail({id:d.id})).dosingPumps,null,'no invented calibration is persisted');
   await service.save(d.id,{...config,abRunSeconds:5});
   await sample(700,6);await service.tick();
   const longer=await finished('lastMix');
   assert.equal(longer.aSeconds,5);assert.equal(longer.bSeconds,5);
   assert.deepEqual(dispatched.slice(-2).sort((a,b)=>a.relay-b.relay),[{relay:1,durationMs:5000},{relay:2,durationMs:5000}]);
   await service.save(d.id,config);
   assert.equal((await devices.findOneByOrFail({id:d.id})).automaticNutrients.abRunSeconds,5,'older clients preserve configured A/B duration');
   await assert.rejects(service.save(d.id,{...config,abRunSeconds:0}),/1 sampai 60/);
   await nutrients.stop(d.id,true);await nutrients.stopPh(d.id,true);
   assert.equal((await devices.findOneByOrFail({id:d.id})).automaticNutrients.enabled,true,'internal pauses retain the farmer preference');
   await service.save(d.id,{...config,enabled:false});
   const count=dispatched.length;await sample(500,5);await service.tick();assert.equal(dispatched.length,count);
 } finally {service.onModuleDestroy();await nutrients.onModuleDestroy();await db.destroy();}
});

test('transient sensor and circulation waits recover without toggling automatic off',async()=>{
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device),readings=db.getRepository(SensorReading);
 const owner=await db.getRepository(User).save({name:'Test',email:'auto-recover@test.invalid',passwordHash:'unused',role:'user'});
 const d=await devices.save({name:'GH',ownerId:owner.id,apiKey:'recover',relayLabels:[]});
 let circulation=false,doses=0;
 const nutrients={stop:async()=>{},stopPh:async()=>{},start:async(id,dto)=>{
   doses++;await devices.update(id,{lastMix:{requestId:dto.requestId,status:'completed',liters:0,aSeconds:1,bSeconds:1,startedAt:new Date().toISOString(),finishedAt:new Date(Date.now()-61000).toISOString()}});
 }};
 const service=new AutomaticNutrientsService(devices,readings,nutrients,{circulationRunning:async()=>circulation});
 const latest=()=>devices.findOneByOrFail({id:d.id});
 const sample=(age=0)=>readings.save({deviceId:d.id,tds:700,ph:6,source:'http',createdAt:new Date(Date.now()-age)});
 try {
   await service.save(d.id,config);await sample();await service.tick();
   assert.equal((await latest()).automaticNutrients.enabled,true);assert.equal((await latest()).automaticState.paused,true);assert.equal(doses,0);
   circulation=true;await sample(130000);await service.tick();
   assert.equal((await latest()).automaticState.requiresReview,false);assert.equal(doses,0);
   await sample();await service.tick();assert.equal(doses,1);assert.equal((await latest()).automaticNutrients.enabled,true);
   circulation=false;await service.tick();assert.equal((await latest()).automaticState.paused,true);
   circulation=true;await sample();await service.tick();assert.equal(doses,2,'safe fresh feedback resumes without saving again');
   await sample();await service.tick();assert.equal((await latest()).automaticState.requiresReview,true);assert.equal((await latest()).automaticNutrients.enabled,true);
   await sample();await service.tick();assert.equal(doses,2,'review gate prevents automatic repeat after cycle limit');
 }finally{service.onModuleDestroy();await db.destroy();}
});
