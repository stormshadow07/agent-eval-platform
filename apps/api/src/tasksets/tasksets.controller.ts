import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { TaskSetsService } from './tasksets.service';

@Controller('task-sets')
export class TaskSetsController {
  constructor(private readonly svc: TaskSetsService) {}

  @Get() list() {
    return this.svc.list();
  }
  @Post('sync') @HttpCode(200) sync() {
    return this.svc.sync();
  }
  @Get(':id') get(@Param('id') id: string) {
    return this.svc.get(id);
  }
}
