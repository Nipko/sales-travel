import { Module } from '@nestjs/common';
import { ProviderCredentialsModule } from '../provider-credentials/provider-credentials.module.js';
import { TravelportProviderFactory } from './travelport.factory.js';

/** Factory de adapters Travelport por tenant (BYOC, sin credenciales de plataforma). */
@Module({
  imports: [ProviderCredentialsModule],
  providers: [TravelportProviderFactory],
  exports: [TravelportProviderFactory],
})
export class TravelportProviderModule {}
