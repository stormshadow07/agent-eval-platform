import { Module } from '@nestjs/common';
import { TaskSetsController } from './tasksets.controller';
import { TaskSetsService } from './tasksets.service';

@Module({ controllers: [TaskSetsController], providers: [TaskSetsService], exports: [TaskSetsService] })
export class TaskSetsModule {}
