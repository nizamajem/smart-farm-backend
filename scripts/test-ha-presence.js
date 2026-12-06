const test=require('node:test');
const assert=require('node:assert/strict');
const {DataSource}=require('typeorm');
const {databaseOptions}=require('../dist/database.config');
const {Device}=require('../dist/devices/device.entity');
const {User}=require('../dist/users/user.entity');
const {SensorReading}=require('../dist/devices/sensor-reading.entity');
const {RelayCommand}=require('../dist/devices/relay-command.entity');
const {DevicesService}=require('../dist/devices/devices.service');
const {HomeAssistantService}=require('../dist/home-assistant/home-assistant.service');
const {defaultAccessories}=require('../dist/devices/panel-accessories');

test('HA presence stays online for unchanged sensors and control-only soil panels; outages are not hidden',async()=>{
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 const devices=db.getRepository(Device),readings=db.getRepository(SensorReading),commands=db.getRepository(RelayCommand);
 const owner=await db.getRepository(User).save({name:'Test',email:'presence@test.invalid',passwordHash:'unused',role:'user'});
 const old=new Date(Date.now()-3600000);
 const d=await devices.save({name:'HA panel',apiKey:'presence',ownerId:owner.id,relayLabels:[],lastSeenAt:old,haEntities:{temperature:'sensor.air'}});
 const mapping=defaultAccessories();mapping.plugs[0].entity='switch.irrigation';
 const soil=await devices.save({name:'Soil',apiKey:'soil-presence',ownerId:owner.id,relayLabels:[],lastSeenAt:old,growingMedium:'soil',accessories:mapping});
 const service=new HomeAssistantService(devices,readings,{getBool:async()=>true});
 const access=new DevicesService(devices,readings,commands,{},{},{});
 const user={sub:owner.id,role:'user'};
 let unavailable=false,failed=false,calls=0;
 service.states=async()=>{
   calls++;
   if(failed)throw new Error('HA offline');
   return [{entity_id:'sensor.air',state:unavailable?'unavailable':'27',attributes:{},last_updated:old.toISOString()},
     {entity_id:'switch.irrigation',state:unavailable?'unavailable':'off',attributes:{},last_updated:old.toISOString()}];
 };
 try {
   assert.equal((await access.findOneFor(user,d.id)).online,false);
   const result=await service.sync();assert.equal(result.connected,2);
   assert.equal((await access.findOneFor(user,d.id)).online,true,'unchanged physical report is not a disconnection');
   assert.equal((await access.findOneFor(user,soil.id)).online,true,'soil controls do not require a nutrient sensor');
   await devices.update(d.id,{lastSeenAt:old});
   await service.sync();assert.equal((await access.findOneFor(user,d.id)).online,true,'background sync refreshes presence without manual refresh');
   assert.equal((await service.syncDevice(await devices.findOneByOrFail({id:soil.id})) ).connected,1);
   assert.ok(service.intervalSec<=60,'presence polling occurs before the 2-minute offline window');
   await devices.update(d.id,{lastSeenAt:old});failed=true;
   await assert.rejects(service.sync());assert.equal((await access.findOneFor(user,d.id)).online,false);
   failed=false;unavailable=true;await service.sync();assert.equal((await access.findOneFor(user,d.id)).online,false);
   Object.defineProperty(service,'configured',{value:true});unavailable=false;
   const before=calls;service.onModuleInit();
   for(let i=0;i<30 && !(await access.findOneFor(user,d.id)).online;i++)await new Promise(resolve=>setImmediate(resolve));
   assert.ok(calls>before,'startup synchronizes immediately');
   assert.equal((await access.findOneFor(user,d.id)).online,true);
 }finally{service.onModuleDestroy();await db.destroy();}
});
