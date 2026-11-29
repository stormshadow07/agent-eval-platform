import { Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config';
import { AnthropicJudgeProvider, JUDGE_PROVIDER, JudgeProvider } from './judge.provider';
import { ScoringService } from './scoring';
import { commandScorer } from './scorers/command.scorer';
import { fileScorer } from './scorers/file.scorer';
import { jsonMatchScorer } from './scorers/json-match.scorer';
import { LlmJudgeScorer } from './scorers/llm-judge.scorer';
import { containsScorer, exactScorer, regexScorer } from './scorers/text.scorers';
import { trajectoryScorer } from './scorers/trajectory.scorer';

/** All scorers, with the judge scorer bound to the pinned judge model. */
export function buildScoringService(cfg: Pick<AppConfig, 'judge'>, judge: JudgeProvider): ScoringService {
  return new ScoringService([
    exactScorer,
    containsScorer,
    regexScorer,
    jsonMatchScorer,
    fileScorer,
    commandScorer,
    trajectoryScorer,
    new LlmJudgeScorer(judge, cfg.judge.model),
  ]);
}

@Module({
  providers: [
    { provide: JUDGE_PROVIDER, useFactory: () => new AnthropicJudgeProvider() },
    {
      provide: ScoringService,
      inject: [APP_CONFIG, JUDGE_PROVIDER],
      useFactory: (cfg: AppConfig, judge: JudgeProvider) => buildScoringService(cfg, judge),
    },
  ],
  exports: [ScoringService, JUDGE_PROVIDER],
})
export class ScoringModule {}
