const test = require('node:test');
const assert = require('node:assert/strict');
const {DataSource} = require('typeorm');
const {plainToInstance} = require('class-transformer');
const {validate} = require('class-validator');
const {databaseOptions} = require('../dist/database.config');
const {Device} = require('../dist/devices/device.entity');
const {User} = require('../dist/users/user.entity');
const {NutrientsService} = require('../dist/devices/nutrients.service');
const {PhAutomationSettingsDto} = require('../dist/devices/ph-automation');

test('pH preparation persists per greenhouse and never enables automation or actuates pumps', async () => {
  const db = new DataSource({...databaseOptions(), database: ':memory:'});
  await db.initialize(); await db.runMigrations();
  const fetch = global.fetch;
  global.fetch = async () => {throw Error('Draft must not contact Home Assistant');};
  try {
    const devices = db.getRepository(Device);
    const owner = await db.getRepository(User).save({name:'Test',email:'ph-draft@test.invalid',passwordHash:'unused',role:'user'});
    const a = await devices.save({name:'GH1',apiKey:'ph-draft-1',ownerId:owner.id,relayLabels:[],automaticNutrients:{enabled:true},haNutrients:{enabled:'input_boolean.gh1_ab_mix_otomatis'}});
    const b = await devices.save({name:'GH2',apiKey:'ph-draft-2',ownerId:owner.id,relayLabels:[]});
    const service = new NutrientsService(devices, {}, new Proxy({}, {get(){throw Error('Draft must not operate relays');}}));
    assert.equal(service.phAutomationStatus(a).settings,null);
    const settings = {targetPh:6.2,upSeconds:2,downSeconds:3,settleSeconds:180};
    assert.equal((await validate(plainToInstance(PhAutomationSettingsDto,settings))).length,0);
    for (const change of [{targetPh:14},{upSeconds:0},{downSeconds:1.5},{settleSeconds:3601}]) {
      assert.ok((await validate(plainToInstance(PhAutomationSettingsDto,{...settings,...change}))).length);
    }
    const result = await service.savePhAutomationDraft(a.id,settings);
    assert.equal(result.status,'not_configured');assert.equal(result.enabled,false);assert.equal(result.configured,false);
    const saved = await devices.findOneByOrFail({id:a.id});
    assert.deepEqual(service.phAutomationStatus(saved).settings,settings);
    assert.equal(saved.automaticNutrients.enabled,true);
    assert.equal(saved.haNutrients.enabled,'input_boolean.gh1_ab_mix_otomatis');
    assert.equal((await devices.findOneByOrFail({id:b.id})).phAutomationDraft,null);
    await devices.update(b.id,{growingMedium:'soil'});
    await assert.rejects(service.savePhAutomationDraft(b.id,settings),/Media tanah/);
  } finally {global.fetch=fetch;await db.destroy();}
});
