/**
 * 插件版本门控（P0-A）。
 *
 * 只实现插件体系实际需要的 semver 子集，**不引入依赖**：
 * - 版本：`1`、`1.2`、`1.2.3`、`1.2.3.4`（宿主版本就是 4 段）；
 *   忽略预发布/构建后缀（`-beta.1` / `+build`）。
 * - 范围：`^`、`~`、`>=`、`<=`、`>`、`<`、`=`、裸版本、`*`/`x` 通配、
 *   `||`（或）、空格（与）、`1.2.3 - 2.0.0`（连字符范围）。
 * - 无法解析的范围一律视为不兼容（宁可拒绝也不放行未知格式）。
 *
 * 语义只用于「插件声明的范围 vs 宿主版本」，与 npm semver 的预发布规则不同：
 * 预发布版本在本实现里按去掉后缀后的数字比较。
 */

/** 兼容检查结果。 */
export interface CompatibilityResult {
  /** 是否兼容。 */
  ok: boolean;
  /** 不兼容原因（面向用户，含要求范围与当前版本）。 */
  message?: string;
  /** 兼容但需要提示的情况（例如缺少 engines 声明）。 */
  warning?: string;
}

/** 解析后的版本：数字段（长度不定，比较时补 0）。 */
type VersionParts = number[];

/**
 * 把版本字符串解析成数字段。
 *
 * @param input - 版本字符串（可带 `-pre` / `+build` 后缀）。
 * @returns 数字段；非法返回 null。
 */
export function parseVersion(input: string): VersionParts | null {
  const core = String(input).trim().replace(/[-+].*$/, '');
  if (!core) return null;
  const parts = core.split('.');
  const numbers: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    numbers.push(Number(part));
  }
  return numbers.length ? numbers : null;
}

/**
 * 按数字段比较两个版本（短的一方补 0）。
 *
 * @param a - 版本 A。
 * @param b - 版本 B。
 * @returns 负数/0/正数。
 */
function compareVersions(a: VersionParts, b: VersionParts): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left - right;
  }
  return 0;
}

/**
 * 解析范围里的一个版本片段（支持 `*`/`x` 通配）。
 *
 * @param text - 片段，如 `1.2`、`1.x`、`*`。
 * @returns 数字段与是否含通配；非法返回 null。
 */
function parseRangeVersion(text: string): { parts: VersionParts; wildcard: boolean } | null {
  const raw = text.trim();
  if (!raw || raw === '*' || raw === 'x' || raw === 'X') return { parts: [], wildcard: true };
  const parts: number[] = [];
  let wildcard = false;
  for (const segment of raw.replace(/[-+].*$/, '').split('.')) {
    if (segment === '*' || segment === 'x' || segment === 'X') {
      wildcard = true;
      break;
    }
    if (!/^\d+$/.test(segment)) return null;
    parts.push(Number(segment));
  }
  return { parts, wildcard };
}

/**
 * 由通配位置推导上界（左闭右开）。
 *
 * @param parts - 已给出的数字段。
 * @returns 上界版本。
 */
function wildcardUpperBound(parts: VersionParts): VersionParts {
  // 单独的 `*` / `x` 是无约束：不能算成 `<1.0.0`（宿主 5.x / API 1.0.0
  // 都会被误判不兼容）。用正无穷做上界，保留 `1.x` 等带前缀通配的推导。
  if (parts.length === 0) return [Number.POSITIVE_INFINITY];
  const upper = [0, 0, 0];
  for (let i = 0; i < parts.length; i += 1) upper[i] = parts[i];
  const index = Math.max(0, parts.length - 1);
  upper[index] += 1;
  for (let i = index + 1; i < upper.length; i += 1) upper[i] = 0;
  return upper;
}

/**
 * 判断单个比较符是否满足。
 *
 * @param version - 待检查版本。
 * @param token - 比较符，如 `^1.2.0`、`>=5`、`1.x`。
 * @returns 是否满足；无法解析返回 false。
 */
