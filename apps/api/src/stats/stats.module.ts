import { Module } from '@nestjs/common';
import { ComparisonService } from './comparison.service';
import { StatsController } from './stats.controller';

@Module({ controllers: [StatsController], providers: [ComparisonService], exports: [ComparisonService] })
export class StatsModule {}
