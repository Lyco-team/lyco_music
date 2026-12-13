import { expect, it } from 'vitest'
import { buildSrt } from '../apps/desktop/src/lib/subtitles'
const lines = [
  {time:1.9999,text:'Hello',translation:'你好'},
  {time:3.025,text:'Sky'},
  {time:6,text:''},
  {time:9,text:'Moon',translation:'月亮'},
]
it('keeps exact millisecond boundaries, including gaps and final media duration',()=>{
  expect(buildSrt(lines,'translation',10)).toBe('1\r\n00:00:02,000 --> 00:00:03,025\r\n你好\r\n\r\n2\r\n00:00:09,000 --> 00:00:10,000\r\n月亮\r\n')
  expect(buildSrt(lines,'original')).toContain('00:00:03,025 --> 00:00:06,000\r\nSky')
  expect(buildSrt(lines,'bilingual')).toContain('Hello\r\n你好')
})
it('does not invent translations or overlapping cues',()=>{
  expect(buildSrt([{time:0,text:'ok'}],'translation')).toBe('')
  expect(buildSrt([{time:3601,text:'hello'}, {time:3601,text:'hello'}],'original')).toBe('1\r\n01:00:01,000 --> 01:00:06,000\r\nhello\r\n')
})
