const test = require('node:test');
const assert = require('node:assert/strict');
const {DataSource} = require('typeorm');
const {databaseOptions} = require('../dist/database.config');
const {Device} = require('../dist/devices/device.entity');
const {User} = require('../dist/users/user.entity');
const {HaNutrientsService} = require('../dist/home-assistant/ha-nutrients.service');
const {HaRelayService} = require('../dist/home-assistant/ha-relay.service');
const {AutomaticNutrientsService} = require('../dist/devices/automatic-nutrients.service');
const {NutrientsService} = require('../dist/devices/nutrients.service');

test('HA owns nutrient parameters, bidirectional reads, guarded writes and manual takeover', async t => {
  const originalFetch = global.fetch;
  const oldBase = process.env.HA_BASE_URL, oldToken = process.env.HA_TOKEN;
  process.env.HA_BASE_URL = 'http://ha.invalid'; process.env.HA_TOKEN = 'test';
  const db = new DataSource({...databaseOptions(), database: ':memory:'});
  await db.initialize(); await db.runMigrations();
  const devices = db.getRepository(Device);
  const owner = await db.getRepository(User).save({name:'Farmer',email:'ha-nutrients@test.invalid',passwordHash:'unused',role:'user'});
  const create = name => devices.save({name,ownerId:owner.id,apiKey:name,relayLabels:[],haRelays:{relay1:'switch.a',relay2:'switch.b'}});
  let d = await create('GH1');
  const other = await create('GH2');
  const map = {enabled:'input_boolean.gh1_ab_mix_otomatis',targetPpm:'input_number.gh1_target_tds',targetPh:'input_number.gh1_ph',abRunSeconds:'input_number.gh1_durasi_dosis_ab',settleSeconds:'input_number.gh1_waktu_pengadukan_ab'};
  const states = new Map();
  const add = (id,state,attributes={}) => states.set(id,{entity_id:id,state:String(state),attributes});
  add(map.enabled,'off'); add(map.targetPpm,500,{min:100,max:2000,step:10});
  add(map.targetPh,6,{min:4,max:8,step:0.1}); add(map.abRunSeconds,10,{min:1,max:60,step:1});
  add(map.settleSeconds,180,{min:60,max:3600,step:1}); add('switch.a','off');add('switch.b','off');
  const calls = [];
  let failEntity, ignoreEntity, holdOn, enteredOn;
  let allowed = true;
  global.fetch = async (url, init={}) => {
    const path = new URL(url).pathname;
    if (init.method === 'POST') {
      const body = JSON.parse(init.body); calls.push({path,...body});
      if (body.entity_id === failEntity) return Response.json({}, {status:503});
      if (path.endsWith('/turn_on') && body.entity_id === map.enabled && holdOn) {enteredOn();await holdOn;}
      if (body.entity_id !== ignoreEntity) states.get(body.entity_id).state = path.endsWith('/set_value') ? String(body.value) : path.endsWith('/turn_on') ? 'on' : 'off';
      return Response.json([]);
    }
    return Response.json(path === '/api/states' ? [...states.values()] : states.get(decodeURIComponent(path.split('/').at(-1))));
  };
  const settings = {getBool:async()=>allowed};
  const ha = new HaNutrientsService(devices,settings);
  const automatic = new AutomaticNutrientsService(devices,{findOne:async()=>{throw Error('Local readings must not be used');}}, {}, {}, ha);
  const relays = new HaRelayService(devices, settings, ha);
  try {
    await t.test('migration stores explicit per-panel mapping without changing HA values', async()=>{
      d = await ha.saveMapping(d.id,map);
      assert.deepEqual(d.haNutrients,map); assert.equal(calls.length,0);
      assert.equal((await automatic.current(d)).config.targetPpm,500);
      await assert.rejects(ha.saveMapping(other.id,map),/greenhouse lain/);
      await assert.rejects(ha.saveMapping(d.id,{...map,ppmMin:'input_number.minimum',ppmMax:'input_number.maximum'}),/satu target/);
    });
    await t.test('HA edits and mode changes are read directly; no local automatic dosing',async()=>{
      states.get(map.targetPpm).state='700';states.get(map.enabled).state='on';
      await devices.update(d.id,{automaticNutrients:{enabled:true}});
      const live=await automatic.current(d);
      assert.equal(live.source,'home_assistant');assert.equal(live.config.targetPpm,700);assert.equal(live.config.enabled,true);
      await automatic.tick();assert.equal(calls.length,0);
      await devices.update(d.id,{automaticNutrients:{enabled:false}});
    });
    await t.test('GH1 Min Target TDS 520 writes the exact HA helper and HA ON remains ON',async()=>{
      states.get(map.targetPpm).state='500';states.get(map.enabled).state='on';calls.length=0;
      assert.equal((await automatic.current(d)).config.targetPpm,500);
      assert.equal((await automatic.mode(d)).config.enabled,true);
      const result=await automatic.save(d.id,{enabled:true,targetPpm:520});
      assert.equal(states.get('input_number.gh1_target_tds').state,'520');
      assert.equal(result.config.targetPpm,520);
      assert.equal(result.config.enabled,true);
      assert.deepEqual(calls,[{path:'/api/services/input_number/set_value',entity_id:'input_number.gh1_target_tds',value:520}]);
    });
    await t.test('numeric edits write only the requested helpers and preserve the HA mode',async()=>{
      calls.length=0;
      const result=await automatic.save(d.id,{enabled:true,targetPpm:800,targetPh:6.2,abRunSeconds:15,settleSeconds:240});
      assert.equal(result.config.targetPpm,800);assert.equal(result.config.targetPh,6.2);
      assert.equal(result.config.settleSeconds,240);assert.equal(result.config.enabled,true);
      assert.ok(calls.every(c=>c.path.endsWith('/set_value')));
      assert.deepEqual(calls.filter(c=>c.path.endsWith('/set_value')).map(c=>c.entity_id),[map.targetPpm,map.targetPh,map.abRunSeconds,map.settleSeconds]);
      assert.equal((await devices.findOneByOrFail({id:other.id})).haNutrients,null);
      assert.equal((await devices.findOneByOrFail({id:d.id})).automaticNutrients.enabled,false);
    });
    await t.test('invalid bounds, precision, unmapped fields and disabled integration send no mutations',async()=>{
      calls.length=0;
      await assert.rejects(ha.save(d,{enabled:true,targetPpm:2500}),/batas/);
      await assert.rejects(ha.save(d,{enabled:true,targetPpm:805}),/langkah/);
      await assert.rejects(ha.save(d,{enabled:true,ppmMin:700}),/belum dipetakan/);
      allowed=false;await assert.rejects(ha.save(d,{enabled:true,targetPpm:900}),/dimatikan/);allowed=true;
      assert.equal(calls.length,0);
    });
    await t.test('partial numeric failure never changes the independent HA mode',async()=>{
      calls.length=0;failEntity=map.abRunSeconds;
      await assert.rejects(ha.save(d,{enabled:true,targetPpm:900,abRunSeconds:20}));
      assert.equal(states.get(map.enabled).state,'on');assert.equal(states.get(map.targetPpm).state,'900');
      assert.ok(!calls.some(c=>c.path.endsWith('/turn_on')));failEntity=undefined;
      const result=await ha.status(d);assert.equal(result.config.targetPpm,900);assert.equal(result.config.enabled,true);
    });
    await t.test('unconfirmed values prevent ON; unavailable HA is not replaced by cached config',async()=>{
      ignoreEntity=map.targetPpm;
      await assert.rejects(ha.save(d,{enabled:true,targetPpm:1000}),/belum terkonfirmasi/);
      assert.equal(states.get(map.enabled).state,'on');ignoreEntity=undefined;
      states.get(map.targetPpm).state='unavailable';await assert.rejects(automatic.current(d),/belum tersedia/);
      states.get(map.targetPpm).state='900';
    });
    await t.test('mode-only edits preserve newly changed HA parameters',async()=>{
      states.get(map.settleSeconds).state='300';calls.length=0;
      await ha.save(d,{enabled:true});
      assert.equal(states.get(map.settleSeconds).state,'300');assert.ok(!calls.some(c=>c.path.endsWith('set_value')));
    });
    await t.test('mode OFF is sent even when integration is disabled and a numeric helper is unavailable',async()=>{
      states.get(map.enabled).state='on';states.get(map.targetPpm).state='unavailable';allowed=false;
      await assert.rejects(automatic.save(d.id,{enabled:false}),/belum tersedia/);
      assert.equal(states.get(map.enabled).state,'off','failed parameter read cannot prevent sending OFF');
      states.get(map.targetPpm).state='900';allowed=true;
    });
    await t.test('manual takeover disables HA; explicit HA ON has no pump precondition',async()=>{
      calls.length=0;
      await relays.manualSwitch(d.id,1,'ON');
      assert.equal(states.get(map.enabled).state,'off');assert.equal(states.get('switch.a').state,'on');assert.equal(states.get('switch.b').state,'on');
      assert.ok(calls[0].path.endsWith('/input_boolean/turn_off'));
      assert.equal((await automatic.setMode(d,true)).config.enabled,true);
      await relays.manualSwitch(d.id,1,'OFF');
    });
    await t.test('GH2 uses exactly the four supplied helpers and remains separate from GH1',async()=>{
      const gh2Map={enabled:'input_boolean.gh2_ab_mix_otomatis',targetPpm:'input_number.gh2_target_tds',abRunSeconds:'input_number.gh2_durasi_dosis_ab',settleSeconds:'input_number.gh2_waktu_pengadukan_ab'};
      for(const key of Object.keys(gh2Map)) {
        const source=states.get(map[key]);add(gh2Map[key],key==='enabled'?'off':source.state,source.attributes);
      }
      const gh2=await ha.saveMapping(other.id,gh2Map);
      const originalGh1=states.get(map.targetPpm).state;
      const result=await ha.save(gh2,{enabled:false,targetPpm:600,settleSeconds:180});
      assert.equal(result.config.targetPpm,600);assert.equal(result.config.phEnabled,false);
      assert.ok(!result.parameters.includes('targetPh'));
      assert.equal(states.get(map.targetPpm).state,originalGh1);
      await assert.rejects(ha.save(gh2,{enabled:false,targetPh:6.1}),/belum dipetakan/);
    });
    await t.test('OFF overrides a delayed ON even while the automatic service save lock is held',async()=>{
      let release;
      holdOn=new Promise(resolve=>{release=resolve;});
      const entered=new Promise(resolve=>{enteredOn=resolve;});
      const saving=automatic.save(d.id,{enabled:true});
      const outcome=saving.then(()=>null,error=>error);
      await entered;
      const off=await automatic.save(d.id,{enabled:false});
      assert.equal(off.config.enabled,false);
      release();
      assert.equal(await outcome,null);assert.equal(states.get(map.enabled).state,'off');holdOn=undefined;
    });
    await t.test('mode uses only the mapped boolean even with unavailable pumps and numeric helpers',async()=>{
      const saved=new Map([...states].map(([key,state])=>[key,state.state]));
      for(const [id,state] of states)if(id!==map.enabled)state.state='unavailable';
      allowed=false;calls.length=0;
      assert.equal((await automatic.setMode(d,true)).config.enabled,true);
      assert.equal((await automatic.mode(d)).config.enabled,true);
      assert.equal((await automatic.setMode(d,false)).config.enabled,false);
      assert.deepEqual(calls.map(c=>c.entity_id),[map.enabled,map.enabled]);
      for(const [key,state]of saved)states.get(key).state=state;
      allowed=true;
    });
    await t.test('pH has its own mode and min/max helpers, with no AB writes',async()=>{
      states.get(map.enabled).state='off';
      const phMap={...map,targetPh:'',phEnabled:'input_boolean.gh1_ph_otomatis',
        phMin:'input_number.gh1_ph_minimum',phMax:'input_number.gh1_ph_maksimum',
        phRunSeconds:'input_number.gh1_durasi_dosis_ph',phSettleSeconds:'input_number.gh1_waktu_pengadukan_ph'};
      add(phMap.phEnabled,'off');add(phMap.phMin,5.5,{min:0,max:14,step:.1});
      add(phMap.phMax,6.5,{min:0,max:14,step:.1});
      add(phMap.phRunSeconds,20,{min:1,max:60,step:1,unit_of_measurement:'s'});
      add(phMap.phSettleSeconds,180,{min:1,max:3600,step:1,unit_of_measurement:'s'});
      await assert.rejects(ha.saveMapping(d.id,{...phMap,phMax:''}),/minimum dan maksimum/);
      await assert.rejects(ha.saveMapping(d.id,{...phMap,phEnabled:map.enabled}),/berbeda/);
      d=await ha.saveMapping(d.id,phMap);
      calls.length=0;
      assert.equal((await ha.phStatus(d)).settings.phMin,5.5);
      await ha.setMode(d,true,'ph');
      assert.equal(states.get(map.enabled).state,'off');
      assert.equal((await ha.phStatus(d)).enabled,true);
      const before=calls.length;
      await assert.rejects(ha.savePh(d,{phMin:7,phMax:6}),/minimum/);
      await assert.rejects(ha.savePh(d,{phMin:5.55}),/langkah/);
      await assert.rejects(ha.savePh(d,{targetPh:6}),/minimum dan maksimum/);
      assert.equal(calls.length,before);
      // AB helpers can be unavailable while independent pH settings still work.
      const ppm=states.get(map.targetPpm).state;states.get(map.targetPpm).state='unavailable';
      const result=await ha.savePh(d,{phMin:5.8,phMax:6.8,upSeconds:15,downSeconds:15,settleSeconds:240});
      assert.equal(result.enabled,true);assert.equal(result.settings.phMin,5.8);
      assert.equal(states.get(map.enabled).state,'off');
      assert.deepEqual(calls.map(c=>c.entity_id),[phMap.phEnabled,phMap.phMin,phMap.phMax,phMap.phRunSeconds,phMap.phSettleSeconds]);
      states.get(phMap.phMin).state='unavailable';
      assert.equal((await ha.setMode(d,false,'ph')).config.enabled,false);
      states.get(phMap.phMin).state='5.8';states.get(map.targetPpm).state=ppm;
      await ha.setMode(d,true,'ph');
      await assert.rejects(ha.saveMapping(d.id,{enabled:''}),/Matikan otomatis pH/);
      await relays.manualSwitch(d.id,1,'ON');
      assert.equal(states.get(phMap.phEnabled).state,'off','manual takeover also disables pH');
      await relays.manualSwitch(d.id,1,'OFF');
      add('switch.ph_up','off');add('switch.ph_down','off');
      await devices.update(d.id,{haRelays:{...d.haRelays,relay3:'switch.ph_up',relay4:'switch.ph_down'}});
      d=await devices.findOneByOrFail({id:d.id});
      states.get(phMap.phRunSeconds).state='1';
      for (const [relay,entity] of [[3,'switch.ph_up'],[4,'switch.ph_down']]) {
        await ha.setMode(d,true,'ph');
        calls.length=0;
        await assert.rejects(relays.manualSwitch(d.id,relay,'ON'),/Otomatis sedang berjalan/);
        await assert.rejects(relays.manualSwitch(d.id,relay,'OFF'),/Otomatis sedang berjalan/);
        assert.equal(calls.length,0,'manual pH does not disable automatic mode');
        assert.equal(states.get(phMap.phEnabled).state,'on');
        await ha.setMode(d,false,'ph');
        await ha.setMode(d,true);
        calls.length=0;
        await assert.rejects(relays.manualSwitch(d.id,relay,'ON'),/Otomatis sedang berjalan/);
        assert.equal(calls.length,0,'AB automatic mode also blocks pH ON');
        await ha.setMode(d,false);
        calls.length=0;
        const live=await relays.manualSwitch(d.id,relay,'ON');
        assert.equal(live.find(s=>s.relay===relay).state,'on');
        assert.equal(states.get(phMap.phEnabled).state,'off');
        assert.equal(states.get(map.enabled).state,'off');
        const onIndex=calls.findIndex(c=>c.entity_id===entity&&c.path.endsWith('/turn_on'));
        assert.ok(onIndex>=0);
        assert.ok(!calls.some(c=>c.entity_id===phMap.phEnabled||c.entity_id===map.enabled),'manual ON leaves both mode helpers untouched');
        const count=calls.length;
        await new Promise(resolve=>setTimeout(resolve,1100));
        const status=await relays.status(d);
        assert.equal(status.find(s=>s.relay===relay).state,'on','manual pH ignores the 1-second automatic dose duration');
        assert.equal(calls.length,count,'manual ON does not schedule any subsequent OFF');
        await relays.manualSwitch(d.id,relay,'OFF');
        assert.equal(states.get(entity).state,'off');
      }
      await ha.setMode(d,true,'ph');
      failEntity=map.enabled;
      await assert.rejects(ha.disable(d));
      assert.equal(states.get(phMap.phEnabled).state,'off','pH OFF is attempted even when AB OFF fails');
      failEntity=undefined;
    });
    await t.test('mapping changes require OFF and do not enable the local scheduler',async()=>{
      const nutrients=new NutrientsService(devices,{},relays,ha);
      states.get(map.enabled).state='on';states.get('switch.a').state='on';states.get('switch.b').state='on';
      await Promise.all([nutrients.stop(d.id),nutrients.stopPh(d.id)]);
      assert.equal(states.get(map.enabled).state,'off','both existing stop endpoints disable the HA helper');
      assert.equal(states.get('switch.a').state,'off');assert.equal(states.get('switch.b').state,'off');
      states.get(map.enabled).state='on';await assert.rejects(ha.saveMapping(d.id,{enabled:''}),/Matikan otomatis/);
      states.get(map.enabled).state='off';
      const result=await ha.saveMapping(d.id,{enabled:''});assert.equal(result.haNutrients,null);
      assert.equal(result.automaticNutrients.enabled,false);
    });
  } finally {
    await relays.onModuleDestroy();automatic.onModuleDestroy();await db.destroy();global.fetch=originalFetch;
    if(oldBase===undefined)delete process.env.HA_BASE_URL;else process.env.HA_BASE_URL=oldBase;
    if(oldToken===undefined)delete process.env.HA_TOKEN;else process.env.HA_TOKEN=oldToken;
  }
});
