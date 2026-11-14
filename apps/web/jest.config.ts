/**
 * Jest config for the web workspace (FEAT-080).
 *
 * Scoped to `*.spec.ts` and `*.spec.tsx` files under src/. Pure modules
 * (no DOM/React) get the default node environment; component tests would
 * opt into jsdom later via `@jest-environment jsdom` pragma.
 *
 * `testPathIgnorePatterns` keeps `.next/` and `node_modules/` out of the
 * collection — Next.js puts compiled artefacts in `.next/` that can match
 * the spec regex.
 */

import type { Config } from 'jest';

const config: Config = {
  rootDir: '.',
  roots: ['<rootDir>/src'],
  testRegex: '.*\\.spec\\.tsx?$',
  testPathIgnorePatterns: ['<rootDir>/node_modules/', '<rootDir>/.next/'],
  moduleFileExtensions: ['js', 'json', 'ts', 'tsx'],
  transform: {
    '^.+\\.(t|j)sx?$': [
      'ts-jest',
      {
        tsconfig: {
          // ts-jest needs CommonJS for the runtime; the app build keeps ESM.
          module: 'commonjs',
          jsx: 'react-jsx',
          esModuleInterop: true,
          isolatedModules: true,
        },
        diagnostics: false,
      },
    ],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  // The limit only catches a hung test. Several sessions often run checks on this machine at
  // once, and component tests that took 2-3s alone failed the 5s default under that load.
  testTimeout: 30_000,
};

export default config;
