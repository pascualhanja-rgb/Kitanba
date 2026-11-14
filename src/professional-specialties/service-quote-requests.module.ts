import { Module } from '@nestjs/common';

import { ServiceQuoteRequestsController } from './service-quote-requests.controller.js';
import { ProfessionalSpecialtiesModule } from './professional-specialties.module.js';

@Module({
  imports: [ProfessionalSpecialtiesModule],
  controllers: [ServiceQuoteRequestsController],
})
export class ServiceQuoteRequestsModule {}
