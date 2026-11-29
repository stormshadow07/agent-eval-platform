import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { buildAppModule } from './app.module';
import { testConfig } from './testing/harness.test-util';

const DEMO_ROOT = `${__dirname}/../../../task-sets`;

describe('HTTP API', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [buildAppModule(testConfig({ taskSetsDir: DEMO_ROOT, hermesBin: '/nonexistent/hermes' }))],
    }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    http = request(app.getHttpServer());
  });
  afterAll(() => app.close());

  it('GET /api/health reports adapter, hermes availability and key presence without leaking the key', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-secret';
    const res = await http.get('/api/health').expect(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      adapter: 'mock',
      database: 'ok',
      providerKeySet: true,
      hermes: { available: false, version: null },
    });
    expect(JSON.stringify(res.body)).not.toContain('sk-test-secret');
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('uses one error shape for validation errors and missing resources', async () => {
    const bad = await http.post('/api/configs').send({ name: 'x' }).expect(400);
    expect(bad.body).toMatchObject({ statusCode: 400, error: { code: 'VALIDATION_FAILED', message: expect.any(String) } });
    expect(bad.body.error.details.length).toBeGreaterThan(0);
    const missing = await http.get('/api/experiments/nope').expect(404);
    expect(missing.body).toEqual({ statusCode: 404, error: { code: 'NOT_FOUND', message: 'Experiment nope not found' } });
    const route = await http.get('/api/nothing-here').expect(404);
    expect(route.body.error.code).toBeDefined();
  });

  it('syncs the demo set, creates a configuration pair and an experiment, runs it on the mock adapter', async () => {
    const sync = await http.post('/api/task-sets/sync').expect(200);
    const demo = sync.body.synced.find((s: { key: string }) => s.key === 'demo');
    expect(demo.tasks).toBeGreaterThanOrEqual(5);

    const a = await http
      .post('/api/configs')
      .send({ name: 'baseline', model: 'claude-haiku-4-5', toolsets: ['terminal', 'file'] })
      .expect(201);
    const b = await http
      .post('/api/configs')
      .send({ name: 'skills', model: 'claude-haiku-4-5', toolsets: ['terminal', 'file', 'skills'], skills: ['catalog-extraction-rules'] })
      .expect(201);
    await http
      .post('/api/configs')
      .send({ name: 'again', model: 'claude-haiku-4-5', toolsets: ['file', 'terminal'] })
      .expect(200);

    const created = await http
      .post('/api/experiments')
      .send({
        name: 'demo',
        taskSetId: demo.id,
        baselineConfigId: a.body.id,
        configIds: [b.body.id],
        repeats: 3,
        concurrency: 4,
        budgetUsd: 1,
        seed: 3,
      })
      .expect(201);
    expect(created.body.trialCount).toBe(demo.tasks * 2 * 3);

    const started = await http.post(`/api/experiments/${created.body.id}/start`);
    if (started.status !== 200) throw new Error(JSON.stringify(started.body));
    await http.post(`/api/experiments/${created.body.id}/start`).expect(409);
    const t0 = Date.now();
    for (;;) {
      const e = await http.get(`/api/experiments/${created.body.id}`).expect(200);
      if (e.body.status === 'completed') {
        expect(e.body.counts).toMatchObject({ total: created.body.trialCount, pending: 0, running: 0 });
        expect(e.body.counts.scored + e.body.counts.infra_error).toBe(created.body.trialCount);
        break;
      }
      if (Date.now() - t0 > 20_000) throw new Error('experiment did not complete');
      await new Promise((r) => setTimeout(r, 20));
    }

    const trials = await http.get(`/api/experiments/${created.body.id}/trials?status=scored`).expect(200);
    expect(trials.body.length).toBeGreaterThan(0);
    const detail = await http.get(`/api/trials/${trials.body[0].id}`).expect(200);
    expect(detail.body.events.length).toBeGreaterThan(2);
    expect(detail.body.scoreResults[0].reason).toEqual(expect.any(String));
    await http.get(`/api/experiments/${created.body.id}/trials?status=bogus`).expect(400);

    const cmp = await http.get(`/api/experiments/${created.body.id}/comparison?metric=pass_rate`).expect(200);
    expect(cmp.body.metrics).toHaveLength(1);
    expect(cmp.body.metrics[0].comparisons[0]).toMatchObject({
      configId: b.body.id,
      pairedTasks: expect.any(Number),
      verdict: expect.any(String),
      summary: expect.any(String),
    });
    const badMetric = await http.get(`/api/experiments/${created.body.id}/comparison?metric=vibes`).expect(400);
    expect(badMetric.body.error.code).toBe('VALIDATION_FAILED');
    await http.get(`/api/experiments/nope/comparison`).expect(404);
    const est = await http.get(`/api/experiments/${created.body.id}/estimate`).expect(200);
    expect(est.body).toMatchObject({ adapter: 'mock', pendingTrials: 0 });
  });
});

describe('API token', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [
        buildAppModule(testConfig({ taskSetsDir: DEMO_ROOT, hermesBin: '/nonexistent/hermes', apiToken: 'secret-token-1234567890' })),
      ],
    }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });
  afterAll(() => app.close());

  it('refuses every request without the right token, in the common error shape, and accepts the right one', async () => {
    const http = request(app.getHttpServer());
    for (const p of ['/api/health', '/api/experiments', '/api/task-sets', '/api/configs']) {
      const res = await http.get(p).expect(401);
      expect(res.body).toMatchObject({ statusCode: 401, error: { code: 'UNAUTHORIZED' } });
    }
    await http.post('/api/task-sets/sync').expect(401);
    await http.get('/api/health').set('x-api-token', 'wrong-token-1234567890').expect(401);
    await http.get('/api/health').set('x-api-token', 'secret-token-1234567890').expect(200);
  });
});
