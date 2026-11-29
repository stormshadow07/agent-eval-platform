/** @type {import('jest').Config} */
module.exports = {
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json', diagnostics: true }] },
  moduleNameMapper: { '^@evals/shared$': '<rootDir>/../../../packages/shared/src/index.ts' },
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/jest-setup.ts'],
};
