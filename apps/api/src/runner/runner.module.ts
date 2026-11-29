import { Module } from '@nestjs/common';
import { ScoringModule } from '../scoring/scoring.module';
import { AdapterRegistry } from './adapter-registry';
import { EstimateService } from './estimate.service';
import { ProgressBus } from './progress-bus';
import { RunnerService } from './runner.service';

@Module({
  imports: [ScoringModule],
  providers: [AdapterRegistry, ProgressBus, EstimateService, RunnerService],
  exports: [AdapterRegistry, ProgressBus, EstimateService, RunnerService],
})
export class RunnerModule {}
