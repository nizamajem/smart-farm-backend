import { MigrationInterface, QueryRunner } from 'typeorm';
export class AddHaNutrients1797120000000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> { await r.query('ALTER TABLE "devices" ADD COLUMN "haNutrients" text'); }
  async down(r: QueryRunner): Promise<void> { await r.query('ALTER TABLE "devices" DROP COLUMN "haNutrients"'); }
}
