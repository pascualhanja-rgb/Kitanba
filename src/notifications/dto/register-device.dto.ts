import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RegisterDeviceDto {
  @ApiProperty({
    description: 'Token de registo FCM do dispositivo',
    example: 'fM...:APA91b...',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  token!: string;

  @ApiPropertyOptional({
    enum: ['web', 'android', 'ios'],
    default: 'web',
    description: 'Plataforma do dispositivo',
  })
  @IsOptional()
  @IsIn(['web', 'android', 'ios'])
  platform?: 'web' | 'android' | 'ios';
}
