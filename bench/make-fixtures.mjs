#!/usr/bin/env node
/**
 * Generate the public replay data. Everything here is synthetic: the app name,
 * course, questions and options are placeholders. The structure (element count,
 * indentation, roles, boilerplate, action prefixes, stale error) matches a
 * real dsh-go screen so the compression and healing benchmarks stay meaningful
 * without publishing anyone's course content.
 *
 * Run: node bench/make-fixtures.mjs
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function screen(id, app, count, extra = {}) {
  const lines = [
    `屏幕 ${id} · ${app} · 横屏 · 键盘收起 · 共 ${count} 项`,
    '中部',
    '  [1] 单元 · 第 1 章 示例课程',
    '      [2] 按钮 返回   [3] 按钮 说明',
    '      列表 [4] 可左滑',
    '        [5] 标签 1 视频   [6] 标签 2 单元测验 · 已选',
    '      列表 [7] 可左滑',
    '        列表 [8] 可下滑',
    '          [9] 文本 进度',
    '          [10] 文本 单元   [11] 文本 单元测验',
    '          [12] 标题 示例标题',
    '          [13] 文本 未完成',
    '          [14] 文本 开始作答',
    '          [15] 文本 1.   [16] 文本 [多选题]',
    '          [17] 文本 示例题目：以下哪些选项属于示例特征？()',
    '          [18] 文本 A   [19] 文本 选项甲',
    '          [20] 文本 B   [21] 文本 选项乙',
    '          [22] 文本 C   [23] 文本 选项丙',
  ];
  if (count >= 24) lines.push('          [24] 文本 D   [25] 文本 选项丁');
  if (count >= 26) lines.push('          [26] 文本 保存');
  if (extra.stale) lines.push('          +[27] 文本 示例题目 2');
  return lines.slice(0, 2 + count).join('\n') +
    '\n截图上的数字是元素编号；tap_xy 用截图像素（1300×867）。' +
    '\n截图时间：18:55:41（系统截图时间戳，设备时钟）。';
}

const S1 = screen('s1', '示例应用', 23);
const S25 = screen('s25', '示例应用', 24);
const S39 = screen('s39', '示例应用', 24);
const S40 = screen('s40', '示例应用', 23);

const fixtures = [
  { call: 'mcp__phone__screen', args: '{"image":true}', text: S1, image: true, error: false },
  {
    call: 'mcp__phone__open',
    args: '{"app":"示例应用"}',
    text: `已尝试打开「示例应用」。请核对实际界面；系统调用返回不表示操作完成。\n\n${screen('s4', '示例应用', 23)}`,
    image: false,
    error: false,
  },
  {
    call: 'mcp__phone__collect',
    args: '{"list":8,"screen":"s4","until":"保存"}',
    text: '收集到 21 条（翻了 4 页，停下原因：找到了「保存」）：\n1. 单元\n2. 单元测验\n3. 示例标题\n4. 示例题目\n5. 选项甲\n6. 选项乙\n7. 选项丙\n8. 选项丁',
    image: false,
    error: false,
  },
  { call: 'mcp__phone__tap', args: '{"screen":"s4","id":19}', text: `已提交点击「选项甲」。\n\n${screen('s6', '示例应用', 23)}`, image: false, error: false },
  { call: 'mcp__phone__tap', args: '{"screen":"s6","id":20}', text: `已提交点击「选项乙」。\n\n${screen('s7', '示例应用', 23)}`, image: false, error: false },
  { call: 'mcp__phone__scroll', args: '{"direction":"up","id":8,"screen":"s7"}', text: `已提交向上滚动列表 [8]。\n\n${screen('s8', '示例应用', 24)}`, image: false, error: false },
  { call: 'mcp__phone__scroll', args: '{"direction":"up","id":8,"screen":"s8"}', text: `已提交向上滚动列表 [8]。\n\n${screen('s9', '示例应用', 24)}`, image: false, error: false },
  { call: 'mcp__phone__screen', args: '{"image":true}', text: S25, image: true, error: false },
  { call: 'mcp__phone__scroll', args: '{"direction":"up","id":8,"screen":"s25"}', text: `已提交向上滚动列表 [8]。\n\n${screen('s26', '示例应用', 25)}`, image: false, error: false },
  { call: 'mcp__phone__scroll', args: '{"direction":"up","id":8,"screen":"s26"}', text: `已提交向上滚动列表 [8]。\n\n${screen('s27', '示例应用', 25)}`, image: false, error: false },
  { call: 'mcp__phone__tap', args: '{"screen":"s27","id":19}', text: `已提交点击「选项甲」。\n\n${screen('s28', '示例应用', 24)}`, image: false, error: false },
  { call: 'mcp__phone__screen', args: '{"image":true}', text: S39, image: true, error: false },
  { call: 'mcp__phone__screen', args: '{"image":true}', text: S39, image: true, error: false },
  { call: 'mcp__phone__scroll', args: '{"direction":"up","id":8,"screen":"s39"}', text: 'Error: 屏幕 s39 已经过期，或者这个元素变了，没有执行。请重新观察后再操作。', image: false, error: true },
  { call: 'mcp__phone__screen', args: '{}', text: S40, image: false, error: false },
];

writeFileSync(`${root}test/fixtures.json`, JSON.stringify(fixtures, null, 1) + '\n');

let time = 1796295300000;
const events = fixtures.map((fixture, index) => {
  time += 1800 + (index % 5) * 700;
  return {
    tool: fixture.call,
    args: fixture.args,
    text: fixture.text,
    images: fixture.image ? [index === 11 || index === 12 ? 'sha256:synthetic-repeat' : `sha256:synthetic-${index}`] : [],
    error: fixture.error,
    time,
  };
});
writeFileSync(`${root}bench/session.json`, JSON.stringify(events, null, 1) + '\n');
console.log(`wrote ${fixtures.length} fixtures / ${events.length} events`);
