const test=require('node:test');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const {databaseOptions}=require('../dist/database.config');
const {Device}=require('../dist/devices/device.entity');
const {User}=require('../dist/users/user.entity');
const {RelayCommand}=require('../dist/devices/relay-command.entity');
const {HaRelayService}=require('../dist/home-assistant/ha-relay.service');
const {NutrientsService}=require('../dist/devices/nutrients.service');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('manual pH requires automation OFF; OFF overrides an in-flight manual ON',async()=>{
 const oldFetch=global.fetch,oldBase=process.env.HA_BASE_URL,oldToken=process.env.HA_TOKEN;
 process.env.HA_BASE_URL='http://ha.invalid';process.env.HA_TOKEN='test';
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device),commands=db.getRepository(RelayCommand);
 const owner=await db.getRepository(User).save({name:'Farmer',email:'takeover@test.invalid',passwordHash:'unused',role:'user'});
 const mapping={relay1:'switch.a',relay2:'switch.b',relay3:'switch.up',relay4:'switch.down'};
 const d=await devices.save({name:'GH',ownerId:owner.id,apiKey:'takeover',relayLabels:[],haRelays:mapping,
   automaticNutrients:{enabled:true,abRunSeconds:60}});
 const states=new Map(Object.values(mapping).map(id=>[id,'off'])),calls=[];
 let holdOn=false,entered=false,releaseOn;
 const blocked=new Promise(resolve=>{releaseOn=resolve;});
 global.fetch=async(url,init={})=>{
   const path=new URL(url).pathname;
   if(init.method==='POST') {
     const id=JSON.parse(init.body).entity_id,on=path.endsWith('turn_on');calls.push({id,on});
     if(holdOn&&id==='switch.up'&&on){entered=true;await blocked;}
     states.set(id,on?'on':'off');return Response.json([]);
   }
   const sample=id=>({entity_id:id,state:states.get(id),attributes:{}});
   return Response.json(path==='/api/states'?[...states.keys()].map(sample):sample(decodeURIComponent(path.split('/').at(-1))));
 };
 const relays=new HaRelayService(devices,{getBool:async()=>true});
 const nutrients=new NutrientsService(devices,commands,relays);
 try {
   await nutrients.start(d.id,{liters:1,newWater:false,mode:'correction',requestId:'auto-takeover',calibrationKey:''},owner.id,true);
   for(let i=0;i<100&&states.get('switch.b')!=='on';i++)await wait(5);
   assert.equal(states.get('switch.a'),'on');assert.equal(states.get('switch.b'),'on');
   const beforeBlocked=calls.length;
   await assert.rejects(relays.manualSwitch(d.id,3,'ON'),/Otomatis sedang berjalan/);
   await assert.rejects(relays.manualSwitch(d.id,3,'OFF'),/Otomatis sedang berjalan/);
   assert.equal(calls.length,beforeBlocked,'blocked manual ON must not mutate mode or pumps');
   assert.equal((await devices.findOneByOrFail({id:d.id})).automaticNutrients.enabled,true);
   await devices.update(d.id,{automaticNutrients:{enabled:false,abRunSeconds:60}});
   const status=await relays.manualSwitch(d.id,3,'ON');
   assert.equal(status.find(s=>s.relay===3).state,'on');
   assert.equal(states.get('switch.a'),'off');assert.equal(states.get('switch.b'),'off');
   let latest=await devices.findOneByOrFail({id:d.id});
   assert.equal(latest.automaticNutrients.enabled,false);
   assert.equal(latest.lastMix.status,'stopped');
   await wait(20);assert.equal(states.get('switch.up'),'on','old automatic cleanup must not turn the manual pump off');
   await relays.manualSwitch(d.id,4,'ON');
   assert.equal(states.get('switch.up'),'off');assert.equal(states.get('switch.down'),'on','opposite pH switches over without form or sensor checks');
   await relays.manualSwitch(d.id,4,'OFF');
   states.set('switch.up','unknown');await relays.manualSwitch(d.id,3,'ON');
   assert.equal(states.get('switch.up'),'on','cached unknown status is not a prerequisite for sending a manual request');
   await relays.manualSwitch(d.id,3,'OFF');
   holdOn=true;
   const turningOn=relays.manualSwitch(d.id,3,'ON');
   const onResult=turningOn.then(()=>null,error=>error);
   for(let i=0;i<100&&!entered;i++)await wait(5);
   assert.equal(entered,true);
   const before=calls.length;
   const turningOff=relays.manualSwitch(d.id,3,'OFF');
   for(let i=0;i<100&&!calls.slice(before).some(c=>c.id==='switch.up'&&!c.on);i++)await wait(5);
   assert.ok(calls.slice(before).some(c=>c.id==='switch.up'&&!c.on),'urgent OFF is sent while ON is still awaiting acknowledgement');
   releaseOn();await turningOff;
   assert.match((await onResult).message,/dibatalkan/);
   assert.equal(states.get('switch.up'),'off');
   assert.equal([...states.values()].some(s=>s==='on'),false);
   assert.equal((await devices.findOneByOrFail({id:d.id})).dosingPumps,null,'manual takeover does not need calibration');
 }finally{
   releaseOn();await nutrients.onModuleDestroy();await relays.onModuleDestroy();await db.destroy();global.fetch=oldFetch;
   oldBase===undefined?delete process.env.HA_BASE_URL:process.env.HA_BASE_URL=oldBase;
   oldToken===undefined?delete process.env.HA_TOKEN:process.env.HA_TOKEN=oldToken;
 }
});
