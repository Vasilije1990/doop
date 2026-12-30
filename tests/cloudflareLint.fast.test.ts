import { rm } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { lint, scratchRepo } from './lintHarness.ts'

it('loads the Cloudflare preset while keeping Doop’s null checks and stricter test types', async () => {
  const scratch = await scratchRepo([
    ['shared/reducer.ts', 'export const copy = [1, 2].reduce((all, n) => all.concat(n), [] as number[])'],
    ['src/compare.ts', 'export const equal = (n: unknown) => n == 1'],
    ['src/missing.ts', 'export const missing = (n: unknown) => n == null'],
    ['tests/unsafe.test.ts', 'export const identity = (value: any) => value'],
  ])
  try {
    const reports = lint(path.join(scratch, 'repo'))
    expect(reports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ filename: 'shared/reducer.ts', code: 'quality(no-reduce-accumulator-copy)' }),
        expect.objectContaining({ filename: 'src/compare.ts', code: 'eslint(eqeqeq)' }),
        expect.objectContaining({ filename: 'tests/unsafe.test.ts', code: 'typescript(no-explicit-any)' }),
      ]),
    )
    expect(reports.filter((report) => report.filename === 'src/missing.ts')).toEqual([])
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
