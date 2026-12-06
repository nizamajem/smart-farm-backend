const test=require('node:test');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const {databaseOptions}=require('../dist/database.config');
const {Device}=require('../dist/devices/device.entity');
const {SensorReading}=require('../dist/devices/sensor-reading.entity');
const {User}=require('../dist/users/user.entity');
const {AutomaticNutrientsService}=require('../dist/devices/automatic-nutrients.service');
const {PanelAccessoriesService}=require('../dist/devices/panel-accessories.service');
const {defaultAccessories}=require('../dist/devices/panel-accessories');

test('configuration saves freely; circulation is checked before every dose, while dosing and settling',async()=>{
  const originalFetch=global.fetch, oldBase=process.env.HA_BASE_URL, oldToken=process.env.HA_TOKEN;
  process.env.HA_BASE_URL='http://ha.invalid';process.env.HA_TOKEN='test';
  let state='off', fail=false, offAfterRead=false;
  global.fetch=async(url,init)=>{
    assert.notEqual(init.method,'POST','test never operates hardware');
    if(fail)throw new Error('offline');
    const result=Response.json([{entity_id:'switch.main',state:'on'},{entity_id:'switch.circulation',state}]);
    if(offAfterRead){state='off';offAfterRead=false;}
    return result;
  };
  const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
  const devices=db.getRepository(Device),readings=db.getRepository(SensorReading);
  const owner=await db.getRepository(User).save({name:'Test',email:'circulation@test.invalid',passwordHash:'unused',role:'user'});
  const config={enabled:true,ppmEnabled:true,phEnabled:true,ppmMin:800,ppmMax:1000,phMin:5.8,phMax:6.5,abDoseLiters:1,phDoseMl:1,settleSeconds:60,maxCycles:10};
  const mapping={...defaultAccessories(),plugs:[{name:'Utama',entity:'switch.main'},{name:'Sirkulasi',entity:'switch.circulation'}]};
  const d=await devices.save({name:'GH',ownerId:owner.id,apiKey:'circulation-test',relayLabels:[],accessories:mapping});
  const calls=[];
  const nutrients={plan:()=>({ready:true,issues:[],calibrationKey:'ab'}),phPlan:()=>({ready:true,issues:[],seconds:1,calibrationKey:'ph'}),
    start:async(id,dto)=>{calls.push('ab');await devices.update(id,{lastMix:{requestId:dto.requestId,status:'running',liters:1,aSeconds:1,bSeconds:1,startedAt:new Date().toISOString()}});},
    startPh:async(id,dto)=>{calls.push(dto.channel);await devices.update(id,{lastPhDose:{...dto,status:'running',seconds:1,startedAt:new Date().toISOString()}});},
    stop:async(id)=>{calls.push('stop-ab');const v=await devices.findOneByOrFail({id});if(v.lastMix)await devices.update(id,{lastMix:{...v.lastMix,status:'stopped',finishedAt:new Date().toISOString()}});},
    stopPh:async(id)=>{calls.push('stop-ph');const v=await devices.findOneByOrFail({id});if(v.lastPhDose)await devices.update(id,{lastPhDose:{...v.lastPhDose,status:'stopped',finishedAt:new Date().toISOString()}});},
  };
  const accessories=new PanelAccessoriesService(devices,{getBool:async()=>true});
  const automatic=new AutomaticNutrientsService(devices,readings,nutrients,accessories);
  const latest=()=>devices.findOneByOrFail({id:d.id});
  const sample=(tds,ph)=>readings.save({deviceId:d.id,tds,ph,source:'http',createdAt:new Date()});
  try {
    for(const unavailable of ['off','unavailable','unknown']){
      state=unavailable;await automatic.save(d.id,config);await automatic.tick();
      assert.equal((await latest()).automaticNutrients.enabled,true);
      assert.match((await latest()).automaticState.message,/Sirkulasi/);
    }
    state='on';await devices.update(d.id,{accessories:defaultAccessories()});
    await automatic.save(d.id,config);await automatic.tick();
    assert.equal((await latest()).automaticNutrients.enabled,true);
    await devices.update(d.id,{accessories:mapping});
    await automatic.save(d.id,config);await sample(700,6.15);await automatic.tick();
    assert.equal(calls.at(-1),'ab');
    state='off';await automatic.tick();
    assert.equal(calls.at(-1),'stop-ab','OFF cancels active AB even with no new reading');
    assert.equal((await latest()).automaticNutrients.enabled,true);
    assert.match((await latest()).automaticState.message,/Sirkulasi/);
    assert.equal((await latest()).automaticState.requiresReview,true);
    const interruptedCount=calls.length;
    state='on';await automatic.tick();assert.equal(calls.length,interruptedCount,'interrupted dose is never retried blindly');assert.equal((await latest()).automaticNutrients.enabled,true,'farmer mode remains active while review blocks another dose');
    await automatic.save(d.id,config);await sample(900,5.7);await automatic.tick();assert.equal(calls.at(-1),'phUp');
    fail=true;await automatic.tick();assert.equal(calls.at(-1),'stop-ph','unconfirmed circulation cancels active pH');fail=false;
    await automatic.save(d.id,config);await sample(900,6.6);await automatic.tick();assert.equal(calls.at(-1),'phDown');
    const active=(await latest()).lastPhDose;
    await devices.update(d.id,{lastPhDose:{...active,status:'completed',finishedAt:new Date().toISOString()}});
    state='off';await automatic.tick();assert.equal((await latest()).automaticNutrients.enabled,true,'OFF during mixing wait pauses');
    state='on';await automatic.save(d.id,config);await sample(700,6.15);
    const before=calls.length;offAfterRead=true;await automatic.tick();
    assert.equal(calls.length,before,'second ON check prevents dispatch if pump turned off after evaluation started');
    assert.equal((await latest()).automaticNutrients.enabled,true);
    await automatic.save(d.id,{...config,enabled:false});
  } finally {
    automatic.onModuleDestroy();await db.destroy();global.fetch=originalFetch;
    oldBase===undefined?delete process.env.HA_BASE_URL:process.env.HA_BASE_URL=oldBase;
    oldToken===undefined?delete process.env.HA_TOKEN:process.env.HA_TOKEN=oldToken;
  }
});
