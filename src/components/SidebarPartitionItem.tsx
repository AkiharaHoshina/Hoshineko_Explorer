import React from 'react';
import { Icon } from '@akiharahoshina/hoshineko-explorer-ui/icon';
import { IconButton } from '@akiharahoshina/hoshineko-explorer-ui/icon-button';
import { MarqueeText } from '@akiharahoshina/hoshineko-explorer-ui/marquee-text';
import { t } from '../i18n';
import type { AllDevice } from '../types/files';
import { getDeviceIcon, getDeviceTitle, isExternalDevice } from '../utils/deviceUtils';

interface SidebarPartitionItemProps {
  device: AllDevice;
  isActive: boolean;
  onPartitionClick: (device: AllDevice) => void;
  onDeviceContextMenu?: (e: React.MouseEvent, device: AllDevice) => void;
  onDeviceMount?: (devicePath: string) => void;
  onDeviceUnmount?: (devicePath: string) => void;
  onDeviceEject?: (devicePath: string) => void;
  marqueeEnabled: boolean;
  showEject?: boolean;
  /**
   * 同窗口拖放目标标识（`device:<devicePath>`），由侧边栏的文档级
   * 拖放监听用 closest('[data-sidebar-target]') 定位。
   * 不传则该条目不可作为拖放目标。
   */
  dropTarget?: string;
  /** 拖拽悬停高亮：当前光标命中的目标条目 */
  dragOver?: boolean;
  /** Tab 序索引：主窗口键盘分区模式下传 -1（Tab 只做分区循环，
   *  分区内方向键移动）；选择器窗口保持默认 0 */
  tabIndex?: number;
  /** 骄傲主题当前色（由侧边栏算好：style + data-pride-color），仅在
   *  该分区为激活项时传入 */
  pride?: { style?: React.CSSProperties; "data-pride-color"?: string };
}

export const SidebarPartitionItem: React.FC<SidebarPartitionItemProps> = ({
  device,
  isActive,
  onPartitionClick,
  onDeviceContextMenu,
  onDeviceMount,
  onDeviceUnmount,
  onDeviceEject,
  marqueeEnabled,
  showEject = false,
  dropTarget,
  dragOver = false,
  tabIndex = 0,
  pride,
}) => {
  return (
    <div
      key={device.name}
      className={`sidebar-item sidebar-partition ${!device.mounted ? "unmounted" : ""} ${isActive ? "active" : ""} ${dragOver ? "drag-over" : ""}`}
      data-sidebar-target={dropTarget}
      {...pride}
      role="button"
      tabIndex={tabIndex}
      onClick={() => onPartitionClick(device)}
      onContextMenu={(e) => {
        e.preventDefault();
        onDeviceContextMenu?.(e, device);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onPartitionClick(device);
        }
      }}
      title={getDeviceTitle(device)}
    >
      <Icon name={getDeviceIcon(device)} className="sidebar-icon" />
      <div className="sidebar-partition-info">
        <span className="sidebar-label">
          <MarqueeText enabled={marqueeEnabled}>{device.label || device.name}</MarqueeText>
        </span>
        {device.mounted && device.mountpoint ? (
          <span className="sidebar-subtitle">
            <MarqueeText enabled={marqueeEnabled}>{device.mountpoint}</MarqueeText>
          </span>
        ) : (
          <span className="sidebar-subtitle">
            <MarqueeText enabled={marqueeEnabled}>{`${device.fstype ? `${device.fstype} · ` : ""}${device.size}`}</MarqueeText>
          </span>
        )}
      </div>
      <div style={{ display: "flex", gap: "4px" }}>
        {!device.mounted && onDeviceMount && (
          <IconButton
            variant="standard"
            onClick={(e) => {
              e.stopPropagation();
              onDeviceMount(device.devicePath);
            }}
            className="sidebar-mount-btn"
            title={t("device.mount")}
          >
            <Icon name="power" />
          </IconButton>
        )}
        {device.mounted && (
          <IconButton
            variant="standard"
            onClick={(e) => {
              e.stopPropagation();
              onDeviceUnmount?.(device.devicePath);
            }}
            className="sidebar-eject-btn"
            title={t("device.unmount")}
          >
            <Icon name="eject" />
          </IconButton>
        )}
        {showEject && isExternalDevice(device) && (
          <IconButton
            variant="standard"
            onClick={(e) => {
              e.stopPropagation();
              onDeviceEject?.(device.devicePath);
            }}
            className="sidebar-disk-eject"
            title={t("device.eject")}
          >
            <Icon name="power_settings_new" />
          </IconButton>
        )}
      </div>
    </div>
  );
};
