import { Roles, RolesGuard } from '../auth/roles.guard';
import { PanelAccessoriesService } from './panel-accessories.service';
import { AccessoryCommand, PanelAccessories } from './panel-accessories';
import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, JwtUser } from '../auth/jwt-auth.guard';
import { Client, ClientInfo } from '../activity/client-info.decorator';
import { DevicesService } from './devices.service';
import { CreateCommandDto, CreateDeviceDto, UpdateDeviceDto, ReadingsQueryDto, GrowingMediumDto } from './dto';

@Controller('devices')
@UseGuards(JwtAuthGuard)
export class DevicesController {
  constructor(private readonly devices: DevicesService, private readonly accessories: PanelAccessoriesService) {}

  @Get(':id/accessories')
  async accessoryStatus(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number) {
    return this.accessories.status(await this.devices.getOwned(user, id));
  }

  @Patch(':id/accessories')
  @UseGuards(RolesGuard)
  @Roles('admin')
  async accessorySettings(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number, @Body() dto: PanelAccessories) {
    return this.accessories.save(await this.devices.getOwned(user, id), dto);
  }

  @Post(':id/accessories/command')
  async accessoryCommand(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AccessoryCommand) {
    return this.accessories.command(await this.devices.getOwned(user, id), dto);
  }

  @Get()
  findAll(@CurrentUser() user: JwtUser) {
    return this.devices.findAllFor(user);
  }

  @Post()
  create(@CurrentUser() user: JwtUser, @Body() dto: CreateDeviceDto, @Client() client: ClientInfo) {
    return this.devices.create(user, dto, client);
  }

  @Get('readings/history')
  allReadings(@CurrentUser() user: JwtUser, @Query() query: ReadingsQueryDto) {
    return this.devices.allReadingsFor(user, query);
  }

  @Get(':id')
  findOne(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number) {
    return this.devices.findOneFor(user, id);
  }

  @Patch(':id')
  update(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateDeviceDto, @Client() client: ClientInfo) {
    return this.devices.update(user, id, dto, client);
  }

  @Patch(':id/growing-medium')
  @UseGuards(RolesGuard)
  @Roles('admin')
  setGrowingMedium(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number,
    @Body() dto: GrowingMediumDto, @Client() client: ClientInfo) {
    return this.devices.setGrowingMedium(user, id, dto.growingMedium, client);
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number, @Client() client: ClientInfo) {
    return this.devices.remove(user, id, client);
  }

  @Get(':id/readings')
  readings(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ReadingsQueryDto,
  ) {
    return this.devices.readingsFor(user, id, query.limit, query);
  }

  @Get(':id/commands')
  commands(@CurrentUser() user: JwtUser, @Param('id', ParseIntPipe) id: number) {
    return this.devices.commandsFor(user, id);
  }

  @Post(':id/commands')
  queueCommand(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateCommandDto,
    @Client() client: ClientInfo,
  ) {
    return this.devices.queueCommand(user, id, dto, client);
  }
}
