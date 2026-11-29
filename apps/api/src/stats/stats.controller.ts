import { Controller, Get, Param, Query } from '@nestjs/common';
import { comparisonQuerySchema } from '@evals/shared';
import type { z } from 'zod';
import { ZodPipe } from '../common/errors';
import { ComparisonService } from './comparison.service';

@Controller('experiments')
export class StatsController {
  constructor(private readonly svc: ComparisonService) {}

  /** Paired comparison of every other configuration against the baseline, per metric, with intervals and verdicts. */
  @Get(':id/comparison')
  comparison(@Param('id') id: string, @Query(new ZodPipe(comparisonQuerySchema)) q: z.infer<typeof comparisonQuerySchema>) {
    return this.svc.comparison(id, q);
  }
}
