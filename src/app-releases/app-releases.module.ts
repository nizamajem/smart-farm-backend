import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppRelease } from './app-release.entity';
import { AppReleasesController } from './app-releases.controller';
import { AppReleasesService } from './app-releases.service';
import { ReleaseUploadSessionsService } from './release-upload-sessions.service';

@Module({
  imports: [TypeOrmModule.forFeature([AppRelease])],
  controllers: [AppReleasesController],
  providers: [AppReleasesService, ReleaseUploadSessionsService],
})
export class AppReleasesModule {}
