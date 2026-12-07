import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { diskStorage, memoryStorage } from 'multer';
import { APK_CHUNK_BYTES, ReleaseUploadSessionsService } from './release-upload-sessions.service';
import { ActivityService } from '../activity/activity.service';
import { Client, ClientInfo } from '../activity/client-info.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, JwtUser } from '../auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../auth/roles.guard';
import { AppRelease } from './app-release.entity';
import { AppReleasesService, MAX_APK_BYTES, releasesDir, UploadReleaseBody } from './app-releases.service';

const publicInfo = (r: AppRelease) => ({
  id: r.id,
  version: r.version,
  versionCode: r.versionCode,
  mandatory: r.mandatory,
  notes: r.notes,
  size: r.size,
  sha256: r.sha256,
  createdAt: r.createdAt,
});

@Controller('app-releases')
export class AppReleasesController {
  constructor(
    private readonly releases: AppReleasesService,
    private readonly activity: ActivityService,
    private readonly uploads: ReleaseUploadSessionsService,
  ) {}

  // ---------- publik (halaman login) ----------

  @Get('latest')
  @Header('Cache-Control', 'no-store, max-age=0')
  async latest() {
    const r = await this.releases.latest();
    return { release: r ? publicInfo(r) : null };
  }

  @Get('latest/download')
  async downloadLatest(@Res() res: Response) {
    const { path, downloadName } = await this.releases.fileFor('latest');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.download(path, downloadName);
  }

  @Get(':id/download')
  async download(@Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const { path, downloadName } = await this.releases.fileFor(id);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.download(path, downloadName);
  }

  // ---------- admin ----------

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  list() {
    return this.releases.list();
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (_req, _file, cb) => cb(null, releasesDir()),
        filename: (_req, _file, cb) => cb(null, `upload-${randomUUID()}.tmp`),
      }),
      limits: { fileSize: MAX_APK_BYTES, files: 1 },
    }),
  )
  async upload(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: UploadReleaseBody,
    @CurrentUser() user: JwtUser,
    @Client() client: ClientInfo,
  ) {
    const release = await this.releases.create(file, body, user.sub);
    await this.activity.action(user.sub, 'release.upload', `Mengunggah aplikasi Android versi ${release.version}`, {
      client,
      meta: { releaseId: release.id, versionCode: release.versionCode },
    });
    return release;
  }

  @Post('uploads')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  startUpload(@CurrentUser() user: JwtUser, @Body() body: {name?: unknown; size?: unknown; notes?: unknown; mandatory?: unknown}) {
    return this.uploads.start(user.sub, body);
  }

  @Post('uploads/:id/chunks')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @UseInterceptors(FileInterceptor('file', {storage:memoryStorage(), limits:{fileSize:APK_CHUNK_BYTES, files:1, fields:0}}))
  uploadChunk(@CurrentUser() user: JwtUser, @Param('id') id: string, @Query('offset') offset: string, @UploadedFile() file?: Express.Multer.File) {
    return this.uploads.chunk(user.sub, id, offset == null ? NaN : Number(offset), file?.buffer);
  }

  @Post('uploads/:id/finish')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async finishUpload(@CurrentUser() user: JwtUser, @Param('id') id: string, @Client() client: ClientInfo) {
    const release = await this.uploads.finish(user.sub, id);
    await this.activity.action(user.sub, 'release.upload', `Mengunggah aplikasi Android versi ${release.version}`, {client, meta:{releaseId:release.id,versionCode:release.versionCode}});
    return release;
  }

  @Delete('uploads/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  cancelUpload(@CurrentUser() user: JwtUser, @Param('id') id: string) {
    return this.uploads.cancel(user.sub, id);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  async remove(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number, @Client() client: ClientInfo) {
    const result = await this.releases.remove(id);
    await this.activity.action(user.sub, 'release.delete', `Menghapus aplikasi Android ${result.version}`, {
      client,
      meta: { releaseId: id },
    });
    return { ok: true };
  }
}
