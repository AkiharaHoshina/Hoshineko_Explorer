/**
 * 单实例版本预检的纯文本工具（无 Electron 依赖，便于单测）。
 *
 * 新进程在请求单实例锁之前用系统对话框询问用户；渲染层 i18n 依赖
 * Vite 的 `import.meta.glob`，不能在主进程复用，因此这里维护 12 语言。
 */

/** 对话框文案。 */
export interface InstanceMismatchStrings {
  message: string;
  kill: string;
  cancel: string;
}

const STRINGS: Record<string, InstanceMismatchStrings> = {
  'en-US': {
    message: 'Another Hoshineko instance is already running.\n\nThe new instance is {new}; the running instance is {old}.',
    kill: 'Kill old instance',
    cancel: 'Cancel',
  },
  'zh-CN': {
    message: '另一个 Hoshineko 实例仍在运行。\n\n您启动的新实例是 {new}，正在运行的旧实例是 {old}。',
    kill: '杀死旧实例',
    cancel: '取消',
  },
  'zh-AC': {
    message: '另一个 Hoshineko 实例仍在运行。\n\n您启动的新实例是 {new}，正在运行的旧实例是 {old}。',
    kill: '杀死旧实例',
    cancel: '取消',
  },
  'zh-CT': {
    message: '另一個 Hoshineko 實例仍在執行。\n\n您啟動的新實例是 {new}，正在執行的舊實例是 {old}。',
    kill: '殺死舊實例',
    cancel: '取消',
  },
  'zh-HK': {
    message: '另一個 Hoshineko 實例仍在執行。\n\n您啟動的新實例是 {new}，正在執行的舊實例是 {old}。',
    kill: '殺死舊實例',
    cancel: '取消',
  },
  'zh-TW': {
    message: '另一個 Hoshineko 執行個體仍在執行。\n\n您啟動的新執行個體是 {new}，正在執行的舊執行個體是 {old}。',
    kill: '結束舊執行個體',
    cancel: '取消',
  },
  'ja-JP': {
    message: '別の Hoshineko インスタンスが実行中です。\n\n起動した新しいインスタンスは {new}、実行中の旧インスタンスは {old} です。',
    kill: '旧インスタンスを終了',
    cancel: 'キャンセル',
  },
  'ko-CN': {
    message: '다른 Hoshineko 인스턴스가 이미 실행 중입니다.\n\n새로 실행한 인스턴스는 {new}, 실행 중인 이전 인스턴스는 {old}입니다.',
    kill: '이전 인스턴스 종료',
    cancel: '취소',
  },
  'ko-KP': {
    message: '다른 Hoshineko 인스턴스가 이미 실행 중입니다.\n\n새로 실행한 인스턴스는 {new}, 실행 중인 이전 인스턴스는 {old}입니다.',
    kill: '이전 인스턴스 종료',
    cancel: '취소',
  },
  'ko-KR': {
    message: '다른 Hoshineko 인스턴스가 이미 실행 중입니다.\n\n새로 실행한 인스턴스는 {new}, 실행 중인 이전 인스턴스는 {old}입니다.',
    kill: '이전 인스턴스 종료',
    cancel: '취소',
  },
  'ru-UA': {
    message: 'Другой экземпляр Hoshineko уже запущен.\n\nНовый экземпляр — {new}, работающий старый экземпляр — {old}.',
    kill: 'Завершить старый экземпляр',
    cancel: 'Отмена',
  },
  'uk-UA': {
    message: 'Інший екземпляр Hoshineko уже запущено.\n\nНовий екземпляр — {new}, працюючий старий екземпляр — {old}.',
    kill: 'Завершити старий екземпляр',
    cancel: 'Скасувати',
  },
};

/** 支持的语言代码（单测/文档用）。 */
export const INSTANCE_LOCALES = Object.keys(STRINGS);

/**
 * 从进程环境读取系统语言（主进程在 app ready 之前 `app.getLocale()`
 * 可能只返回 en-US，不能作为 auto 的唯一来源）。
 *
 * 优先级遵循 GNU gettext：`LANGUAGE` → `LC_ALL` → `LC_MESSAGES` → `LANG`。
 *
 * @param env - 进程环境（通常 process.env）。
 * @returns 归一化前的语言代码；没有可用值时返回空串。
 */
export function resolveSystemLocale(env: Record<string, string | undefined>): string {
  for (const key of ['LANGUAGE', 'LC_ALL', 'LC_MESSAGES', 'LANG']) {
    const raw = env[key]?.trim();
    if (!raw) continue;
    const first = raw.split(':')[0].split('.')[0].replace(/_/g, '-');
    if (!first || first === 'C' || first === 'POSIX') continue;
    return first;
  }
  return '';
}

/**
 * 归一化语言代码：精确匹配 → 大小写/`_` 兼容 → 语言前缀 → en-US。
 *
 * @param raw - 配置里的 locale、'auto' 或 app.getLocale()。
 * @returns 映射表中的语言代码。
 */
export function resolveInstanceLocale(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim();
  if (!value || value === 'auto') return 'en-US';
  if (STRINGS[value]) return value;
  const normalized = value.replace(/_/g, '-').toLowerCase();
  const exact = INSTANCE_LOCALES.find((code) => code.toLowerCase() === normalized);
  if (exact) return exact;
  if (normalized.startsWith('zh-hant') || normalized.startsWith('zh-tw')) return 'zh-TW';
  if (normalized.startsWith('zh-hk')) return 'zh-HK';
  const language = normalized.split('-')[0];
  const prefix: Record<string, string> = {
    en: 'en-US',
    zh: 'zh-CN',
    ja: 'ja-JP',
    ko: 'ko-KR',
    ru: 'ru-UA',
    uk: 'uk-UA',
  };
  return prefix[language] ?? 'en-US';
}

/**
 * 取某语言的对话框文案。
 *
 * @param locale - 原始语言代码（可为 auto）。
 * @returns 文案对象。
 */
export function instanceMismatchStrings(locale: string | null | undefined): InstanceMismatchStrings {
  return STRINGS[resolveInstanceLocale(locale)];
}

/**
 * 填充版本占位符。
 *
 * @param template - 含 `{new}` / `{old}` 的模板。
 * @param newVersion - 新实例版本。
 * @param oldVersion - 旧实例版本。
 * @returns 最终消息。
 */
export function formatInstanceMismatchMessage(
  template: string,
  newVersion: string,
  oldVersion: string,
): string {
  return template.replaceAll('{new}', newVersion).replaceAll('{old}', oldVersion);
}
