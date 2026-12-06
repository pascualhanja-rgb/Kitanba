import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsUUID,
  MaxLength,
  IsUrl,
  IsDateString,
  IsBoolean,
  Matches,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * O frontend envia por vezes "" em campos opcionais. Converter para undefined
 * faz com que @IsOptional() os ignore em vez de falhar em @IsUUID()/@IsUrl().
 */
const emptyToUndefined = ({ value }: { value: unknown }) =>
  value === '' || value === null ? undefined : value;

/** Aceita UUID (schema com UUID) ou ID numérico (schema com SERIAL). */
const normalizeAdPlanId = ({ value }: { value: unknown }) =>
  typeof value === 'number'
    ? String(value)
    : typeof value === 'string'
      ? value.trim()
      : value;

const normalizeBoolean = ({ value }: { value: unknown }) => {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

export class CreateAdvertisementDto {
  @ApiProperty({
    example: '550e8400-e29b-41d4-a716-446655440000',
    description: 'ID do plano de publicidade (UUID ou ID numérico)',
  })
  @Transform(normalizeAdPlanId)
  @IsString()
  @IsNotEmpty()
  @Matches(
    /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,
    { message: 'ad_plan_id deve ser um UUID ou um ID numérico válido' },
  )
  ad_plan_id!: string;

  @ApiPropertyOptional({
    example: '550e8400-e29b-41d4-a716-446655440000',
    description: 'ID do produto associado (opcional)',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID()
  product_id?: string;

  @ApiProperty({
    example: 'Promoção de Verão - 50% OFF',
    description: 'Título do anúncio',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @ApiPropertyOptional({
    example: 'https://example.com/ad-banner.jpg',
    description: 'URL da mídia (imagem JPG/PNG, vídeo MP4, panfleto)',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({}, { message: 'media_url deve ser uma URL válida' })
  media_url?: string;

  @ApiPropertyOptional({
    example: 'https://example.com/promocao',
    description: 'URL de destino ao clicar no anúncio',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUrl({}, { message: 'target_url deve ser uma URL válida' })
  target_url?: string;

  @ApiProperty({
    example: '2026-10-01T00:00:00.000Z',
    description: 'Data de início do anúncio (formato ISO 8601)',
  })
  @Transform(emptyToUndefined)
  @IsDateString({}, { message: 'start_date deve ser uma data válida em formato ISO 8601' })
  @IsNotEmpty()
  start_date!: string;

  /**
   * Aceite apenas para compatibilidade com o frontend: a data final real é
   * calculada no servidor a partir de start_date + duration_days do plano.
   * Ver AdvertisementsService.create().
   */
  @ApiPropertyOptional({
    example: '2026-12-27T00:00:00.000Z',
    description:
      'Data de fim opcional (ignorada: a data final real é calculada pela duração do plano)',
  })
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsDateString({}, { message: 'end_date deve ser uma data válida em formato ISO 8601' })
  end_date?: string;

  @ApiPropertyOptional({
    example: true,
    description: 'Indica se o anúncio é em formato Reels (vídeo vertical)',
  })
  @Transform(normalizeBoolean)
  @IsOptional()
  @IsBoolean({ message: 'is_reels deve ser um booleano' })
  is_reels?: boolean;
}