function satisfiesToken(version: VersionParts, token: string): boolean {
  const match = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(token.trim());
  if (!match) return false;
  const operator = match[1] ?? '=';
  const parsed = parseRangeVersion(match[2]);
  if (!parsed) return false;

  const lower = [0, 0, 0];
  for (let i = 0; i < parsed.parts.length; i += 1) lower[i] = parsed.parts[i];

  switch (operator) {
  case '=': {
    if (!parsed.wildcard) return compareVersions(version, parsed.parts) === 0;
    const upper = wildcardUpperBound(parsed.parts);
    return compareVersions(version, lower) >= 0 && compareVersions(version, upper) < 0;
  }
  case '^': {
    let upper: VersionParts;
    if (lower[0] > 0) upper = [lower[0] + 1, 0, 0];
    else if (lower[1] > 0) upper = [0, lower[1] + 1, 0];
    else upper = [0, 0, lower[2] + 1];
    return compareVersions(version, lower) >= 0 && compareVersions(version, upper) < 0;
  }
  case '~': {
    const upper = parsed.parts.length >= 2 ? [lower[0], lower[1] + 1, 0] : [lower[0] + 1, 0, 0];
    return compareVersions(version, lower) >= 0 && compareVersions(version, upper) < 0;
  }
  case '>': return compareVersions(version, lower) > 0;
  case '>=': return compareVersions(version, lower) >= 0;
  case '<': return compareVersions(version, lower) < 0;
  case '<=': return compareVersions(version, lower) <= 0;
  default: return false;
  }
}

/**
 * 判断版本是否落在 semver 子集范围内。
 *
 * @param version - 待检查版本（如宿主版本）。
 * @param range - 插件声明的范围。
 * @returns 是否满足；空范围/非法范围返回 false。
 */
export function satisfiesRange(version: string, range: string): boolean {
  const parsedVersion = parseVersion(version);
  if (!parsedVersion) return false;
  const text = String(range).trim();
  if (!text) return false;
  const groups = text.split('||').map((group) => group.trim()).filter(Boolean);
  if (!groups.length) return false;
  return groups.some((group) => {
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(group);
    if (hyphen) {
      const low = parseRangeVersion(hyphen[1]);
      const high = parseRangeVersion(hyphen[2]);
      if (!low || !high) return false;
      const lowParts = [0, 0, 0];
      for (let i = 0; i < low.parts.length; i += 1) lowParts[i] = low.parts[i];
      return compareVersions(parsedVersion, lowParts) >= 0 && compareVersions(parsedVersion, high.parts) <= 0;
    }
    // 允许比较符与版本之间带空格（`>= 1.0.0` / `^ 1.0.0`）：
    // 先压缩成 `>=1.0.0` 再按空白切 token，否则 `>=` 会被单独解析而失败。
    const compact = group.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1');
    const tokens = compact.split(/\s+/).filter(Boolean);
    return tokens.every((token) => satisfiesToken(parsedVersion, token));
  });
}

/**
 * 校验插件的 `apiVersion` / `engines.hoshineko` 是否与当前宿主兼容。
 *
 * @param manifest - 至少包含 apiVersion 与可选 engines。
 * @param host - 当前宿主版本与插件 API 版本。
 * @returns 兼容结果（不兼容时带用户可读原因）。
 */
export function checkCompatibility(
  manifest: { apiVersion: string; engines?: { hoshineko?: string } },
  host: { hostVersion: string; hostApiVersion: string },
): CompatibilityResult {
  const apiVersion = String(manifest.apiVersion ?? '').trim();
  if (!apiVersion) return { ok: false, message: 'manifest.apiVersion 缺失' };
  if (!satisfiesRange(host.hostApiVersion, apiVersion)) {
    return {
      ok: false,
      message: `需要插件 API ${apiVersion}，当前宿主提供 ${host.hostApiVersion}`,
    };
  }

  const engines = manifest.engines?.hoshineko?.trim();
  if (!engines) return { ok: true, warning: 'manifest.engines.hoshineko 缺失，跳过宿主版本检查' };
  if (!satisfiesRange(host.hostVersion, engines)) {
    return {
      ok: false,
      message: `需要宿主版本 ${engines}，当前 ${host.hostVersion}`,
    };
  }
  return { ok: true };
}
