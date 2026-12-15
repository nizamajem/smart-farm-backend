import { MigrationInterface, QueryRunner } from 'typeorm';
export class AddHaIrrigation1797292800000 implements MigrationInterface {
  async up(r:QueryRunner):Promise<void> {await r.query('ALTER TABLE "devices" ADD COLUMN "haIrrigation" text');}
  async down(r:QueryRunner):Promise<void> {await r.query('ALTER TABLE "devices" DROP COLUMN "haIrrigation"');}
}
