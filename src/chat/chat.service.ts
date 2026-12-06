import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, LessThan, MoreThan } from 'typeorm';

import { ChatRoom } from './entities/chat-room.entity.js';
import { Message } from './entities/message.entity.js';
import { User } from '../users/entities/user.entity.js';
import { Store } from '../stores/entities/store.entity.js';
import { RedisService } from '../common/redis/redis.service.js';
import { sanitizeHtml } from '../common/utils/sanitize.util.js';
import { RealtimeService } from '../deliveries/realtime/realtime.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  private readonly CACHE_TTL = 120; // 2 minutos para chat

  constructor(
    @InjectRepository(ChatRoom)
    private readonly roomRepository: Repository<ChatRoom>,
    @InjectRepository(Message)
    private readonly messageRepository: Repository<Message>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Store)
    private readonly storeRepository: Repository<Store>,
    private readonly redisService: RedisService,
    private readonly realtimeService: RealtimeService,
    private readonly notificationsService: NotificationsService,
  ) {}

  /**
   * Criar ou obter sala de chat existente
   */
  async createOrGetRoom(customerId: string, storeId: string, productId?: string) {
    // Verificar se a loja existe e está ativa
    const store = await this.storeRepository.findOne({
      where: { id: storeId, status: 'active' },
    });

    if (!store) {
      throw new NotFoundException('Loja não encontrada ou inativa');
    }

    // Verificar se o cliente não está a criar chat com a própria loja (seller)
    if (store.owner_id === customerId) {
      throw new BadRequestException('Não pode criar chat com a sua própria loja');
    }

    // Buscar sala existente
    const where: any = {
      customer_id: customerId,
      store_id: storeId,
    };

    if (productId) {
      where.product_id = productId;
    } else {
      where.product_id = null;
    }

    let room = await this.roomRepository.findOne({
      where,
      relations: ['messages'],
    });

    if (!room) {
      const newRoom = this.roomRepository.create({
        customer_id: customerId,
        store_id: storeId,
        product_id: productId || undefined,
      });
      room = await this.roomRepository.save(newRoom) as ChatRoom;

      this.logger.log(
        `Nova sala de chat criada: ${room.id} (customer: ${customerId}, store: ${storeId})`,
      );
    }

    return room;
  }

  /**
   * Enviar mensagem
   */
  async sendMessage(
    roomId: string,
    senderId: string,
    content: string,
    mediaUrl?: string,
    documentUrl?: string,
  ) {
    const room = await this.roomRepository.findOne({
      where: { id: roomId },
      relations: ['store'],
    });

    if (!room) {
      throw new NotFoundException('Sala de chat não encontrada');
    }

    // Verificar se o remetente é o customer ou o owner da loja
    const isCustomer = room.customer_id === senderId;
    const isStoreOwner =
      (room.store as Store)?.owner_id === senderId;

    if (!isCustomer && !isStoreOwner) {
      throw new ForbiddenException(
        'Sem permissão para enviar mensagens nesta sala',
      );
    }

    // Sanitizar conteúdo
    const sanitizedContent = content ? sanitizeHtml(content) : null;

    const message = this.messageRepository.create({
      room_id: roomId,
      sender_id: senderId,
      content: sanitizedContent,
      media_url: mediaUrl || undefined,
      document_url: documentUrl || undefined,
    } as any);

    const saved = await this.messageRepository.save(message);

    // Invalidar cache de mensagens
    await this.redisService.del(`chat:room:${roomId}:messages`);
    await this.redisService.del(`chat:room:${roomId}:messages:1`);

    const store = room.store as Store;
    const preview = (
      sanitizedContent ||
      (mediaUrl ? '[Imagem]' : '') ||
      (documentUrl ? '[Documento]' : '')
    ).slice(0, 120);

    // Resumo da conversa + contador de não lidas do destinatário
    await this.roomRepository.update(roomId, {
      last_message_text: preview,
      last_message_at: new Date(),
      last_sender_id: senderId,
    });
    await this.roomRepository.increment(
      { id: roomId },
      isCustomer ? 'store_unread_count' : 'customer_unread_count',
      1,
    );

    const recipientId = isCustomer ? store?.owner_id : room.customer_id;
    const unreadCount = isCustomer
      ? Number(room.store_unread_count ?? 0) + 1
      : Number(room.customer_unread_count ?? 0) + 1;
    const totalUnread = await this.countUnread(
      recipientId,
      isCustomer ? 'seller' : 'customer',
    );

    // Tempo real: notificar cliente e vendedor conectados à sala (sem reload)
    this.realtimeService.emitChatMessage(roomId, {
      ...saved,
      sender: { id: senderId },
    });

    // Tempo real: sala da loja (vendedor) ou sala pessoal (cliente), para
    // atualizar badges/lista de conversas mesmo fora da sala
    const targetRoom = isCustomer
      ? `store:${room.store_id}`
      : `user:${room.customer_id}`;

    this.realtimeService.emitToRoom(targetRoom, 'new_message', {
      room_id: roomId,
      store_id: room.store_id,
      message: saved,
      unread_count: unreadCount,
    });

    this.realtimeService.emitToRoom(targetRoom, 'unread_updated', {
      type: 'chat',
      room_id: roomId,
      unread_count: unreadCount,
      total_unread: totalUnread,
    });

    // Push quando a app está fechada/em segundo plano
    if (recipientId) {
      void this.notificationsService
        .sendChatMessage(recipientId, {
          room_id: roomId,
          store_id: room.store_id,
          title: isCustomer ? store?.name || 'Nova mensagem' : 'Nova mensagem',
          body: preview || 'Nova mensagem',
        })
        .catch((error: Error) =>
          this.logger.warn(`Push de chat falhou: ${error.message}`),
        );
    }

    this.logger.log(
      `Mensagem enviada na sala ${roomId} por ${senderId}`,
    );

    return saved;
  }

  /**
   * Listar mensagens de uma sala (com paginação e cache)
   */
  async getRoomMessages(
    roomId: string,
    userId: string,
    page = 1,
    limit = 50,
  ) {
    const room = await this.roomRepository.findOne({
      where: { id: roomId },
      relations: ['store'],
    });

    if (!room) {
      throw new NotFoundException('Sala de chat não encontrada');
    }

    // Verificar ownership
    const isCustomer = room.customer_id === userId;
    const isStoreOwner = (room.store as Store)?.owner_id === userId;

    if (!isCustomer && !isStoreOwner) {
      throw new ForbiddenException('Sem permissão para aceder esta sala');
    }

    const cacheKey = `chat:room:${roomId}:messages:${page}`;

    const cached = await this.redisService.get<any>(cacheKey);
    if (cached) return cached;

    // Buscar apenas mensagens não expiradas
    const [messages, total] = await this.messageRepository.findAndCount({
      where: {
        room_id: roomId,
        expires_at: MoreThan(new Date()),
      },
      relations: ['sender'],
      order: { created_at: 'ASC' },
      skip: (page - 1) * limit,
      take: limit,
    });

    const result = {
      data: messages,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };

    await this.redisService.set(cacheKey, result, this.CACHE_TTL);

    return result;
  }

  /**
   * Listar salas de chat do utilizador
   */
  async getMyRooms(userId: string, userType: string) {
    let rooms;

    if (userType === 'customer') {
      rooms = await this.roomRepository.find({
        where: { customer_id: userId },
        relations: ['store', 'product', 'messages'],
        order: { created_at: 'DESC' },
      });
    } else if (userType === 'seller') {
      // Buscar lojas do vendedor
      const stores = await this.storeRepository.find({
        where: { owner_id: userId },
        select: ['id'],
      });

      const storeIds = stores.map((s) => s.id);

      if (storeIds.length === 0) {
        return [];
      }

      rooms = await this.roomRepository
        .createQueryBuilder('room')
        .leftJoinAndSelect('room.store', 'store')
        .leftJoinAndSelect('room.product', 'product')
        .leftJoinAndSelect('room.messages', 'messages')
        .where('room.store_id IN (:...storeIds)', { storeIds })
        .orderBy('room.created_at', 'DESC')
        .getMany();
    }

    return rooms || [];
  }

  /**
   * Marcar mensagens como lidas
   */
  async markAsRead(roomId: string, userId: string) {
    const room = await this.roomRepository.findOne({
      where: { id: roomId },
      relations: ['store'],
    });

    if (!room) {
      throw new NotFoundException('Sala não encontrada');
    }

    const isCustomer = room.customer_id === userId;
    const isStoreOwner = (room.store as Store)?.owner_id === userId;

    if (!isCustomer && !isStoreOwner) {
      throw new ForbiddenException('Sem permissão para marcar esta sala como lida');
    }

    // Marcar todas as mensagens de outros utilizadores como lidas
    await this.messageRepository
      .createQueryBuilder()
      .update(Message)
      .set({ is_read: true })
      .where('room_id = :roomId', { roomId })
      .andWhere('sender_id != :userId', { userId })
      .andWhere('is_read = false')
      .execute();

    // Zerar o contador de não lidas do leitor
    await this.roomRepository.update(
      roomId,
      isCustomer ? { customer_unread_count: 0 } : { store_unread_count: 0 },
    );

    const totalUnread = await this.countUnread(
      userId,
      isCustomer ? 'customer' : 'seller',
    );

    // Tempo real: avisar a sala para limpar badges de "não lidas"
    this.realtimeService.emitChatRead(roomId, {
      room_id: roomId,
      reader_id: userId,
    });
    this.realtimeService.emitToRoom(
      isCustomer ? `user:${userId}` : `store:${room.store_id}`,
      'unread_updated',
      {
        type: 'chat',
        room_id: roomId,
        unread_count: 0,
        total_unread: totalUnread,
      },
    );

    return {
      message: 'Mensagens marcadas como lidas',
      unread_count: 0,
      total_unread: totalUnread,
    };
  }

  /**
   * Total de não lidas do utilizador (badge global) e por sala
   */
  async getUnreadSummary(userId: string, userType: string) {
    const isCustomer = userType === 'customer';
    const unreadColumn = isCustomer
      ? 'room.customer_unread_count'
      : 'room.store_unread_count';

    const query = this.roomRepository
      .createQueryBuilder('room')
      .select('room.id', 'room_id')
      .addSelect(unreadColumn, 'unread_count')
      .where(
        isCustomer
          ? 'room.customer_id = :userId'
          : 'room.store_id IN (SELECT id FROM stores WHERE owner_id = :userId)',
        { userId },
      )
      .andWhere(`${unreadColumn} > 0`)
      .orderBy('room.last_message_at', 'DESC', 'NULLS LAST');

    const rows = await query.getRawMany<{
      room_id: string;
      unread_count: string;
    }>();

    const rooms = rows.map((row) => ({
      room_id: row.room_id,
      unread_count: Number(row.unread_count),
    }));

    return {
      total_unread: rooms.reduce((sum, room) => sum + room.unread_count, 0),
      rooms,
    };
  }

  /**
   * Somar os contadores de não lidas de um participante
   */
  private async countUnread(
    userId: string | undefined,
    role: 'customer' | 'seller',
  ): Promise<number> {
    if (!userId) return 0;

    const query = this.roomRepository.createQueryBuilder('room').select(
      role === 'customer'
        ? 'COALESCE(SUM(room.customer_unread_count), 0)'
        : 'COALESCE(SUM(room.store_unread_count), 0)',
      'total',
    );

    if (role === 'customer') {
      query.where('room.customer_id = :userId', { userId });
    } else {
      query.where(
        'room.store_id IN (SELECT id FROM stores WHERE owner_id = :userId)',
        { userId },
      );
    }

    const row = await query.getRawOne<{ total: string }>();
    return Number(row?.total ?? 0);
  }

  /**
   * Eliminar mensagens expiradas (>72h)
   */
  async cleanupExpiredMessages(): Promise<number> {
    const result = await this.messageRepository.delete({
      expires_at: LessThan(new Date()),
    });

    if (result.affected && result.affected > 0) {
      this.logger.log(
        `${result.affected} mensagens expiradas eliminadas`,
      );
    }

    return result.affected || 0;
  }

  /**
   * Verificar se utilizador pertence à sala
   */
  async verifyRoomOwnership(roomId: string, userId: string): Promise<boolean> {
    const room = await this.roomRepository.findOne({
      where: { id: roomId },
      relations: ['store'],
    });

    if (!room) return false;

    return (
      room.customer_id === userId ||
      (room.store as Store)?.owner_id === userId
    );
  }
}
