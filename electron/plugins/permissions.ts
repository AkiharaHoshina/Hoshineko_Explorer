/**
 * 插件能力权限 broker（v2 前置）。
 *
 * v1 的 manifest.permissions 主要是审计约定；这里先建立**集中检查点**：
 * - 声明了 permissions 字段的插件按能力名检查；
 * - 完全省略 permissions 的旧 manifest 走兼容路径（allow + audit），
 *   避免升级后静默停掉旧插件；
 * - 新能力（目前是 notifications / fs.watch）从这里统一拒绝，错误码
 *   -32001 可被 SDK 编程识别。
 */
import { RpcError } from './rpc';

/**
 * 宿主认识的权限名（**唯一权威表**）。
 *
 * 安装期「未知权限告警」（`manifest.ts` 的 `unknownManifestPermissions`）与
 * 运行时检查共用这一份，避免两处各写一套标签导致漂移：曾出现 manifest 侧
 * 认 `network`/`clipboard.read`、broker 侧认 `dialog`/`theme`/裸 `clipboard`，
 * 结果「声明了不告警但没人检查」与「声明了却被当未知权限告警」同时存在。
 *
 * 未实现的能力（`clipboard.*` / `network` / `dialog` / `theme`）先登记在此，
 * 用于安装期校验与后续接入；真正有检查点的是 `fs.read`/`fs.watch`/
 * `notifications`。新增能力**只改这里**（AGENTS「新能力先加到这里」）。
 */
export const KNOWN_PERMISSIONS = new Set([
  'fs.read',
  'fs.watch',
  'notifications',
  'clipboard.read',
  'clipboard.write',
  'network',
  'dialog',
  'theme',
]);

/**
 * 带命名空间的已知权限前缀（`config.read:<ns>` / `config.write:<ns>`）。
 *
 * 前缀后必须还有内容（`config.read:` 单独出现不算已知）。
 */
export const KNOWN_PERMISSION_PREFIXES = ['config.read:', 'config.write:'];

/** 权限拒绝错误（JSON-RPC -32001）。 */
export class PermissionDeniedError extends RpcError {
  /** 被拒绝的能力名 */
  readonly permission: string;

  /**
   * @param permission - 能力名。
   * @param message - 面向用户的说明。
   */
  constructor(permission: string, message: string) {
    super(-32001, message);
    this.name = 'PermissionDeniedError';
    this.permission = permission;
  }
}

/** 权限审计事件。 */
export interface PermissionAuditEvent {
  pluginId: string;
  method: string;
  permission: string;
  allowed: boolean;
  /** manifest 是否显式声明了 permissions */
  declared: boolean;
}

/**
 * 单个插件实例的权限 broker。
 */
export class PermissionBroker {
  private readonly granted: Set<string>;
  private readonly onAudit: ((event: PermissionAuditEvent) => void) | undefined;

  /**
   * @param pluginId - 插件 id。
   * @param permissions - manifest.permissions。
   * @param declared - manifest 是否显式提供 permissions 字段。
   * @param onAudit - 审计回调（默认丢弃）。
   */
  constructor(
    private readonly pluginId: string,
    permissions: readonly string[],
    private readonly declared: boolean,
    onAudit?: (event: PermissionAuditEvent) => void,
  ) {
    this.granted = new Set(permissions);
    this.onAudit = onAudit;
  }

  /**
   * 检查一个能力；兼容旧 manifest（未声明 permissions）时允许并审计。
   *
   * @param permission - 能力名。
   * @param method - 触发的宿主方法。
   * @param compatiblePermissions - 兼容别名（如 fs.watch 接受 fs.read）。
   * @returns 是否允许。
   */
  check(permission: string, method: string, compatiblePermissions: readonly string[] = []): boolean {
    const allowed = this.granted.has(permission)
      || compatiblePermissions.some((item) => this.granted.has(item))
      || !this.declared;
    this.onAudit?.({
      pluginId: this.pluginId,
      method,
      permission,
      allowed,
      declared: this.declared,
    });
    return allowed;
  }

  /**
   * 强制要求能力；拒绝时抛 `PermissionDeniedError`。
   *
   * @param permission - 能力名。
   * @param method - 触发的宿主方法。
   * @param compatiblePermissions - 兼容别名。
   * @throws {PermissionDeniedError} 未授权。
   */
  require(permission: string, method: string, compatiblePermissions: readonly string[] = []): void {
    if (this.check(permission, method, compatiblePermissions)) return;
    throw new PermissionDeniedError(permission, `缺少 ${permission} 权限`);
  }
}
