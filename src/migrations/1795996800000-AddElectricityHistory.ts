import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddElectricityHistory1795996800000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    for (const column of ['mcbEnergy', 'systemPower', 'systemEnergy']) {
      await q.query(`ALTER TABLE "sensor_readings" ADD COLUMN "${column}" real`);
    }
    for (const column of ['mcbEnergyMeter', 'systemEnergyMeter']) {
      await q.query(`ALTER TABLE "sensor_readings" ADD COLUMN "${column}" text`);
    }
  }
  async down(q: QueryRunner): Promise<void> {
    for (const column of ['systemEnergyMeter', 'mcbEnergyMeter', 'systemEnergy', 'systemPower', 'mcbEnergy']) {
      await q.query(`ALTER TABLE "sensor_readings" DROP COLUMN "${column}"`);
    }
  }
}
