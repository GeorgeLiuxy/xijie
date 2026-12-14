import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import ts from '../../node_modules/typescript/lib/typescript.js'

const source = await readFile(new URL('../src/chatReplyRhythm.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
})
const { replyParts } = await import('data:text/javascript,' + encodeURIComponent(outputText))

test('only an intentional blank line separates conversational beats', () => {
  for (const parts of [
    ['哈哈', '“橘主任”又在门口等你啦？'],
    ['你过了！', '等等。', '那我得叫你一声师傅了。'],
    ['You passed!', 'That parking spot finally gave in.'],
  ]) assert.deepEqual(replyParts(parts.join('\n\n'), ''), parts)
  for (const text of [
    '嗯。我在。你接着说。', '真的吗？！\n快说。', '一\n\n二\n\n三\n\n四', '好。\n\n', '好。\n\n\n晚安。',
    '看这，\n\n就是这个。', '好。\n\n……', '好。\n\n' + '长'.repeat(81), 'Hi!\n\n' + 'x'.repeat(121),
  ]) assert.equal(replyParts(text, ''), undefined, text)
})

test('respect formatted text, quotations and creative writing even when paragraphs are short', () => {
  for (const text of [
    '1. 跑步\n\n2. 喝水', '一、跑步\n\n二、喝水', '## Title\n\nText', '明月\n山巅\n\n故乡',
    '“今天好累\n\n我想休息。”', '“这是整句引文”\n\n晚安。', '我说“你别动！”\n\n他停下了。',
    '好。\n\nhttps://example.org/', '> 一句话\n\n好。',
  ]) assert.equal(replyParts(text, ''), undefined, text)
  for (const prompt of ['给我一首诗', '写一句祝福', '帮我写个留言', '翻译成英文', 'Write a note', 'List two ideas'])
    assert.equal(replyParts('你好！\n\n一路顺风。', prompt), undefined, prompt)
})
