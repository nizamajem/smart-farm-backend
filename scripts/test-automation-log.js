const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync,rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join,resolve} = require('node:path');
const {execFileSync} = require('node:child_process');

test('automation and command details survive restart and clear; repeated failures are limited', () => {
  const dir=mkdtempSync(join(tmpdir(),'farm-automation-log-'));
  const env={...process.env,AUTOMATION_LOG_PATH:join(dir,'automation.json')};
  const hub=resolve('dist/logs/log-hub.js'), logger=resolve('dist/logs/automation-log.js');
  const run=code=>execFileSync(process.execPath,['-e',code],{env,encoding:'utf8'}).trim();
  try {
    run(`const {automationLog}=require(${JSON.stringify(logger)});const {logHub}=require(${JSON.stringify(hub)});
      automationLog('Penyiraman',{id:3,name:'GH3'},'failed',{reason:'Pompa offline',entity:'switch.irrigation',action:'OFF'});
      automationLog('Penyiraman',{id:3,name:'GH3'},'failed',{reason:'Pompa offline',entity:'switch.irrigation',action:'OFF'});
      logHub.push('ha','info','Perintah Blower','GH1 ON terkonfirmasi',{deviceId:1,action:'ON',confirmed:'on'});
      logHub.push('ha','debug','Raw','not archived');`);
    const saved=JSON.parse(run(`const {logHub}=require(${JSON.stringify(hub)});console.log(JSON.stringify(logHub.read('ha')));`));
    assert.equal(saved.length,2);assert.equal(saved[0].level,'error');
    assert.equal(saved[0].data.reason,'Pompa offline');assert.equal(saved[0].data.deviceName,'GH3');
    assert.equal(saved[1].data.confirmed,'on');
    run(`require(${JSON.stringify(hub)}).logHub.clear('ha');`);
    assert.equal(run(`console.log(require(${JSON.stringify(hub)}).logHub.read('ha').length);`),'0');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
