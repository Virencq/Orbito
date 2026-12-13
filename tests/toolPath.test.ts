import { expect, it } from 'vitest'
import { readTarget } from '../src/utils/toolPath'

it('uses only reported filesystem paths, including ACP locations', () => {
  expect(readTarget({}, [{path:'E:/project'}])).toBe('E:/project')
  expect(readTarget('{"file_path":"report.md"}')).toBe('report.md')
  expect(readTarget({filePath:'readme.md'}, [{path:'other'}])).toBe('readme.md')
  expect(readTarget({path:'https://example.com/?token=secret'})).toBeUndefined()
  expect(readTarget({command:'dir', token:'secret'})).toBeUndefined()
})
