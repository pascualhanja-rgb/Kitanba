import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';

import { ProfessionalSpecialtiesService } from './professional-specialties.service.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { User } from '../users/entities/user.entity.js';
import {
  CreateServiceQuoteRequestDto,
  UpdateServiceQuoteRequestDto,
  AcceptQuoteRequestDto,
  RejectQuoteRequestDto,
  ProviderQuoteRequestDto,
  QuoteStateChangeDto,
  ListQuoteRequestsQueryDto,
} from './dto/create-quote-request.dto.js';

/**
 * Grupo `/service-quote-requests`.
 *
 * Os três apps (cliente, vendedor e admin) partilham o mesmo prefixo, pelo que
 * as rotas vivem num único controller. O acesso é sempre autenticado
 * (JwtAuthGuard) e a autorização por posse/role é validada no service:
 * - cliente: vê/aceita/recusa os seus pedidos;
 * - seller: vê os pedidos da própria loja, envia propostas e gere o estado;
 * - admin: vê todos os pedidos e pode atualizar/aceitar/recusar qualquer um.
 */
@ApiTags('Service Quote Requests')
@Controller('service-quote-requests')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class ServiceQuoteRequestsController {
  constructor(
    private readonly service: ProfessionalSpecialtiesService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Criar solicitação de orçamento / visita técnica' })
  @ApiResponse({ status: 201, description: 'Solicitação criada' })
  @ApiResponse({ status: 400, description: 'Dados inválidos' })
  async createQuoteRequest(
    @Body() dto: CreateServiceQuoteRequestDto,
    @CurrentUser() user: User,
  ) {
    const quote = await this.service.createQuoteRequestForCustomer(
      user.id,
      dto,
    );

    return {
      id: quote.id,
      store_id: quote.store_id,
      specialty_id: quote.specialty_id,
      title: quote.title,
      description: quote.description,
      photo_url: quote.photo_url,
      address: quote.address,
      latitude: quote.latitude,
      longitude: quote.longitude,
      status: quote.status,
      created_at: quote.created_at,
    };
  }

  @Get()
  @ApiOperation({
    summary:
      'Listar pedidos de orçamento (admin: todos; cliente: os seus pedidos)',
  })
  @ApiResponse({ status: 200, description: 'Lista paginada' })
  async listQuoteRequests(
    @Query() query: ListQuoteRequestsQueryDto,
    @CurrentUser() user: User,
  ) {
    if (user.user_type === 'admin') {
      return this.service.listQuoteRequests(query);
    }

    return this.service.listQuoteRequests({
      ...query,
      customer_id: user.id,
    });
  }

  @Get('store/:storeId')
  @ApiOperation({ summary: 'Orçamentos recebidos pela loja (vendedor)' })
  @ApiResponse({ status: 200, description: 'Lista paginada de orçamentos' })
  @ApiResponse({ status: 403, description: 'Loja não pertence ao vendedor' })
  async listQuoteRequestsByStore(
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: ListQuoteRequestsQueryDto,
    @CurrentUser() user: User,
  ) {
    return this.service.getQuoteRequestsByStore(storeId, user.id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detalhes do pedido de orçamento' })
  @ApiResponse({ status: 200, description: 'Detalhes do orçamento' })
  @ApiResponse({ status: 403, description: 'Sem acesso a este pedido' })
  @ApiResponse({ status: 404, description: 'Pedido não encontrado' })
  async getQuoteRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
  ) {
    return this.service.getQuoteRequestById(id, user.id);
  }

  @Post(':id/accept')
  @ApiOperation({ summary: 'Aceitar orçamento e agendar visita' })
  @ApiResponse({ status: 200, description: 'Orçamento aceite' })
  @ApiResponse({ status: 400, description: 'Estado inválido para aceite' })
  async acceptQuoteRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptQuoteRequestDto,
    @CurrentUser() user: User,
  ) {
    return this.service.acceptQuoteRequest(id, user.id, dto);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Recusar orçamento' })
  @ApiResponse({ status: 200, description: 'Orçamento recusado' })
  @ApiResponse({ status: 400, description: 'Pedido já finalizado' })
  async rejectQuoteRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectQuoteRequestDto,
    @CurrentUser() user: User,
  ) {
    return this.service.rejectQuoteRequest(id, user.id, dto);
  }

  @Post(':id/quote')
  @ApiOperation({ summary: 'Enviar proposta de orçamento (vendedor)' })
  @ApiResponse({ status: 200, description: 'Proposta enviada' })
  @ApiResponse({ status: 400, description: 'Pedido não está pending' })
  @ApiResponse({ status: 403, description: 'Loja não é a responsável' })
  async providerSubmitQuote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProviderQuoteRequestDto,
    @CurrentUser() user: User,
  ) {
    return this.service.providerSubmitQuote(id, user.id, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Atualizar estado/agendamento do orçamento' })
  @ApiResponse({ status: 200, description: 'Orçamento atualizado' })
  @ApiResponse({ status: 403, description: 'Loja não é a responsável' })
  async updateQuoteRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateServiceQuoteRequestDto,
    @CurrentUser() user: User,
  ) {
    return this.service.updateQuoteRequest(id, user.id, dto);
  }

  @Post(':id/state')
  @ApiOperation({ summary: 'Iniciar ou completar orçamento (vendedor)' })
  @ApiResponse({ status: 200, description: 'Estado atualizado' })
  @ApiResponse({ status: 400, description: 'Estado inválido' })
  @ApiResponse({ status: 403, description: 'Loja não é a responsável' })
  async changeQuoteState(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: QuoteStateChangeDto,
    @CurrentUser() user: User,
  ) {
    return this.service.changeQuoteState(id, user.id, dto);
  }
}
