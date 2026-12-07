const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {ReleaseUploadSessionsService,APK_CHUNK_BYTES} = require('../dist/app-releases/release-upload-sessions.service');

test('APK parts: lost acknowledgements, ordering, ownership, full-file publication and cancellation', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'smartfarm-upload-test-'));
  const old = process.env.RELEASES_DIR; process.env.RELEASES_DIR = dir;
  let publications = 0, stored;
  const service = new ReleaseUploadSessionsService({create:async(file,body,userId)=>{
    publications++; stored = await fs.readFile(file.path);
    assert.equal(userId,7); assert.equal(body.mandatory,'true');
    assert.equal(file.size,stored.length);
    await fs.unlink(file.path);
    return {id:12,version:'1.0.8',versionCode:10};
  }});
  try {
    const data = Buffer.alloc(APK_CHUNK_BYTES+123,42);
    const session = await service.start(7,{name:'app-release.apk',size:data.length,notes:'Test',mandatory:true});
    assert.equal(session.chunkSize,APK_CHUNK_BYTES);
    await assert.rejects(service.chunk(8,session.id,0,data.subarray(0,100)),/berakhir/);
    await assert.rejects(service.finish(7,session.id),/belum terkirim/);
    await assert.rejects(service.chunk(7,session.id,4,data.subarray(0,100)),/Urutan/);
    assert.deepEqual(await service.chunk(7,session.id,0,data.subarray(0,APK_CHUNK_BYTES)),{received:APK_CHUNK_BYTES});
    // Server saved the part but its response was lost; retry must not append it twice.
    assert.deepEqual(await service.chunk(7,session.id,0,data.subarray(0,APK_CHUNK_BYTES)),{received:APK_CHUNK_BYTES});
    await assert.rejects(service.chunk(7,session.id,0,Buffer.alloc(APK_CHUNK_BYTES,99)),/Urutan/);
    await service.chunk(7,session.id,APK_CHUNK_BYTES,data.subarray(APK_CHUNK_BYTES));
    assert.equal((await service.finish(7,session.id)).id,12);
    assert.equal((await service.finish(7,session.id)).id,12,'lost finalize response is safe to retry');
    assert.equal(publications,1); assert.deepEqual(stored,data);
    await service.cancel(7,session.id);
    const cancelled = await service.start(7,{name:'cancel.apk',size:50,mandatory:false});
    await service.chunk(7,cancelled.id,0,Buffer.alloc(10));
    await assert.rejects(service.cancel(8,cancelled.id),/berakhir/);
    await service.cancel(7,cancelled.id);
    await assert.rejects(service.finish(7,cancelled.id),/berakhir/);
    assert.deepEqual(await fs.readdir(dir),[]);
    await assert.rejects(service.start(7,{name:'a.apk',size:0,mandatory:false}));
    await assert.rejects(service.start(7,{name:'a.txt',size:100,mandatory:false}));
  } finally {
    if(old===undefined) delete process.env.RELEASES_DIR; else process.env.RELEASES_DIR=old;
    assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(),'smartfarm-upload-test-')));
    await fs.rm(dir,{recursive:true,force:true});
  }
});

test('failed APK validation removes partial data and never publishes',async()=>{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'smartfarm-upload-test-'));
  const old = process.env.RELEASES_DIR; process.env.RELEASES_DIR=dir;
  const service = new ReleaseUploadSessionsService({create:async()=>{throw Error('Invalid APK');}});
  try {
    const session = await service.start(7,{name:'bad.apk',size:4,mandatory:false});
    await service.chunk(7,session.id,0,Buffer.from('nope'));
    await assert.rejects(service.finish(7,session.id),/Invalid APK/);
    assert.deepEqual(await fs.readdir(dir),[]);
    await assert.rejects(service.finish(7,session.id),/gagal/);
  } finally {
    if(old===undefined) delete process.env.RELEASES_DIR; else process.env.RELEASES_DIR=old;
    assert.ok(path.resolve(dir).startsWith(path.join(os.tmpdir(),'smartfarm-upload-test-')));
    await fs.rm(dir,{recursive:true,force:true});
  }
});
