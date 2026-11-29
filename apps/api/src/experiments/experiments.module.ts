import { Module } from '@nestjs/common';
import { RunnerModule } from '../runner/runner.module';
import { ExperimentsController } from './experiments.controller';
import { ExperimentExportService } from './experiment-export.service';
import { ExperimentsService } from './experiments.service';

@Module({
  imports: [RunnerModule],
  controllers: [ExperimentsController],
  providers: [ExperimentsService, ExperimentExportService],
  exports: [ExperimentsService],
})
export class ExperimentsModule {}
