import { Module } from '@nestjs/common';
import { RunnerModule } from '../runner/runner.module';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({ imports: [RunnerModule], controllers: [HealthController], providers: [HealthService] })
export class HealthModule {}
