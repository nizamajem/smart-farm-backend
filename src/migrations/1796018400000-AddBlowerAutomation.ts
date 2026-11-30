import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddBlowerAutomation1796018400000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    for (const c of ['blowerAutomation', 'blowerAutomationState']) {
      await q.query(`ALTER TABLE "devices" ADD COLUMN "${c}" text`);
    }
  }
  async down(q: QueryRunner): Promise<void> {
    for (const c of ['blowerAutomationState', 'blowerAutomation']) {
      await q.query(`ALTER TABLE "devices" DROP COLUMN "${c}"`);
    }
  }
}
