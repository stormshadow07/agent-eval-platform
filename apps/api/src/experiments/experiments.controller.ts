import { Body, Controller, Get, HttpCode, MessageEvent, Param, Post, Query, Sse } from '@nestjs/common';
import { Observable, concat, defer, map } from 'rxjs';
import { ExperimentInput, TRIAL_STATUSES, experimentInputSchema, resumeBodySchema, startBodySchema } from '@evals/shared';
import { z } from 'zod';
import { ZodPipe } from '../common/errors';
import { EstimateService } from '../runner/estimate.service';
import { ProgressBus } from '../runner/progress-bus';
import { RunnerService } from '../runner/runner.service';
import { ExperimentExportService } from './experiment-export.service';
import { ExperimentsService } from './experiments.service';

const trialQuery = z.object({
  taskId: z.string().optional(),
  configId: z.string().optional(),
  status: z.enum(TRIAL_STATUSES).optional(),
});

@Controller()
export class ExperimentsController {
  constructor(
    private readonly svc: ExperimentsService,
    private readonly runner: RunnerService,
    private readonly bus: ProgressBus,
    private readonly estimates: EstimateService,
    private readonly exporter: ExperimentExportService,
  ) {}

  @Get('experiments') list() {
    return this.svc.list();
  }
  @Post('experiments') create(@Body(new ZodPipe(experimentInputSchema)) body: ExperimentInput) {
    return this.svc.create(body);
  }
  @Post('experiments/import') @HttpCode(200) import(@Body() body: unknown) {
    return this.exporter.import(body);
  }
  @Get('experiments/:id/export') export(@Param('id') id: string) {
    return this.exporter.export(id);
  }
  @Get('experiments/:id') get(@Param('id') id: string) {
    return this.svc.get(id);
  }
  @Post('experiments/:id/start') @HttpCode(200) start(
    @Param('id') id: string,
    @Body(new ZodPipe(startBodySchema)) body: z.infer<typeof startBodySchema>,
  ) {
    return this.runner.start(id, body);
  }
  @Post('experiments/:id/cancel') @HttpCode(200) cancel(@Param('id') id: string) {
    return this.runner.cancel(id);
  }
  @Post('experiments/:id/resume') @HttpCode(200) resume(
    @Param('id') id: string,
    @Body(new ZodPipe(resumeBodySchema)) body: z.infer<typeof resumeBodySchema>,
  ) {
    return this.runner.resume(id, body);
  }
  @Get('experiments/:id/estimate') estimate(@Param('id') id: string) {
    return this.estimates.estimate(id);
  }
  @Get('experiments/:id/trials') trials(@Param('id') id: string, @Query(new ZodPipe(trialQuery)) q: z.infer<typeof trialQuery>) {
    return this.svc.trials(id, q);
  }
  @Get('experiments/:id/skill-usage') skillUsage(@Param('id') id: string) {
    return this.svc.skillUsage(id);
  }
  @Get('trials/:id') trial(@Param('id') id: string) {
    return this.svc.trialDetail(id);
  }

  /** SSE: a `progress` snapshot on connect, then `progress` and `trial` messages as trials change state. */
  @Sse('experiments/:id/stream')
  stream(@Param('id') id: string): Observable<MessageEvent> {
    const first = defer(async () => ({ experimentId: id, event: 'progress' as const, data: await this.runner.snapshot(id) }));
    return concat(first, this.bus.stream(id)).pipe(map((m) => ({ type: m.event, data: m.data })));
  }
}
