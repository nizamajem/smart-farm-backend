const test=require('node:test');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const {databaseOptions}=require('../dist/database.config');
const {Device}=require('../dist/devices/device.entity');
const {User}=require('../dist/users/user.entity');
const {HaRelayService}=require('../dist/home-assistant/ha-relay.service');

// Relay fisik melaporkan state baru ke HA dengan jeda. Manual ON/OFF harus
// menunggu konfirmasi, bukan langsung gagal 409 karena state masih lama.
test('manual A+B and pH ON/OFF wait for delayed HA state instead of failing 409',async()=>{
 const oldFetch=global.fetch,oldBase=process.env.HA_BASE_URL,oldToken=process.env.HA_TOKEN;
 process.env.HA_BASE_URL='http://ha.invalid';process.env.HA_TOKEN='test';
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device);
 const owner=await db.getRepository(User).save({name:'Farmer',email:'delay@test.invalid',passwordHash:'unused',role:'user'});
 const mapping={relay1:'switch.a',relay2:'switch.b',relay3:'switch.up',relay4:'switch.down'};
 const d=await devices.save({name:'GH',ownerId:owner.id,apiKey:'delay',relayLabels:[],haRelays:mapping});
 const states=new Map(Object.values(mapping).map(id=>[id,'off']));
 const dead=new Set();
 const timers=[];
 global.fetch=async(url,init={})=>{
   const path=new URL(url).pathname;
   if(init.method==='POST') {
     const id=JSON.parse(init.body).entity_id,on=path.endsWith('turn_on');
     if(!dead.has(id))timers.push(setTimeout(()=>states.set(id,on?'on':'off'),800));
     return Response.json([]);
   }
   const sample=id=>({entity_id:id,state:states.get(id),attributes:{}});
   return Response.json(path==='/api/states'?[...states.keys()].map(sample):sample(decodeURIComponent(path.split('/').at(-1))));
 };
 const relays=new HaRelayService(devices,{getBool:async()=>true});
 try {
   const ab=await relays.manualSwitch(d.id,1,'ON');
   assert.equal(ab.find(s=>s.relay===1).state,'on');
   assert.equal(ab.find(s=>s.relay===2).state,'on');
   // Switching to pH must wait for A/B to report OFF, then for pH Up ON.
   const up=await relays.manualSwitch(d.id,3,'ON');
   assert.equal(up.find(s=>s.relay===3).state,'on');
   assert.equal(states.get('switch.a'),'off');assert.equal(states.get('switch.b'),'off');
   const off=await relays.manualSwitch(d.id,3,'OFF');
   assert.equal(off.find(s=>s.relay===3).state,'off');
   // A relay that never responds is still rejected and switched back OFF.
   dead.add('switch.down');
   await assert.rejects(relays.manualSwitch(d.id,4,'ON'),/belum terkonfirmasi menyala/);
 } finally {
   timers.forEach(clearTimeout);
   global.fetch=oldFetch;process.env.HA_BASE_URL=oldBase;process.env.HA_TOKEN=oldToken;
   await relays.onModuleDestroy?.();await db.destroy();
 }
});
