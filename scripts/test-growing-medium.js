const test=require('node:test');
const assert=require('node:assert/strict');
require('reflect-metadata');
const {Module,ValidationPipe}=require('@nestjs/common');
const {NestFactory}=require('@nestjs/core');
const {JwtService}=require('@nestjs/jwt');
const {DataSource}=require('typeorm');
const {databaseOptions}=require('../dist/database.config');
const {Device}=require('../dist/devices/device.entity');
const {User}=require('../dist/users/user.entity');
const {SensorReading}=require('../dist/devices/sensor-reading.entity');
const {RelayCommand}=require('../dist/devices/relay-command.entity');
const {DevicesService}=require('../dist/devices/devices.service');
const {DevicesController}=require('../dist/devices/devices.controller');
const {PanelAccessoriesService}=require('../dist/devices/panel-accessories.service');
const {AutomaticNutrientsService}=require('../dist/devices/automatic-nutrients.service');
const {NutrientsService}=require('../dist/devices/nutrients.service');
const {HaRelayService}=require('../dist/home-assistant/ha-relay.service');

test('admin marks soil panels; nutrients are stopped and older clients cannot start dosing',async()=>{
 const db=new DataSource({...databaseOptions(),database:':memory:'});await db.initialize();await db.runMigrations();
 let app;
 const devices=db.getRepository(Device),readings=db.getRepository(SensorReading),commands=db.getRepository(RelayCommand);
 const owner=await db.getRepository(User).save({name:'Farmer',email:'soil@test.invalid',passwordHash:'unused',role:'user'});
 const d=await devices.save({name:'Greenhouse 3 Cabe',ownerId:owner.id,apiKey:'soil',relayLabels:[],
   haRelays:{relay1:'switch.a',relay2:'switch.b',relay3:'switch.up',relay4:'switch.down'},
   automaticNutrients:{enabled:true}});
 const other=await devices.save({name:'Greenhouse 1',ownerId:owner.id,apiKey:'hydro',relayLabels:[]});
 const stopped=[],events=[];
 const settings={getBool:async()=>true};
 const relay=new HaRelayService(devices,settings);
 const service=new DevicesService(devices,readings,commands,{action:async(...args)=>events.push(args)},{},
   {cancelMix:async(device,kind)=>stopped.push([device.id,kind||'mix'])});
 const accessories=new PanelAccessoriesService(devices,settings);
 const nutrients=new NutrientsService(devices,commands,relay);
 const automatic=new AutomaticNutrientsService(devices,readings,nutrients,accessories);
 try {
   class TestModule {}
   Module({controllers:[DevicesController],providers:[
     {provide:DevicesService,useValue:service},{provide:PanelAccessoriesService,useValue:accessories},
     {provide:JwtService,useValue:{verifyAsync:async(token)=>({sub:owner.id,role:token==='admin'?'admin':'user'})}},
   ]})(TestModule);
   app=await NestFactory.create(TestModule,{logger:false,abortOnError:false});
   app.useGlobalPipes(new ValidationPipe({whitelist:true,transform:true}));await app.listen(0,'127.0.0.1');
   const base=await app.getUrl();
   const mark=(token,medium)=>fetch(`${base}/devices/${d.id}/growing-medium`,{method:'PATCH',
     headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({growingMedium:medium})});
   assert.equal((await mark('owner','soil')).status,403);
   assert.equal((await mark('admin','invalid')).status,400);
   const changed=await mark('admin','soil');assert.equal(changed.status,200);
   const result=await changed.json();assert.equal(result.growingMedium,'soil');
   assert.equal(result.automaticNutrients.enabled,false);
   assert.deepEqual(stopped,[[d.id,'mix'],[d.id,'ph']]);
   assert.equal((await devices.findOneByOrFail({id:other.id})).growingMedium,'hydroponic');
   assert.equal(events.length,1);
   await assert.rejects(service.setGrowingMedium({sub:owner.id,role:'user'},d.id,'soil'),/admin/);
   await assert.rejects(automatic.save(d.id,{enabled:true}),/Media tanah/);
   await assert.rejects(nutrients.start(d.id,{liters:1,newWater:true,requestId:'soil-ab-test',calibrationKey:''},owner.id),/Media tanah/);
   await assert.rejects(nutrients.startPh(d.id,{channel:'phUp',ml:1,requestId:'soil-ph-test',calibrationKey:''},owner.id),/Media tanah/);
   await assert.rejects(relay.manualSwitch(d.id,1,'ON'),/Media tanah/);
   await assert.rejects(service.queueCommand({sub:owner.id,role:'user'},d.id,{relay:1,action:'ON'}),/Media tanah/);
   const soil=await devices.findOneByOrFail({id:d.id});
   for(const key of ['plug2','curtain']) await assert.rejects(accessories.command(soil,{key,action:'ON'}),/Media tanah/);
   const {defaultAccessories}=require('../dist/devices/panel-accessories');
   soil.accessories=defaultAccessories();
   soil.accessories.plugs[0].entity='switch.irrigation';
   soil.accessories.valve.entity='switch.fill';
   const states=new Map([['switch.irrigation','off'],['switch.fill','off']]);
   accessories.request=async(path,body)=>{
     if(body) states.set(body.entity_id,path.endsWith('turn_on')?'on':'off');
     return [...states].map(([entity_id,state])=>({entity_id,state,attributes:{}}));
   };
   assert.equal((await accessories.command(soil,{key:'plug1',action:'ON'})).plugs[0].state,'on');
   const filling=await accessories.command(soil,{key:'valve',action:'ON'});
   assert.equal(filling.valve.state,'on');assert.equal(filling.growingMedium,'soil');
   const {AutomaticBlowerService}=require('../dist/devices/automatic-blower.service');
   const blower=new AutomaticBlowerService(devices,readings,relay);
   assert.equal((await blower.save(d.id,{enabled:true,onTemperature:30,offTemperature:28})).config.enabled,true);
   assert.equal(await commands.count(),0,'blocked operations never dispatch commands');
   await devices.update(d.id,{automaticNutrients:{enabled:true}});
   await automatic.tick();assert.equal((await devices.findOneByOrFail({id:d.id})).automaticNutrients.enabled,false);
   assert.equal((await mark('admin','hydroponic')).status,200);
   assert.equal((await devices.findOneByOrFail({id:d.id})).automaticNutrients.enabled,false,'changing back does not start dosing');
 } finally {automatic.onModuleDestroy();await nutrients.onModuleDestroy();if(app)await app.close();await db.destroy();}
});
