import { Body, Controller, Get, Param, ParseIntPipe, Put, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, JwtUser } from '../auth/jwt-auth.guard';
import { DevicesService } from './devices.service';
import { IrrigationConfig } from './irrigation';
import { IrrigationService } from './irrigation.service';
import { AutomaticNutrientModeDto } from './automatic-nutrients';

@Controller('devices/:id/irrigation')
@UseGuards(JwtAuthGuard)
export class IrrigationController {
  constructor(private devices:DevicesService,private irrigation:IrrigationService) {}
  @Get('mode')
  async mode(@CurrentUser() user:JwtUser,@Param('id',ParseIntPipe) id:number) {
    return this.irrigation.mode(await this.devices.getOwned(user,id));
  }
  @Put('mode')
  async setMode(@CurrentUser() user:JwtUser,@Param('id',ParseIntPipe) id:number,@Body() dto:AutomaticNutrientModeDto) {
    return this.irrigation.mode(await this.devices.getOwned(user,id),dto.enabled);
  }
  @Get()
  async status(@CurrentUser() user:JwtUser,@Param('id',ParseIntPipe) id:number) {
    return this.irrigation.status(await this.devices.getOwned(user,id));
  }
  @Put()
  async save(@CurrentUser() user:JwtUser,@Param('id',ParseIntPipe) id:number,@Body() c:IrrigationConfig) {
    await this.devices.getOwned(user,id);
    return this.irrigation.save(id,c);
  }
}
