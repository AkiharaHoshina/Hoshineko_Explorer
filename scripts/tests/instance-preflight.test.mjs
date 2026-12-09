/**
 * 单实例版本预检：纯文本工具单测。
 *
 * /proc 探测与系统对话框由 e2e 137 覆盖。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INSTANCE_LOCALES,
  formatInstanceMismatchMessage,
  instanceMismatchStrings,
  resolveInstanceLocale,
  resolveSystemLocale,
} from '../../dist-electron/instancePreflightText.js';

test('12 种语言的预检文案完整', () => {
  assert.equal(INSTANCE_LOCALES.length, 12);
  for (const locale of INSTANCE_LOCALES) {
    const strings = instanceMismatchStrings(locale);
    assert.ok(strings.message.includes('{new}'), `${locale} 缺少 {new}`);
    assert.ok(strings.message.includes('{old}'), `${locale} 缺少 {old}`);
    assert.ok(strings.kill && strings.cancel, `${locale} 按钮缺失`);
  }
});

test('预检 locale 归一化', () => {
  assert.equal(resolveInstanceLocale('auto'), 'en-US');
  assert.equal(resolveInstanceLocale('zh-CN'), 'zh-CN');
  assert.equal(resolveInstanceLocale('zh_CN'), 'zh-CN');
  assert.equal(resolveInstanceLocale('zh-Hant'), 'zh-TW');
  assert.equal(resolveInstanceLocale('ja'), 'ja-JP');
  assert.equal(resolveInstanceLocale('de-DE'), 'en-US');
});

test('预检消息占位符', () => {
  assert.equal(
    formatInstanceMismatchMessage('{old} -> {new}', '5.2.1016', '5.2.1015'),
    '5.2.1015 -> 5.2.1016',
  );
});

test('系统语言环境优先级与归一化', () => {
  assert.equal(
    resolveSystemLocale({ LANGUAGE: 'zh_CN:zh', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' }),
    'zh-CN',
  );
  assert.equal(resolveSystemLocale({ LC_ALL: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' }), 'zh-CN');
  assert.equal(resolveSystemLocale({ LC_MESSAGES: 'ja_JP.UTF-8' }), 'ja-JP');
  assert.equal(resolveSystemLocale({ LANG: 'C.UTF-8' }), '');
  assert.equal(resolveSystemLocale({}), '');
});
