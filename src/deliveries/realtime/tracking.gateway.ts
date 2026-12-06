import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Logger, Inject, forwardRef } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { User } from '../../users/entities/user.entity.js';
import { Store } from '../../stores/entities/store.entity.js';
import { CallLog } from '../../calls/entities/call-log.entity.js';
import { RealtimeService } from './realtime.service.js';
import { ChatService } from '../../chat/chat.service.js';

@WebSocketGateway({
  cors: { origin: process.env.APP_URL || 'http://localhost:3000' },
  namespace: '/realtime',
})
export class TrackingGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(TrackingGateway.name);

  constructor(
    private readonly jwtService: JwtService,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Store)
    private readonly storeRepository: Repository<Store>,
    private readonly realtimeService: RealtimeService,
    @Inject(forwardRef(() => ChatService))
    private readonly chatService: ChatService,
    @InjectRepository(CallLog)
    private readonly callLogRepository: Repository<CallLog>,
  ) {}

  afterInit() {
    this.realtimeService.setServer(this.server);
    this.logger.log('Socket.io gateway inicializado (namespace /realtime)');
  }

  async handleConnection(client: Socket) {
    try {
      const token =
        (client.handshake.auth?.token as string) ||
        (client.handshake.headers?.authorization || '').replace('Bearer ', '');

      if (!token) {
        client.disconnect(true);
        return;
      }

      const payload = this.jwtService.verify(token);
      const user = await this.userRepository.findOne({
        where: { id: payload.sub },
      });

      if (!user) {
        client.disconnect(true);
        return;
      }

      // Dados do utilizador disponíveis nos handlers
      (client as any).data.user = {
        id: user.id,
        user_type: user.user_type,
      };

      // Sala pessoal (badges, notificações e chamadas)
      client.join(`user:${user.id}`);

      // Sala(s) da loja: vendedor recebe novos pedidos/mensagens sem
      // precisar de abrir cada conversa ou pedido
      if (user.user_type === 'seller') {
        const stores = await this.storeRepository.find({
          where: { owner_id: user.id },
          select: ['id'],
        });
        for (const store of stores) {
          client.join(`store:${store.id}`);
        }
      }

      this.logger.debug(`Cliente conectado: ${user.id}`);
    } catch (error) {
      this.logger.warn(`Conexão WebSocket rejeitada: ${error.message}`);
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    this.logger.debug(`Cliente desconectado: ${client.id}`);
  }

  /**
   * Entrar na sala de uma entrega (cliente acompanha seta no mapa)
   */
  @SubscribeMessage('delivery:subscribe')
  async handleDeliverySubscribe(client: Socket, deliveryId: string) {
    const user = (client as any).data.user;
    if (!user) return { event: 'error', data: { message: 'Não autenticado' } };

    client.join(`delivery:${deliveryId}`);
    return { event: 'subscribed', data: { room: `delivery:${deliveryId}` } };
  }

  /**
   * Sair da sala de uma entrega
   */
  @SubscribeMessage('delivery:unsubscribe')
  handleDeliveryUnsubscribe(client: Socket, deliveryId: string) {
    client.leave(`delivery:${deliveryId}`);
    return { event: 'unsubscribed', data: { room: `delivery:${deliveryId}` } };
  }

  /**
   * Entrar na sala de um pedido
   */
  @SubscribeMessage('order:subscribe')
  handleOrderSubscribe(client: Socket, orderId: string) {
    const user = (client as any).data.user;
    if (!user) return { event: 'error', data: { message: 'Não autenticado' } };

    client.join(`order:${orderId}`);
    return { event: 'subscribed', data: { room: `order:${orderId}` } };
  }

  /**
   * Entrar na sala de uma live (chat em tempo real)
   */
  @SubscribeMessage('live:subscribe')
  handleLiveSubscribe(client: Socket, liveId: string) {
    const user = (client as any).data.user;
    if (!user) return { event: 'error', data: { message: 'Não autenticado' } };

    client.join(`live:${liveId}`);
    return { event: 'subscribed', data: { room: `live:${liveId}` } };
  }

  /**
   * Sair da sala de uma live
   */
  @SubscribeMessage('live:unsubscribe')
  handleLiveUnsubscribe(client: Socket, liveId: string) {
    client.leave(`live:${liveId}`);
    return { event: 'unsubscribed', data: { room: `live:${liveId}` } };
  }

  /**
   * Entrar na sala da loja (badges de novos pedidos/mensagens) — só o dono
   */
  @SubscribeMessage('store:subscribe')
  async handleStoreSubscribe(client: Socket, storeId: string) {
    const user = (client as any).data.user;
    if (!user) return { event: 'error', data: { message: 'Não autenticado' } };

    const store = await this.storeRepository.findOne({
      where: { id: storeId },
      select: ['id', 'owner_id'],
    });

    if (!store || store.owner_id !== user.id) {
      return { event: 'error', data: { message: 'Sem permissão para esta loja' } };
    }

    client.join(`store:${storeId}`);
    return { event: 'subscribed', data: { room: `store:${storeId}` } };
  }

  /**
   * Sair da sala da loja
   */
  @SubscribeMessage('store:unsubscribe')
  handleStoreUnsubscribe(client: Socket, storeId: string) {
    client.leave(`store:${storeId}`);
    return { event: 'unsubscribed', data: { room: `store:${storeId}` } };
  }

  /**
   * Entrar na sala de um chat (cliente e vendedor recebem mensagens em tempo real)
   */
  @SubscribeMessage('chat:subscribe')
  async handleChatSubscribe(client: Socket, roomId: string) {
    const user = (client as any).data.user;
    if (!user) return { event: 'error', data: { message: 'Não autenticado' } };

    try {
      const allowed = await this.chatService.verifyRoomOwnership(roomId, user.id);
      if (!allowed) {
        return { event: 'error', data: { message: 'Sem permissão para esta sala' } };
      }

      client.join(`chat:${roomId}`);
      return { event: 'subscribed', data: { room: `chat:${roomId}` } };
    } catch (error) {
      this.logger.warn(`chat:subscribe falhou: ${error.message}`);
      return { event: 'error', data: { message: 'Sala não encontrada' } };
    }
  }

  /**
   * Sair da sala de um chat
   */
  @SubscribeMessage('chat:unsubscribe')
  handleChatUnsubscribe(client: Socket, roomId: string) {
    client.leave(`chat:${roomId}`);
    return { event: 'unsubscribed', data: { room: `chat:${roomId}` } };
  }

  // ---------------------------------------------------------------------------
  // Chamadas in-app (WebRTC) — apenas relay de sinalização
  // ---------------------------------------------------------------------------

  /**
   * Entrar na sala privada da chamada (só os 2 participantes)
   */
  @SubscribeMessage('call:subscribe')
  async handleCallSubscribe(client: Socket, payload: { call_id: string }) {
    const user = (client as any).data.user;
    if (!user) return { event: 'error', data: { message: 'Não autenticado' } };

    if (!payload?.call_id) {
      return { event: 'error', data: { message: 'call_id obrigatório' } };
    }

    const call = await this.callLogRepository.findOne({
      where: { id: payload.call_id },
    });

    if (!call) {
      return { event: 'error', data: { message: 'Chamada não encontrada' } };
    }

    if (call.caller_id !== user.id && call.receiver_id !== user.id) {
      this.logger.warn(
        `call:subscribe negado para ${user.id} na chamada ${call.id}`,
      );
      return { event: 'error', data: { message: 'Sem permissão' } };
    }

    client.join(`call:${call.id}`);

    return {
      event: 'subscribed',
      data: { room: `call:${call.id}`, call_id: call.id },
    };
  }

  @SubscribeMessage('call:offer')
  handleCallOffer(client: Socket, payload: { call_id: string; sdp: any }) {
    client.to(`call:${payload.call_id}`).emit('call:offer', payload);
    return { event: 'relayed', data: { call_id: payload.call_id } };
  }

  @SubscribeMessage('call:answer')
  handleCallAnswer(client: Socket, payload: { call_id: string; sdp: any }) {
    client.to(`call:${payload.call_id}`).emit('call:answer', payload);
    return { event: 'relayed', data: { call_id: payload.call_id } };
  }

  @SubscribeMessage('call:ice-candidate')
  handleCallIceCandidate(
    client: Socket,
    payload: { call_id: string; candidate: any },
  ) {
    client
      .to(`call:${payload.call_id}`)
      .emit('call:ice-candidate', payload);
    return { event: 'relayed', data: { call_id: payload.call_id } };
  }

  @SubscribeMessage('call:end-signal')
  handleCallEndSignal(client: Socket, payload: { call_id: string }) {
    client.to(`call:${payload.call_id}`).emit('call:end-signal', payload);
    return { event: 'relayed', data: { call_id: payload.call_id } };
  }
}
