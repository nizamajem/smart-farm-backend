import { MigrationInterface, QueryRunner } from 'typeorm';
export class AddIrrigationAutomation1796601600000 implements MigrationInterface {
  async up(q:QueryRunner):Promise<void> {
    for(const column of ['irrigationAutomation','irrigationState']) await q.query(`ALTER TABLE "devices" ADD COLUMN "${column}" text`);
  }
  async down(q:QueryRunner):Promise<void> {
    for(const column of ['irrigationState','irrigationAutomation']) await q.query(`ALTER TABLE "devices" DROP COLUMN "${column}"`);
  }
}
