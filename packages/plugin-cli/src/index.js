/**
 * 编程式 API（与 CLI 共用同一套实现）。
 *
 * @module @hoshineko/plugin-cli
 */
export { buildPlugin, loadConfig, listFiles } from './lib/build.js';
export { packPlugin, verifyZipEntries } from './lib/pack.js';
export { createPlugin, TEMPLATES } from './commands/create.js';
export { doctor } from './commands/doctor.js';
export { definePlugin, DEFAULT_EXTRA_FILES } from './config.js';
