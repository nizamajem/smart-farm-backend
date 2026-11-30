import { Body, Controller, Get, Param, ParseIntPipe, Put, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, JwtUser } from '../auth/jwt-auth.guard';
import { DevicesService } from './devices.service';
import { AutomaticBlowerService, BlowerAutomationDto } from './automatic-blower.service';

@Controller('devices/:id/blower')
@UseGuards(JwtAuthGuard)
export class AutomaticBlowerController {
  constructor(private devices: DevicesService, private blower: AutomaticBlowerService) {}
  @Get()
  async status(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id:number) {
    return this.blower.status(await this.devices.getOwned(user,id));
  }
  @Put()
  async save(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id:number, @Body() config:BlowerAutomationDto) {
    await this.devices.getOwned(user,id);
    return this.blower.save(id,config);
  }
}
