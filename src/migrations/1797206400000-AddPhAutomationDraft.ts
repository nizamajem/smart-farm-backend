import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPhAutomationDraft1797206400000 implements MigrationInterface {
  async up(r: QueryRunner): Promise<void> {
    await r.query('ALTER TABLE "devices" ADD COLUMN "phAutomationDraft" text');
  }
  async down(r: QueryRunner): Promise<void> {
    await r.query('ALTER TABLE "devices" DROP COLUMN "phAutomationDraft"');
  }
}
