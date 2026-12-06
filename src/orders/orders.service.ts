import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, DataSource } from 'typeorm';

import { Order } from './entities/order.entity.js';
import { OrderItem } from './entities/order-item.entity.js';
import { Product } from '../products/entities/product.entity.js';
import { ProductVariant } from '../products/entities/product-variant.entity.js';
import { Store } from '../stores/entities/store.entity.js';
import { CampaignProduct } from '../promotions/entities/campaign-product.entity.js';
import { PromotionalCampaign } from '../promotions/entities/promotional-campaign.entity.js';
import { Delivery } from '../deliveries/entities/delivery.entity.js';
import { RedisService } from '../common/redis/redis.service.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { RealtimeService } from '../deliveries/realtime/realtime.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(Order)
    private readonly orderRepository: Repository<Order>,
    @InjectRepository(OrderItem)
    private readonly orderItemRepository: Repository<OrderItem>,
    @InjectRepository(Product)
    private readonly productRepository: Repository<Product>,
    @InjectRepository(ProductVariant)
    private readonly variantRepository: Repository<ProductVariant>,
    @InjectRepository(Store)
    private readonly storeRepository: Repository<Store>,
    @InjectRepository(CampaignProduct)
    private readonly campaignProductRepository: Repository<CampaignProduct>,
    @InjectRepository(Delivery)
    private readonly deliveryRepository: Repository<Delivery>,
    private readonly redisService: RedisService,
    private readonly dataSource: DataSource,
    private readonly realtimeService: RealtimeService,
    private readonly notificationsService: NotificationsService,
  ) {}

  /**
   * Gerar número do pedido sequencial: PED-2026-0001
   */
  private async generateOrderNumber(): Promise<string> {
    const year = new Date().getFullYear();

    const result = await this.orderRepository
      .createQueryBuilder('order')
      .where('order.order_number LIKE :pattern', { pattern: `PED-${year}-%` })
      .withDeleted()
      .orderBy('order.order_number', 'DESC')
      .limit(1)
      .getOne();

    const lastNumber = result
      ? parseInt(result.order_number.split('-')[2], 10)
      : 0;

    const next = (lastNumber + 1).toString().padStart(4, '0');
    return `PED-${year}-${next}`;
  }

  /**
   * Buscar preço promocional ativo para um produto (campanha ativa agora)
   */
  private async getActivePromotionalPrice(
    productIds: string[],
  ): Promise<Map<string, number>> {
    if (productIds.length === 0) return new Map();

    const now = new Date();
    const campaignProducts = await this.campaignProductRepository
      .createQueryBuilder('cp')
      .innerJoin(
        PromotionalCampaign,
        'campaign',
        'campaign.id = cp.campaign_id',
      )
      .where('cp.product_id IN (:...productIds)', { productIds })
      .andWhere('campaign.is_active = :isActive', { isActive: true })
      .andWhere('campaign.starts_at <= :now', { now })
      .andWhere('campaign.ends_at >= :now', { now })
      .getMany();

    const priceMap = new Map<string, number>();
    for (const cp of campaignProducts) {
      // Menor preço promocional vence em caso de múltiplas campanhas
      const current = priceMap.get(cp.product_id);
      if (current === undefined || cp.promotional_price < current) {
        priceMap.set(cp.product_id, cp.promotional_price);
      }
    }

    return priceMap;
  }

  /**
   * Criar pedido (checkout do cliente para entrega em casa)
   * - Preços calculados no servidor (nunca confiar no cliente)
   * - Aplica preço promocional se houver campanha ativa ("Sextou")
   * - Valida estoque
   */
  async create(createOrderDto: CreateOrderDto, customerId: string) {
    const { store_id, items, delivery_address, delivery_latitude, delivery_longitude, delivery_notes } =
      createOrderDto;

    // 1. Validar loja ativa
    const store = await this.storeRepository.findOne({
      where: { id: store_id, status: 'active' },
    });

    if (!store) {
      throw new NotFoundException('Loja não encontrada ou não está ativa');
    }

    // 2. Carregar produtos e validar
    const productIds = items.map((i) => i.product_id);
    const products = await this.productRepository.find({
      where: { id: In(productIds), store_id, is_active: true },
    });

    if (products.length !== productIds.length) {
      throw new BadRequestException(
        'Um ou mais produtos não existem, estão inativos ou não pertencem a esta loja',
      );
    }

    const productMap = new Map(products.map((p) => [p.id, p]));

    // 2.1 Carregar variantes pedidas (validação de pertença/estoque)
    const variantIds = items
      .map((item) => item.variant_id)
      .filter((id): id is string => !!id);

    const variants = variantIds.length
      ? await this.variantRepository.find({
          where: { id: In(variantIds) },
        })
      : [];

    const variantMap = new Map(variants.map((variant) => [variant.id, variant]));

    // 3. Preços promocionais ativos
    const promoPrices = await this.getActivePromotionalPrice(productIds);

    // 4. Calcular valores e validar estoque (transação)
    const createdOrder = await this.dataSource.transaction(async (manager) => {
      let subtotal = 0;
      const orderItems: OrderItem[] = [];

      for (const item of items) {
        const product = productMap.get(item.product_id)!;

        // Fase 3: alugueres e serviços têm fluxos próprios
        if (product.product_type === 'rental' || product.product_type === 'service') {
          throw new BadRequestException(
            'Produto do tipo rental/service não pode ser comprado no checkout. Use /rentals ou /service-bookings',
          );
        }

        // Variante (tamanho/cor/adicional) — deve ser ativa e do produto
        let variant: ProductVariant | null = null;
        if (item.variant_id) {
          variant = variantMap.get(item.variant_id) ?? null;

          if (!variant || variant.product_id !== product.id) {
            throw new BadRequestException(
              'Variante não pertence a este produto',
            );
          }

          if (!variant.is_active) {
            throw new BadRequestException('Variante indisponível');
          }
        }

        // Com variante, o estoque vendável é o da variante
        const availableStock = variant
          ? Number(variant.stock_quantity)
          : Number(product.stock_quantity);

        if (availableStock < item.quantity) {
          throw new BadRequestException(
            variant
              ? `Estoque insuficiente para a variante: ${variant.name}`
              : `Estoque insuficiente para o produto: ${product.title}`,
          );
        }

        // Preço promocional tem prioridade; adicional da variante é somado
        const basePrice =
          promoPrices.get(product.id) ?? Number(product.price);
        const unitPrice = Number(
          (basePrice + Number(variant?.additional_price ?? 0)).toFixed(2),
        );

        const totalPrice = Number((unitPrice * item.quantity).toFixed(2));
        subtotal += totalPrice;

        orderItems.push(
          this.orderItemRepository.create({
            product_id: product.id,
            variant_id: variant?.id ?? null,
            special_instructions: item.special_instructions || null,
            quantity: item.quantity,
            unit_price: unitPrice,
            total_price: totalPrice,
          }),
        );

        // Baixar estoque (variante quando existir, senão o produto)
        if (variant) {
          await manager
            .createQueryBuilder()
            .update(ProductVariant)
            .set({
              stock_quantity: () => `stock_quantity - ${item.quantity}`,
            })
            .where('id = :id', { id: variant.id })
            .execute();
        } else {
          await manager
            .createQueryBuilder()
            .update(Product)
            .set({ stock_quantity: () => `stock_quantity - ${item.quantity}` })
            .where('id = :id', { id: product.id })
            .execute();
        }
      }

      // Frete: usa shipping_cost do produto quando 'paid'
      let shippingCost = 0;
      for (const item of items) {
        const product = productMap.get(item.product_id)!;
        if (product.shipping_type === 'paid') {
          shippingCost = Math.max(shippingCost, Number(product.shipping_cost));
        }
      }

      const orderNumber = await this.generateOrderNumber();

      const order = this.orderRepository.create({
        order_number: orderNumber,
        customer_id: customerId,
        store_id,
        delivery_address,
        delivery_latitude,
        delivery_longitude,
        delivery_notes: delivery_notes || null,
        subtotal: Number(subtotal.toFixed(2)),
        shipping_cost: shippingCost,
        total_amount: Number((subtotal + shippingCost).toFixed(2)),
        status: 'pending',
      });

      const savedOrder = await manager.save(Order, order);

      for (const item of orderItems) {
        item.order_id = savedOrder.id;
      }
      await manager.save(OrderItem, orderItems);

      this.logger.log(`Pedido ${savedOrder.order_number} criado por ${customerId}`);

      return {
        ...savedOrder,
        items: orderItems.map((item) => ({
          ...item,
          variant_name: item.variant_id
            ? variantMap.get(item.variant_id)?.name ?? null
            : null,
        })),
      };
    });

    // Tempo real + push para a loja (badge de novos pedidos)
    await this.notifyStoreNewOrder(store, createdOrder);

    return createdOrder;
  }

  /**
   * Notificar a loja de um novo pedido (Socket.io + push)
   */
  private async notifyStoreNewOrder(store: Store, order: any): Promise<void> {
    try {
      const unreadCount = await this.countStoreUnseenOrders(store.id);
      const payload = {
        order_id: order.id,
        order_number: order.order_number,
        customer_id: order.customer_id,
        total_amount: order.total_amount,
        created_at: order.created_at,
        unread_count: unreadCount,
      };

      this.realtimeService.emitToRoom(`store:${store.id}`, 'new_order', payload);
      this.realtimeService.emitToRoom(`store:${store.id}`, 'unread_updated', {
        type: 'order',
        unread_count: unreadCount,
      });

      if (store.owner_id) {
        void this.notificationsService
          .sendNewOrder(store.owner_id, payload)
          .catch((error: Error) =>
            this.logger.warn(`Push de novo pedido falhou: ${error.message}`),
          );
      }
    } catch (error) {
      this.logger.warn(
        `Falha ao notificar novo pedido ${order?.order_number}: ${(error as Error).message}`,
      );
    }
  }

  private countStoreUnseenOrders(storeId: string): Promise<number> {
    return this.orderRepository.count({
      where: { store_id: storeId, is_seen_by_store: false },
    });
  }

  /**
   * Contador de pedidos não vistos pela loja (badge)
   */
  async getStoreUnreadCount(userId: string) {
    const storeId = await this.resolveStoreId(userId);
    const unreadCount = await this.countStoreUnseenOrders(storeId);

    return { store_id: storeId, unread_count: unreadCount };
  }

  /**
   * Marcar todos os pedidos da loja como vistos (ao abrir a lista)
   */
  async markStoreOrdersSeen(userId: string) {
    const storeId = await this.resolveStoreId(userId);

    await this.orderRepository.update(
      { store_id: storeId, is_seen_by_store: false },
      { is_seen_by_store: true, seen_by_store_at: new Date() },
    );

    this.realtimeService.emitToRoom(`store:${storeId}`, 'unread_updated', {
      type: 'order',
      unread_count: 0,
    });

    return { store_id: storeId, unread_count: 0 };
  }

  /**
   * Marcar um pedido como visto (ao abrir o pedido)
   */
  async markOrderSeen(orderId: string, userId: string, userType: string) {
    const order = await this.orderRepository.findOne({
      where: { id: orderId },
      relations: ['store'],
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    const isOwner = (order.store as any)?.owner_id === userId;
    if (!isOwner && userType !== 'admin') {
      throw new ForbiddenException('Sem permissão para marcar este pedido');
    }

    if (!order.is_seen_by_store) {
      order.is_seen_by_store = true;
      order.seen_by_store_at = new Date();
      await this.orderRepository.update(order.id, {
        is_seen_by_store: true,
        seen_by_store_at: order.seen_by_store_at,
      });
    }

    const unreadCount = await this.countStoreUnseenOrders(order.store_id);
    this.realtimeService.emitToRoom(`store:${order.store_id}`, 'unread_updated', {
      type: 'order',
      unread_count: unreadCount,
    });

    return { order_id: order.id, unread_count: unreadCount };
  }

  /**
   * Confirmar pedido (vendedor) - cria automaticamente a entrega
   */
  async confirm(orderId: string, userId: string, userType: string) {
    const order = await this.orderRepository.findOne({
      where: { id: orderId },
      relations: ['store'],
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    // Apenas a loja do pedido (ou admin) pode confirmar
    const isStoreOwner = (order.store as any).owner_id === userId;
    if (!isStoreOwner && userType !== 'admin') {
      throw new ForbiddenException('Sem permissão para confirmar este pedido');
    }

    if (order.status !== 'pending') {
      throw new BadRequestException(
        `Pedido não pode ser confirmado no estado atual: ${order.status}`,
      );
    }

    const store = order.store as Store;

    if (!store.address || store.latitude == null || store.longitude == null) {
      throw new BadRequestException(
        'Loja não possui endereço/coordenadas de pickup configurados',
      );
    }

    order.status = 'confirmed';
    await this.orderRepository.save(order);

    // Despacho para entrega: criar registro em deliveries com dados da loja (pickup)
    const delivery = this.deliveryRepository.create({
      store_id: order.store_id,
      customer_id: order.customer_id,
      order_id: order.id,
      pickup_address: store.address,
      pickup_latitude: store.latitude,
      pickup_longitude: store.longitude,
      delivery_address: order.delivery_address,
      delivery_latitude: order.delivery_latitude,
      delivery_longitude: order.delivery_longitude,
      status: 'pending',
      fee: Number(order.shipping_cost),
    });

    const savedDelivery = await this.deliveryRepository.save(delivery);

    this.logger.log(`Pedido ${order.order_number} confirmado - entrega ${savedDelivery.id} criada`);

    return {
      message: 'Pedido confirmado. Entrega criada com sucesso.',
      order,
      delivery: savedDelivery,
    };
  }

  /**
   * Atualizar status do pedido
   */
  async updateStatus(
    orderId: string,
    status: 'preparing' | 'out_for_delivery' | 'delivered' | 'cancelled',
    userId: string,
    userType: string,
  ) {
    const order = await this.orderRepository.findOne({
      where: { id: orderId },
      relations: ['store'],
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    const isStoreOwner = (order.store as any).owner_id === userId;
    const isCustomer = order.customer_id === userId;

    // Cliente só pode cancelar; loja/admin pode tudo
    if (!isStoreOwner && userType !== 'admin' && !(isCustomer && status === 'cancelled')) {
      throw new ForbiddenException('Sem permissão para alterar este pedido');
    }

    if (isCustomer && status === 'cancelled' && order.status !== 'pending') {
      throw new BadRequestException(
        'Pedido só pode ser cancelado pelo cliente enquanto estiver pendente',
      );
    }

    order.status = status;
    await this.orderRepository.save(order);

    // Se cancelado e já existia entrega, cancelar entrega também
    if (status === 'cancelled') {
      await this.deliveryRepository.update(
        { order_id: order.id, status: 'pending' },
        { status: 'cancelled' },
      );
    }

    this.logger.log(`Pedido ${order.order_number} -> ${status} (por ${userId})`);

    return order;
  }

  /**
   * Listar pedidos do cliente autenticado
   */
  async findByCustomer(customerId: string, page = 1, limit = 20) {
    const [data, total] = await this.orderRepository.findAndCount({
      where: { customer_id: customerId },
      relations: ['items', 'store'],
      skip: (page - 1) * limit,
      take: limit,
      order: { created_at: 'DESC' },
    });

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Listar pedidos de uma loja (vendedor)
   */
  async findByStore(storeId: string, page = 1, limit = 20, status?: string) {
    const where: any = { store_id: storeId };
    if (status) where.status = status;

    const [data, total] = await this.orderRepository.findAndCount({
      where,
      relations: ['items', 'customer'],
      skip: (page - 1) * limit,
      take: limit,
      order: { created_at: 'DESC' },
    });

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Listar todos os pedidos (Admin)
   */
  async findAll(page = 1, limit = 20, status?: string) {
    const where: any = {};
    if (status) where.status = status;

    const [data, total] = await this.orderRepository.findAndCount({
      where,
      relations: ['items', 'store', 'customer'],
      skip: (page - 1) * limit,
      take: limit,
      order: { created_at: 'DESC' },
    });

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Obter pedido por ID com validação de acesso
   */
  async findOne(orderId: string, userId: string, userType: string) {
    const order = await this.orderRepository.findOne({
      where: { id: orderId },
      relations: ['items', 'store', 'customer'],
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    const isOwner = (order.store as any).owner_id === userId;
    const isCustomer = order.customer_id === userId;

    if (!isOwner && !isCustomer && userType !== 'admin') {
      throw new ForbiddenException('Sem permissão para ver este pedido');
    }

    // Abrir o pedido na loja marca-o como visto (limpa o badge)
    if (isOwner && !order.is_seen_by_store) {
      order.is_seen_by_store = true;
      order.seen_by_store_at = new Date();
      await this.orderRepository.update(order.id, {
        is_seen_by_store: true,
        seen_by_store_at: order.seen_by_store_at,
      });

      const unreadCount = await this.countStoreUnseenOrders(order.store_id);
      this.realtimeService.emitToRoom(
        `store:${order.store_id}`,
        'unread_updated',
        { type: 'order', unread_count: unreadCount },
      );
    }

    return order;
  }

  /**
   * Resolver store_id do vendedor autenticado
   */
  async resolveStoreId(userId: string): Promise<string> {
    const cacheKey = `seller:store:${userId}`;

    const cached = await this.redisService.get<string>(cacheKey);
    if (cached) return cached;

    const store = await this.storeRepository.findOne({
      where: { owner_id: userId, status: 'active' },
    });

    if (!store) {
      throw new ForbiddenException(
        'Utilizador não possui uma loja ativa. Crie uma loja primeiro.',
      );
    }

    await this.redisService.set(cacheKey, store.id, 600);

    return store.id;
  }
}
