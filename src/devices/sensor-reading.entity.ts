import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Device } from './device.entity';

export type ReadingSource = 'http' | 'mqtt' | 'ha';

@Entity('sensor_readings')
@Index(['deviceId', 'createdAt'])
export class SensorReading {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  deviceId: number;

  @ManyToOne(() => Device, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'deviceId' })
  device: Device;

  /** °C */
  @Column('real', { nullable: true })
  temperature: number | null;

  @Column('real', { nullable: true })
  waterTemperature: number | null;

  /** % RH */
  @Column('real', { nullable: true })
  humidity: number | null;

  /** % kelembapan tanah */
  @Column('real', { nullable: true })
  soilMoisture: number | null;

  /** lux */
  @Column('real', { nullable: true })
  lightLux: number | null;

  @Column('real', { nullable: true })
  ph: number | null;

  @Column('real', { nullable: true })
  orp: number | null;

  @Column('real', { nullable: true })
  conductivity: number | null;

  @Column('real', { nullable: true })
  tds: number | null;

  @Column('real', { nullable: true })
  salinity: number | null;

  @Column('real', { nullable: true })
  specificGravity: number | null;

  @Column('real', { nullable: true })
  conductivityFactor: number | null;

  @Column('real', { nullable: true })
  flowIn: number | null;
  @Column('real', { nullable: true })
  flowOut: number | null;

  @Column('real', { nullable: true })
  flowOutTotal: number | null;
  @Column('real', { nullable: true })
  mcbPower: number | null;
  @Column('real', { nullable: true })
  mcbVoltage: number | null;
  @Column('real', { nullable: true })
  mcbCurrent: number | null;

  @Column('real', { nullable: true })
  mcbEnergy: number | null;
  @Column('real', { nullable: true })
  systemPower: number | null;
  @Column('real', { nullable: true })
  systemEnergy: number | null;
  @Column('text', { nullable: true })
  mcbEnergyMeter: string | null;
  @Column('text', { nullable: true })
  systemEnergyMeter: string | null;

  /** Jalur masuk data: http (ESP32 REST), mqtt, atau ha (Home Assistant) */
  @Column({ type: 'varchar', default: 'http' })
  source: ReadingSource;

  @CreateDateColumn()
  createdAt: Date;
}
