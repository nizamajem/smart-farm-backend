import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddGrowingMedium1796515200000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "devices" ADD COLUMN "growingMedium" varchar NOT NULL DEFAULT 'hydroponic'`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "devices" DROP COLUMN "growingMedium"`);
  }
}
