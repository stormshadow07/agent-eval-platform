import { MigrationInterface } from 'typeorm';
import { Init1763000000000 } from './1763000000000-Init';
import { HermesAdapter1763100000000 } from './1763100000000-HermesAdapter';
import { Review1763200000000 } from './1763200000000-Review';
import { RecomputeCosts1763300000000 } from './1763300000000-RecomputeCosts';

export const MIGRATIONS: Array<new () => MigrationInterface> = [
  Init1763000000000,
  HermesAdapter1763100000000,
  Review1763200000000,
  RecomputeCosts1763300000000,
];
