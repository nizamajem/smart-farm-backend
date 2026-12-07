const test = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const {Module,ValidationPipe} = require('@nestjs/common');
const {NestFactory} = require('@nestjs/core');
const {JwtService} = require('@nestjs/jwt');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {AppReleasesController} = require('../dist/app-releases/app-releases.controller');
const {AppReleasesService} = require('../dist/app-releases/app-releases.service');
const {ReleaseUploadSessionsService,APK_CHUNK_BYTES} = require('../dist/app-releases/release-upload-sessions.service');
const {ActivityService} = require('../dist/activity/activity.service');

test('real HTTP: multipart parts respect roles, ownership, size and replay-safe finalization',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'smartfarm-upload-http-'));
  const old=process.env.RELEASES_DIR; process.env.RELEASES_DIR=dir;
  let app, publications=0;
  const data=Buffer.alloc(APK_CHUNK_BYTES+257,13);
  const publisher={create:async(file,body,userId)=>{
    publications++;
    assert.deepEqual(await fs.readFile(file.path),data);
    assert.equal(body.notes,'HTTP test'); assert.equal(body.mandatory,'true'); assert.equal(userId,7);
    await fs.unlink(file.path);
    return {id:12,version:'1.0.8',versionCode:10};
  }};
  try {
    class TestModule {}
    Module({controllers:[AppReleasesController],providers:[
      {provide:AppReleasesService,useValue:publisher},
      {provide:ReleaseUploadSessionsService,useValue:new ReleaseUploadSessionsService(publisher)},
      {provide:ActivityService,useValue:{action:async()=>{},touch:()=>{}}},
      {provide:JwtService,useValue:{verifyAsync:async token=>({sub:token==='other'?8:7,role:token==='user'?'user':'admin'})}},
    ]})(TestModule);
    app=await NestFactory.create(TestModule,{logger:false,abortOnError:false});
    app.setGlobalPrefix('api'); app.useGlobalPipes(new ValidationPipe({whitelist:true,transform:true}));
    await app.listen(0,'127.0.0.1');
    const base=`${await app.getUrl()}/api/app-releases/uploads`;
    const json=async(url,body,token='admin')=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
    const meta={name:'app.apk',size:data.length,notes:'HTTP test',mandatory:true};
    assert.equal((await json(base,meta,'')).status,401);
    assert.equal((await json(base,meta,'user')).status,403);
    const started=await json(base,meta); assert.equal(started.status,201);
    const session=await started.json(); assert.equal(session.chunkSize,APK_CHUNK_BYTES);
    const chunk=async(offset,bytes,token='admin')=>{
      const form=new FormData(); form.append('file',new Blob([bytes]),'part.bin');
      return fetch(`${base}/${session.id}/chunks?offset=${offset}`,{method:'POST',headers:{Authorization:`Bearer ${token}`},body:form});
    };
    assert.equal((await chunk(0,data.subarray(0,10),'other')).status,404);
    assert.equal((await chunk(0,Buffer.alloc(APK_CHUNK_BYTES+1))).status,413);
    assert.equal((await json(`${base}/${session.id}/finish`,{})).status,400);
    for(let replay=0;replay<2;replay++) {
      const response=await chunk(0,data.subarray(0,APK_CHUNK_BYTES)); assert.equal(response.status,201);
      assert.deepEqual(await response.json(),{received:APK_CHUNK_BYTES});
    }
    assert.equal((await chunk(APK_CHUNK_BYTES,data.subarray(APK_CHUNK_BYTES))).status,201);
    for(let replay=0;replay<2;replay++) {
      const result=await json(`${base}/${session.id}/finish`,{}); assert.equal(result.status,201);
      assert.equal((await result.json()).id,12);
    }
    assert.equal(publications,1);
    assert.equal((await fetch(`${base}/${session.id}`,{method:'DELETE',headers:{Authorization:'Bearer admin'}})).status,200);
    assert.deepEqual(await fs.readdir(dir),[]);
  } finally {
    await app?.close();
    if(old===undefined) delete process.env.RELEASES_DIR; else process.env.RELEASES_DIR=old;
    assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(),'smartfarm-upload-http-')));
    await fs.rm(dir,{recursive:true,force:true});
  }
});
