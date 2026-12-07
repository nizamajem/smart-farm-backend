import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID, createHash } from 'crypto';
import { open, unlink } from 'fs/promises';
import { join } from 'path';
import { AppRelease } from './app-release.entity';
import { AppReleasesService, MAX_APK_BYTES, releasesDir } from './app-releases.service';

export const APK_CHUNK_BYTES = 4 * 1024 * 1024;
const TTL = 60 * 60 * 1000;
interface Session {
  userId: number; name: string; size: number; notes: string; mandatory: string;
  path: string; received: number; touched: number; busy: boolean; failed?: boolean;
  chunks: Map<number, string>; release?: AppRelease;
}

/** Sequential bounded uploads. Repeating an acknowledged chunk is safe. */
@Injectable()
export class ReleaseUploadSessionsService {
  private sessions = new Map<string, Session>();
  constructor(private readonly releases: AppReleasesService) {}

  private async sweep() {
    for (const [id, s] of this.sessions) {
      if (!s.busy && Date.now() - s.touched > TTL) {
        this.sessions.delete(id);
        await unlink(s.path).catch(() => undefined);
      }
    }
  }

  async start(userId: number, body: { name?: unknown; size?: unknown; notes?: unknown; mandatory?: unknown }) {
    await this.sweep();
    const { name, size } = body;
    if (typeof name !== 'string' || name.length > 255 || !name.toLowerCase().endsWith('.apk')) throw new BadRequestException('Pilih berkas APK yang valid');
    if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > MAX_APK_BYTES) throw new BadRequestException('Ukuran APK tidak valid atau melebihi batas unggahan');
    if (body.notes != null && (typeof body.notes !== 'string' || body.notes.length > 1000)) throw new BadRequestException('Catatan rilis maksimal 1000 karakter');
    if (typeof body.mandatory !== 'boolean') throw new BadRequestException('Pilihan wajib diperbarui tidak valid');
    const active = [...this.sessions.values()].filter(s => !s.release && !s.failed);
    if (active.length >= 10 || active.filter(s => s.userId === userId).length >= 2) throw new ConflictException('Masih ada unggahan aktif. Batalkan unggahan sebelumnya atau tunggu satu jam.');
    const id = randomUUID(), path = join(releasesDir(), `upload-${id}.tmp`);
    const file = await open(path, 'wx'); await file.close();
    this.sessions.set(id, {userId, name, size, path, notes: String(body.notes ?? '').trim(), mandatory: String(body.mandatory), received:0, touched:Date.now(), busy:false, chunks:new Map()});
    return { id, chunkSize: APK_CHUNK_BYTES };
  }

  private session(userId: number, id: string) {
    const s = this.sessions.get(id);
    if (!s || s.userId !== userId || (!s.busy && Date.now() - s.touched > TTL)) throw new NotFoundException('Sesi unggah berakhir. Pilih APK lalu unggah ulang.');
    if (s.failed) throw new BadRequestException('Sesi unggah gagal. Mulai unggahan baru.');
    s.touched = Date.now();
    return s;
  }

  async chunk(userId: number, id: string, offset: number, buffer?: Buffer) {
    const s = this.session(userId, id);
    if (s.busy) throw new ConflictException('Bagian sebelumnya masih disimpan.');
    if (s.release || !buffer?.length || buffer.length > APK_CHUNK_BYTES || !Number.isInteger(offset) || offset < 0 || offset + buffer.length > s.size) throw new BadRequestException('Bagian unggahan tidak valid');
    const hash = createHash('sha256').update(buffer).digest('hex');
    if (offset < s.received && s.chunks.get(offset) === `${buffer.length}:${hash}`) return {received:s.received};
    if (offset !== s.received) throw new BadRequestException('Urutan bagian unggahan tidak sesuai');
    s.busy = true;
    try {
      const file = await open(s.path, 'r+');
      try {
        let written = 0;
        while (written < buffer.length) {
          const result = await file.write(buffer, written, buffer.length - written, offset + written);
          if (!result.bytesWritten) throw new Error('Tidak bisa menyimpan bagian APK');
          written += result.bytesWritten;
        }
      } finally { await file.close(); }
      s.received += buffer.length; s.chunks.set(offset, `${buffer.length}:${hash}`);
      return { received:s.received };
    } finally { s.busy = false; }
  }

  async finish(userId: number, id: string) {
    const s = this.session(userId, id);
    if (s.release) return s.release;
    if (s.busy) throw new ConflictException('Unggahan masih diproses.');
    if (s.received !== s.size) throw new BadRequestException('Berkas APK belum terkirim lengkap');
    s.busy = true;
    try {
      s.release = await this.releases.create({path:s.path, originalname:s.name, size:s.size} as Express.Multer.File, {notes:s.notes, mandatory:s.mandatory}, userId);
      return s.release;
    } catch (error) {
      s.failed = true;
      await unlink(s.path).catch(() => undefined);
      throw error;
    } finally { s.busy = false; }
  }

  async cancel(userId: number, id: string) {
    const s = this.session(userId, id);
    if (s.busy) throw new ConflictException('Unggahan sedang diproses. Periksa riwayat versi.');
    this.sessions.delete(id);
    await unlink(s.path).catch(() => undefined);
    return {ok:true};
  }
}
