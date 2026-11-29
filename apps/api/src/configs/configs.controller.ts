import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AgentConfigInput, agentConfigInputSchema } from '@evals/shared';
import { ZodPipe } from '../common/errors';
import { ConfigsService } from './configs.service';

@Controller('configs')
export class ConfigsController {
  constructor(private readonly svc: ConfigsService) {}

  @Get() list() {
    return this.svc.list();
  }
  @Get(':id') get(@Param('id') id: string) {
    return this.svc.get(id);
  }
  /** 201 when created, 200 when an identical configuration already existed. */
  @Post() async create(@Body(new ZodPipe(agentConfigInputSchema)) body: AgentConfigInput, @Res({ passthrough: true }) res: Response) {
    const { config, created } = await this.svc.create(body);
    res.status(created ? 201 : 200);
    return config;
  }
}
