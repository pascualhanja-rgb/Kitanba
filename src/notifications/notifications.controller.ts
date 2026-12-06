import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import { NotificationsService } from './notifications.service.js';
import { RegisterDeviceDto } from './dto/register-device.dto.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { User } from '../users/entities/user.entity.js';

@ApiTags('Notifications')
@Controller('notifications')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Post('devices')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Registar token FCM do dispositivo (app/web) para push',
  })
  @ApiResponse({ status: 200, description: 'Dispositivo registado' })
  async registerDevice(
    @Body() dto: RegisterDeviceDto,
    @CurrentUser() user: User,
  ) {
    return this.notificationsService.registerDevice(user.id, dto);
  }

  @Delete('devices')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remover token FCM (ex.: logout)' })
  async unregisterDevice(
    @Body('token') token: string,
    @CurrentUser() user: User,
  ) {
    if (!token) {
      throw new BadRequestException('token é obrigatório');
    }

    return this.notificationsService.unregisterDevice(user.id, token);
  }
}
