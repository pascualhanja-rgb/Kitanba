import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';

import { DeviceToken } from './entities/device-token.entity.js';
import { PushService } from './push.service.js';
import { RegisterDeviceDto } from './dto/register-device.dto.js';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(DeviceToken)
    private readonly deviceTokenRepository: Repository<DeviceToken>,
    private readonly pushService: PushService,
  ) {}

  async registerDevice(userId: string, dto: RegisterDeviceDto) {
    // O mesmo token pode trocar de utilizador (logout/login no mesmo aparelho)
    await this.deviceTokenRepository.upsert(
      {
        user_id: userId,
        token: dto.token,
        platform: dto.platform ?? 'web',
        last_seen_at: new Date(),
      },
      ['token'],
    );

    return { message: 'Dispositivo registado para notificações' };
  }

  async unregisterDevice(userId: string, token: string) {
    await this.deviceTokenRepository.delete({ user_id: userId, token });
    return { message: 'Dispositivo removido das notificações' };
  }

  async sendChatMessage(
    userId: string,
    payload: {
      room_id: string;
      store_id: string;
      title: string;
      body: string;
    },
  ): Promise<void> {
    await this.sendToUser(userId, {
      title: payload.title,
      body: payload.body,
      data: {
        type: 'chat',
        room_id: payload.room_id,
        store_id: payload.store_id,
      },
    });
  }

  async sendNewOrder(
    userId: string,
    payload: {
      order_id: string;
      order_number: string;
    },
  ): Promise<void> {
    await this.sendToUser(userId, {
      title: 'Novo pedido',
      body: `Pedido ${payload.order_number} está à espera de confirmação`,
      data: {
        type: 'order',
        order_id: payload.order_id,
      },
    });
  }

  private async sendToUser(
    userId: string,
    message: {
      title: string;
      body: string;
      data: Record<string, string>;
    },
  ): Promise<void> {
    if (!userId) return;

    const devices = await this.deviceTokenRepository.find({
      where: { user_id: userId },
      select: ['token'],
    });

    if (devices.length === 0) return;

    const invalidTokens = await this.pushService.send(
      devices.map((device) => device.token),
      message,
    );

    if (invalidTokens.length > 0) {
      await this.deviceTokenRepository.delete({ token: In(invalidTokens) });
      this.logger.log(
        `${invalidTokens.length} token(s) FCM inválidos removidos para ${userId}`,
      );
    }
  }
}
