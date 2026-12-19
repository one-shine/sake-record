// @vitest-environment node
import { formatDrankOn } from './formatDate.ts'

describe('formatDrankOn', () => {
  it('和文にして、月日の先頭の 0 を落とす', () => {
    expect(formatDrankOn('2020-03-04')).toBe('2020年3月4日')
  })

  it.each([[''], ['2020/03/04'], ['2020-3-4'], ['2020年春']])('形が違う値 %s はそのまま出す', (raw) => {
    expect(formatDrankOn(raw)).toBe(raw)
  })
})
