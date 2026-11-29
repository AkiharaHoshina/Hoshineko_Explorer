import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { OutlinedSelect, SelectOption, OutlinedTextField, List, ListItem } from '@akiharahoshina/hoshineko-explorer-ui/md';
import { Icon } from '@akiharahoshina/hoshineko-explorer-ui/icon';
import { IconButton } from '@akiharahoshina/hoshineko-explorer-ui/icon-button';
import { Button } from '@akiharahoshina/hoshineko-explorer-ui/button';
import { Dialog } from '@akiharahoshina/hoshineko-explorer-ui/dialog';
import { MarqueeText } from '@akiharahoshina/hoshineko-explorer-ui/marquee-text';
import { showToast } from '../utils/toast';
import { t } from '../i18n';
import { registerKeyboardZone } from '../utils/focusZones';
import type { RegisteredMimeEntry } from '../types/electron.d';
import { type SearchPathFilter } from '../utils/searchPath';
import './SearchBand.css';
import './SearchFilterBar.css';

/** 已添加进预览区的格式条目（描述经系统注册表查表，无注册描述为 null） */
interface FormatDraft {
  /** 扩展名（带前导点、小写，如 '.doc'） */
  ext: string;
  /** 系统注册描述（如「Word 97-2003 文档」）；无注册描述为 null */
  description: string | null;
  /** 对应 MIME 类型（查表命中时） */
  mime: string | null;
}

/** 归一化扩展名：去 * 与前导点、小写；非法字符（如空格/引号）返回 null */
function normalizeExt(raw: string): string | null {
  const core = raw.trim().replace(/^\*+/, '').replace(/^\.+/, '').toLowerCase();
  if (!core || !/^[A-Za-z0-9_+-]+$/.test(core)) return null;
  return '.' + core;
}

interface SearchFilterBarProps {
  /** 搜索关键词（结果行显示用） */
  query: string;
  /** 已生效的筛选（文件类型/大小/格式；与后端 system:search 参数对应） */
  options: SearchPathFilter;
  /** 结果数量 */
  resultCount: number;
  /** 已生效的结果上限（null = 无限制） */
  limit: number | null;
  /** 结果数达到上限（显示「已显示前 N 条」提示；无限制时恒 false） */
  resultsCapped: boolean;
  /** 滚动文本设置（预览区长类型名跑马灯，关闭时截断 …） */
  marqueeEnabled: boolean;
  /** 文件类型变化：立即重搜 */
  onTypeChange: (type: 'f' | 'd' | undefined) => void;
  /** 二级筛选确认（大小/格式，含文件类型，整体替换筛选字段）：重搜 */
  onFilterCommit: (options: SearchPathFilter) => void;
  /** 清除搜索（回发起搜索的目录） */
  onClear: () => void;
  /** 临时上限变化（上限对话框确认有效值） */
  onLimitChange: (limit: number) => void;
  /** 移除本次搜索的结果数量上限（上限对话框按钮/无效输入；会话级） */
  onLimitRemoved: () => void;
  /** 移除本次搜索的超时时长（上限对话框按钮；会话级覆盖） */
  onTimeoutRemoved: () => void;
  /** 回收站名称过滤：无 system:search，隐藏筛选 UI */
  nameFilterOnly?: boolean;
  /**
   * 搜索基准目录（结果行上方常驻显示——搜索态地址栏已被关键词输入框
   * 取代，搜索路径需在此可见）。未提供（选择器/保存器、对象搜索）
   * 不显示。**未来对象搜索显示搜索条件时**：须避免与结果行文案重复
   * （「搜索 "C" · 1 个对象」/「为您找到 N 个关于 "C" 的结果」只保留
   * 其一，用户评审定案）。
   */
  searchPath?: string;
  /**
   * 注册搜索态第二循环的 search-filters 站（review 19）：主窗口启用
   * （Tab 停靠聚焦第一个控件 + ←/→ 跨控件微调）；未传（选择器/保存器
   * 保持旧行为）不注册。
   */
  keyboardCycle?: boolean;
}

/**
 * 搜索筛选条（主窗口与文件选择器共用）：
 * 第一行常驻「文件类型 + 筛选模式」两个选框（文件类型选择即重搜；
 * 筛选模式默认显示占位「筛选模式」、二级 UI 不显示）；筛选模式选
 * 「按大小筛选」→ 二级 UI 显示最小/最大大小输入 + 确认（Enter 与确认
 * 等效，确认时生效）；选「按格式筛选」→ 二级 UI 显示格式预览区
 * （类型名 5:1 扩展名、超长截断 …/开启滚动文本设置时跑马灯、少于
 * 3 行固定三行高、随行数增高）+ 扩展名输入 + 添加/快捷添加/确认。
 * 切换筛选模式时先提交无筛选（结果退回无筛选）再展开对应二级 UI。
 */
export const SearchFilterBar: React.FC<SearchFilterBarProps> = ({
  query,
  options,
  resultCount,
  limit,
  resultsCapped,
  marqueeEnabled,
  onTypeChange,
  onFilterCommit,
  onClear,
  onLimitChange,
  onLimitRemoved,
  onTimeoutRemoved,
  nameFilterOnly = false,
  searchPath,
  keyboardCycle = false,
}) => {
  /** 筛选模式：none（占位「筛选模式」）/ size / format——纯 UI 态，
   *  提交的筛选由 options（已生效值）反映；切换模式先提交无筛选 */
  const [filterMode, setFilterMode] = useState<'none' | 'size' | 'format'>(() => {
    if (options.minSize || options.maxSize) return 'size';
    if (options.extensions && options.extensions.length > 0) return 'format';
    return 'none';
  });
  /** 大小草稿（确认时才生效） */
  const [sizeMin, setSizeMin] = useState(options.minSize ?? '');
  const [sizeMax, setSizeMax] = useState(options.maxSize ?? '');
  /** 格式预览草稿（确认时才生效） */
  const [formatDrafts, setFormatDrafts] = useState<FormatDraft[]>(() => {
    if (!options.extensions || options.extensions.length === 0) return [];
    return options.extensions.map((e) => {
      const ext = normalizeExt(e) ?? e.toLowerCase();
      return { ext, description: null, mime: null };
    });
  });
  /** 扩展名输入框草稿 */
  const [extInput, setExtInput] = useState('');

  /** 系统注册格式表（惰性拉取；失败回落空列表 = 全部走「扩展名+文件」兜底文案） */
  const [registered, setRegistered] = useState<RegisteredMimeEntry[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    window.electron.listRegisteredMime?.()
      .then((list) => { if (!cancelled) setRegistered(list); })
      .catch(() => { if (!cancelled) setRegistered([]); });
    return () => { cancelled = true; };
  }, []);

  /** 扩展名 → 注册条目查表 */
  const extMap = useMemo(() => {
    const map = new Map<string, RegisteredMimeEntry>();
    for (const entry of registered ?? []) {
      for (const ext of entry.extensions) {
        if (!map.has(ext)) map.set(ext, entry);
      }
    }
    return map;
  }, [registered]);

  /** 关键词变化（新搜索）时按已生效选项重建筛选模式与草稿——渲染期复位
   *  （官方 adjusting-state-during-render 模式，与 Omnibar 同款）。
   *  review 4 定案：**条件保持**——用户可先在空词搜索态改条件再输词，
   *  输词后已生效条件（类型/大小/格式）原样沿用（重建而非清空）；
   *  新搜索会话 options 为空 → 重建结果同为清空（行为不变） */
  const [prevQuery, setPrevQuery] = useState(query);
  if (prevQuery !== query) {
    setPrevQuery(query);
    setFilterMode(options.minSize || options.maxSize ? 'size' : (options.extensions && options.extensions.length > 0 ? 'format' : 'none'));
    setSizeMin(options.minSize ?? '');
    setSizeMax(options.maxSize ?? '');
    setFormatDrafts((options.extensions ?? []).map((e) => {
      const ext = normalizeExt(e) ?? e.toLowerCase();
      return { ext, description: null, mime: null };
    }));
    setExtInput('');
  }

  /** 扩展名 → 预览草稿（查系统注册表：完整注册才有描述，否则兜底文案） */
  const lookupDraft = useCallback((raw: string): FormatDraft | null => {
    const ext = normalizeExt(raw);
    if (!ext) return null;
    const entry = extMap.get(ext);
    if (entry && entry.complete && entry.description) {
      return { ext, description: entry.description, mime: entry.mime };
    }
    return { ext, description: null, mime: entry?.mime ?? null };
  }, [extMap]);

  /** 筛选模式切换：只展开对应二级 UI 并预填草稿（从已生效筛选），
   *  **不刷新结果**——按用户要求，仅点击「确认」才按筛选方式重搜。 */
  const handleModeChange = useCallback((mode: string) => {
    if (mode === 'size') {
      setFilterMode('size');
      setSizeMin(options.minSize ?? '');
      setSizeMax(options.maxSize ?? '');
    } else if (mode === 'format') {
      setFilterMode('format');
      setFormatDrafts((options.extensions ?? []).map((e) => lookupDraft(e) ?? {
        ext: normalizeExt(e) ?? e.toLowerCase(),
        description: null,
        mime: null,
      }));
    } else {
      setFilterMode('none');
    }
  }, [options, lookupDraft]);

  /** 按大小确认（Enter 与确认等效）：提交最小/最大大小并重搜。
   *  纯数字按 MB 解释（单位提示见标签），显式单位后缀（b/k/M/G/T）
   *  原样透传。任一输入无效时确认键不可用（见 sizeInvalid）。 */
  const sizeInvalid = useMemo(() => {
    const valid = (raw: string): boolean => {
      const v = raw.trim();
      if (v === '') return true; // 空 = 不设该边界
      const m = /^(\d+(?:\.\d+)?)([bckwMGTP])?$/i.exec(v);
      if (!m) return false;
      return parseFloat(m[1]) > 0;
    };
    return !valid(sizeMin) || !valid(sizeMax);
  }, [sizeMin, sizeMax]);

  /** 大小值 → find -size 参数（纯数字补 MB 单位） */
  const toSizeArg = useCallback((raw: string): string | undefined => {
    const v = raw.trim();
    if (v === '') return undefined;
    if (/^\d+(?:\.\d+)?$/.test(v)) return v + 'M';
    return v;
  }, []);

  const commitSize = useCallback(() => {
    if (sizeInvalid) return; // 无效值：确认不可用（按钮禁用 + Enter 守卫）
    onFilterCommit({
      type: options.type,
      minSize: toSizeArg(sizeMin),
      maxSize: toSizeArg(sizeMax),
    });
  }, [onFilterCommit, options.type, sizeMin, sizeMax, sizeInvalid, toSizeArg]);

  /** 按格式确认：提交预览区内全部格式并重搜 */
  const commitFormat = useCallback(() => {
    onFilterCommit({
      type: options.type,
      extensions: formatDrafts.length > 0 ? formatDrafts.map((d) => d.ext.slice(1)) : undefined,
    });
  }, [onFilterCommit, options.type, formatDrafts]);

  /** 添加：扩展名 → 查表 → 进预览（去重；无注册描述走「扩展名+文件」兜底） */
  const handleAdd = useCallback(() => {
    if (!extInput.trim()) return;
    const draft = lookupDraft(extInput);
    if (!draft) {
      showToast(t('search.invalid_ext'), 'warning');
      return;
    }
    if (formatDrafts.some((d) => d.ext === draft.ext)) {
      showToast(t('search.ext_exists'), 'info');
      setExtInput('');
      return;
    }
    setFormatDrafts((prev) => [...prev, draft]);
    setExtInput('');
  }, [extInput, formatDrafts, lookupDraft]);

  /** 快捷添加确认：把选中格式（mime）的全部扩展名加入预览 */
  const handleQuickAdd = useCallback((mimes: string[]) => {
    const added: FormatDraft[] = [];
    const existing = new Set(formatDrafts.map((d) => d.ext));
    for (const mime of mimes) {
      const entry = (registered ?? []).find((e) => e.mime === mime);
      if (!entry) continue;
      for (const ext of entry.extensions) {
        if (existing.has(ext)) continue;
        existing.add(ext);
        added.push({
          ext,
          description: entry.complete ? entry.description : null,
          mime: entry.mime,
        });
      }
    }
    if (added.length > 0) setFormatDrafts((prev) => [...prev, ...added]);
  }, [registered, formatDrafts]);

  // ── 上限对话框 ──
  const [limitDialogOpen, setLimitDialogOpen] = useState(false);
  const [limitDraft, setLimitDraft] = useState(limit === null ? '' : String(limit));

  /** 打开上限对话框（重置草稿为当前上限；无限制时留空） */
  const openLimitDialog = useCallback(() => {
    setLimitDraft(limit === null ? '' : String(limit));
    setLimitDialogOpen(true);
  }, [limit]);

  /**
   * 上限确认：纯正整数 ≤ 100000 才设为该值；留空或无效输入（负数/
   * 小数/非数字）一律按「移除结果数量上限」处理（无限制）——按用户
   * 要求无效值不报错，直接移除限制。
   */
  const commitLimit = useCallback(() => {
    const v = limitDraft.trim();
    const n = parseInt(v, 10);
    setLimitDialogOpen(false);
    if (v !== '' && /^\d+$/.test(v) && Number.isInteger(n) && n > 0 && n <= 100000 && String(n) === v) {
      onLimitChange(n);
      return;
    }
    onLimitRemoved();
  }, [limitDraft, onLimitChange, onLimitRemoved]);

  // ── 快捷添加对话框 ──
  const [quickAddOpen, setQuickAddOpen] = useState(false);

  // ── 第二循环拆站注册（review 23）──

  const barRef = useRef<HTMLDivElement | null>(null);

  /**
   * 搜索态筛选条件拆成独立 Tab 停靠（用户定案）：类型下拉 → 模式下拉 →
   * [按模式条件输入区] → 确认。各控件自身挂 data-kb-zone（focusin 分区
   * 跟踪）；输入框站进站后 Tab 走浏览器原生 DOM 序（min → max → confirm /
   * ext → add → quickadd → confirm，DOM 序与期望一致）。
   */
  useEffect(() => {
    if (!keyboardCycle) return;
    const zoneFocus = (selector: string): (() => void) =>
      () => { barRef.current?.querySelector<HTMLElement>(selector)?.focus(); };
    const cleanups = [
      registerKeyboardZone({ id: 'search-type', focus: zoneFocus('.search-filter-type') }),
      registerKeyboardZone({ id: 'search-mode', focus: zoneFocus('.search-filter-mode') }),
    ];
    if (filterMode === 'size') {
      cleanups.push(
        registerKeyboardZone({ id: 'search-size-min', focus: zoneFocus('.search-size-min') }),
        registerKeyboardZone({ id: 'search-size-max', focus: zoneFocus('.search-size-max') }),
        registerKeyboardZone({ id: 'search-confirm', focus: zoneFocus('.search-confirm-size') }),
      );
    } else if (filterMode === 'format') {
      cleanups.push(
        registerKeyboardZone({ id: 'search-ext-input', focus: zoneFocus('.search-ext-input') }),
        registerKeyboardZone({ id: 'search-format-add', focus: zoneFocus('.search-format-add') }),
        registerKeyboardZone({ id: 'search-format-quickadd', focus: zoneFocus('.search-format-quickadd') }),
        registerKeyboardZone({ id: 'search-confirm', focus: zoneFocus('.search-confirm-format') }),
      );
    }
    return () => { for (const fn of cleanups) fn(); };
  }, [keyboardCycle, filterMode]);

  return (
    <div
      ref={barRef}
      className="search-filter-bar"
    >
      {/* 搜索基准目录：搜索态地址栏被关键词输入框取代，路径常驻于此
          （用户评审定案）；悬停 title 显示完整路径，超长省略 */}
      {searchPath && (
        <div className="search-filter-path" title={searchPath}>
          <Icon name="folder_open" size={14} />
          <span>{searchPath}</span>
        </div>
      )}
      {/* 结果行：计数 + 上限提示/调整 + 清除。review 12 #2：空词不显示
          结果行（「0 个关于 "" 的结果」无意义——居中大提示已承担 hint 职责，
          用户定案 b 方案：隐藏整条结果行） */}
      {query.trim() !== '' && (
        <div className="search-filter-summary">
          <Icon name="search" />
          <span className="search-filter-results">{t('search.results', resultCount, query)}</span>
          {resultsCapped && (
            <span className="search-filter-capped">{t('search.limit_hint', limit)}</span>
          )}
          <IconButton
            className="search-limit-btn"
            onClick={openLimitDialog}
            variant="standard"
            title={t('search.limit_btn')}
          >
            <Icon name="tune" />
          </IconButton>
          <IconButton onClick={onClear} variant="standard" title={t('search.clear')}>
            <Icon name="close" />
          </IconButton>
        </div>
      )}

      {!nameFilterOnly && (
        <>
          {/* 第一行：文件类型（选择即重搜）+ 筛选模式（占位「筛选模式」） */}
          <div className="search-filter-row">
            <OutlinedSelect
              className="search-filter-type"
              data-kb-zone={keyboardCycle ? 'search-type' : undefined}
              value={options.type ?? ''}
              onInput={(e) => {
                const v = (e.target as HTMLSelectElement).value;
                onTypeChange(v === '' ? undefined : (v as 'f' | 'd'));
              }}
            >
              <SelectOption value=""><div slot="headline">{t('search.type_all')}</div></SelectOption>
              <SelectOption value="f"><div slot="headline">{t('search.type_file')}</div></SelectOption>
              <SelectOption value="d"><div slot="headline">{t('search.type_folder')}</div></SelectOption>
            </OutlinedSelect>
            <OutlinedSelect
              className="search-filter-mode"
              data-kb-zone={keyboardCycle ? 'search-mode' : undefined}
              label={t('search.filter_mode')}
              value={filterMode === 'none' ? '' : filterMode}
              onInput={(e) => handleModeChange((e.target as HTMLSelectElement).value)}
            >
              {/* 空值占位选项：未选择时字段恒显示「无」（而非空白），
                  也可选回退出筛选模式 */}
              <SelectOption value=""><div slot="headline">{t('search.mode_none')}</div></SelectOption>
              <SelectOption value="size"><div slot="headline">{t('search.mode_size')}</div></SelectOption>
              <SelectOption value="format"><div slot="headline">{t('search.mode_format')}</div></SelectOption>
            </OutlinedSelect>
          </div>

          {/* 二级 UI：按大小筛选（单位 MB；无效值 → 确认键不可用） */}
          {filterMode === 'size' && (
            <div className="search-filter-level2 search-size-level2">
              <OutlinedTextField
                className="search-size-min"
                data-kb-zone={keyboardCycle ? 'search-size-min' : undefined}
                label={t('search.min_size')}
                value={sizeMin}
                error={sizeMin.trim() !== '' && !/^(\d+(?:\.\d+)?)([bckwMGTP])?$/i.test(sizeMin.trim())}
                errorText={sizeMin.trim() !== '' && !/^(\d+(?:\.\d+)?)([bckwMGTP])?$/i.test(sizeMin.trim()) ? t('search.size_invalid') : ''}
                onInput={(e) => setSizeMin((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitSize();
                }}
                style={{ width: '200px' }}
              />
              <OutlinedTextField
                className="search-size-max"
                data-kb-zone={keyboardCycle ? 'search-size-max' : undefined}
                label={t('search.max_size')}
                value={sizeMax}
                error={sizeMax.trim() !== '' && !/^(\d+(?:\.\d+)?)([bckwMGTP])?$/i.test(sizeMax.trim())}
                errorText={sizeMax.trim() !== '' && !/^(\d+(?:\.\d+)?)([bckwMGTP])?$/i.test(sizeMax.trim()) ? t('search.size_invalid') : ''}
                onInput={(e) => setSizeMax((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitSize();
                }}
                style={{ width: '200px' }}
              />
              <Button className="search-confirm-size" dataKbZone={keyboardCycle ? 'search-confirm' : undefined} onClick={commitSize} disabled={sizeInvalid}>
                {t('dialog.button.confirm')}
              </Button>
            </div>
          )}

          {/* 二级 UI：按格式筛选（预览区 + 扩展名输入 + 添加/快捷添加/确认） */}
          {filterMode === 'format' && (
            <div className="search-filter-level2 search-format-level2">
              <div className="search-format-preview">
                {formatDrafts.length === 0 ? (
                  <div className="search-format-empty">{t('search.formats_empty')}</div>
                ) : (
                  formatDrafts.map((d) => {
                    const name = d.description ?? t('search.unknown_type', d.ext.slice(1));
                    return (
                      <div className="search-format-row" key={d.ext} title={name}>
                        <MarqueeText enabled={marqueeEnabled} className="search-format-name">
                          {name}
                        </MarqueeText>
                        <span className="search-format-ext">{d.ext}</span>
                      </div>
                    );
                  })
                )}
              </div>
              <div className="search-format-inputs">
                <OutlinedTextField
                  className="search-ext-input"
                  data-kb-zone={keyboardCycle ? 'search-ext-input' : undefined}
                  label={t('search.ext_input')}
                  value={extInput}
                  onInput={(e) => setExtInput((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAdd();
                  }}
                  style={{ width: '160px' }}
                />
                <Button className="search-format-add" dataKbZone={keyboardCycle ? 'search-format-add' : undefined} variant="tonal" onClick={handleAdd}>
                  {t('search.add')}
                </Button>
                <Button
                  className="search-format-quickadd"
                  dataKbZone={keyboardCycle ? 'search-format-quickadd' : undefined}
                  variant="tonal"
                  onClick={() => setQuickAddOpen(true)}
                >
                  {t('search.quick_add')}
                </Button>
                <Button className="search-confirm-format" dataKbZone={keyboardCycle ? 'search-confirm' : undefined} onClick={commitFormat}>
                  {t('dialog.button.confirm')}
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {/* 快捷添加对话框：系统注册格式列表（默认隐藏不完整注册）+ 搜索框 */}
      {quickAddOpen && (
        <QuickAddDialog
          entries={registered ?? []}
          onAdd={handleQuickAdd}
          onClose={() => setQuickAddOpen(false)}
        />
      )}

      {/* 上限对话框：输入临时上限并刷新搜索页；附「移除结果数量上限」与
          「移除超时时长」——会话级覆盖，不影响设置默认值。留空或无效
          输入 = 移除上限（无限制） */}
      {limitDialogOpen && (
        <Dialog
          title={t('search.limit_dialog_title')}
          open={true}
          onClose={() => setLimitDialogOpen(false)}
          backdrop
          actions={
            <>
              <Button
                variant="text"
                className="search-remove-limit"
                style={{ marginRight: 'auto' }}
                onClick={() => {
                  setLimitDialogOpen(false);
                  onLimitRemoved();
                }}
              >
                {t('search.remove_limit')}
              </Button>
              <Button
                variant="text"
                className="search-remove-timeout"
                onClick={() => {
                  setLimitDialogOpen(false);
                  onTimeoutRemoved();
                }}
              >
                {t('search.remove_timeout')}
              </Button>
              <Button variant="text" onClick={() => setLimitDialogOpen(false)}>
                {t('dialog.button.cancel')}
              </Button>
              <Button onClick={commitLimit}>
                {t('dialog.button.confirm')}
              </Button>
            </>
          }
        >
          <div className="search-limit-dialog-body">
            <OutlinedTextField
              className="search-limit-input"
              label={t('search.limit_dialog_title')}
              value={limitDraft}
              onInput={(e) => setLimitDraft((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitLimit();
              }}
              style={{ width: '100%' }}
            />
            <div className="search-limit-hint">{t('search.remove_hint')}</div>
          </div>
        </Dialog>
      )}
    </div>
  );
};

/** 快捷添加对话框内部选中项（mime 键） */
interface QuickAddDialogProps {
  /** 系统注册格式全量（对话框内按完整/不完整与搜索词过滤） */
  entries: RegisteredMimeEntry[];
  /** 确认回调：加入预览的 mime 列表 */
  onAdd: (mimes: string[]) => void;
  onClose: () => void;
}

/**
 * 快捷添加对话框：列出系统注册的带描述格式（不完整注册默认隐藏，
 * 底部「显示不完整的注册」切换 + 取消/确认），带搜索框；确认把选中
 * 格式加入格式预览区。
 * review 23 键盘内循环（用户定案）：搜索框 → 已注册格式单项 → 显示
 * 不完整注册 → 取消 → 确认 → 循环（窗口级捕获 Tab 拦截，md-dialog
 * 焦点陷阱之上）；单项列表 = 文件区列表模式多选语义：无选中进站选
 * 首个、有则保持；进站焦点落选中项（白框只框选中单项，↑/↓ 移动后
 * 焦点回列表容器、白框消失）；键盘 ↑/↓ 单选移动、Shift+↑/↓ 从选中
 * 项到终点范围多选；鼠标点击 = 单选/多选切换（现状不变）。
 */
function QuickAddDialog({ entries, onAdd, onClose }: QuickAddDialogProps) {
  const [search, setSearch] = useState('');
  const [showIncomplete, setShowIncomplete] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** 键盘游标（当前单选位）与 Shift 范围锚点（mime 键） */
  const [cursor, setCursor] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      if (!showIncomplete && !e.complete) return false;
      if (!q) return true;
      return (e.description ?? '').toLowerCase().includes(q)
        || e.mime.toLowerCase().includes(q)
        || e.extensions.some((x) => x.slice(1).toLowerCase().includes(q));
    });
  }, [entries, search, showIncomplete]);

  const toggle = (mime: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(mime)) next.delete(mime);
      else next.add(mime);
      return next;
    });
  };

  // ── review 23 键盘内循环 ──

  /** 停靠序：搜索框 → 单项列表 → 显示不完整注册 → 取消 → 确认 */
  const stopOf = (el: Element | null): Element | null => {
    if (!el) return null;
    const dlg = document.querySelector<HTMLElement>('md-dialog[open] .search-quickadd-body')?.closest('md-dialog');
    if (!dlg) return null;
    const searchEl = dlg.querySelector('.search-quickadd-search');
    const listEl = dlg.querySelector('.search-quickadd-list');
    const toggleEl = dlg.querySelector('.search-quickadd-toggle');
    const cancelEl = dlg.querySelector('.search-quickadd-cancel');
    const confirmEl = dlg.querySelector('.search-quickadd-confirm');
    const stops = [searchEl, listEl, toggleEl, cancelEl, confirmEl].filter((x): x is Element => !!x);
    return stops.find((s) => s === el || s.contains(el)) ?? null;
  };

  /** 进站落点：无选中先选首个、有则保持；焦点落选中项（白框） */
  const focusListStop = useCallback(() => {
    const mimes = list.map((x) => x.mime);
    if (mimes.length === 0) {
      listRef.current?.focus();
      return;
    }
    const target = selected.size > 0 && cursor !== null && mimes.includes(cursor)
      ? cursor
      : (selected.size > 0 ? Array.from(selected)[0] : null);
    const mime = target ?? mimes[0];
    if (selected.size === 0) {
      setSelected(new Set([mime]));
      setAnchor(mime);
    }
    setCursor(mime);
    document.querySelector<HTMLElement>(`md-dialog[open] .search-quickadd-item[data-mime="${mime}"]`)?.focus();
  }, [list, selected, cursor]);

  /** 窗口级捕获 Tab/Shift+Esc 拦截（先于 md-dialog 焦点陷阱）：Tab 按
   *  停靠序循环；Shift+Esc 取消所有选择（review 24——普通 Esc 留给
   *  md-dialog 关闭语义） */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        setSelected(new Set());
        setCursor(null);
        setAnchor(null);
        return;
      }
      if (e.key !== 'Tab') return;
      const cur = stopOf(e.target as Element | null);
      if (!cur) return;
      const dlg = document.querySelector<HTMLElement>('md-dialog[open] .search-quickadd-body')?.closest('md-dialog');
      if (!dlg) return;
      const searchEl = dlg.querySelector<HTMLElement>('.search-quickadd-search');
      const listEl = dlg.querySelector<HTMLElement>('.search-quickadd-list');
      const stops = [
        searchEl,
        listEl,
        dlg.querySelector('.search-quickadd-toggle'),
        dlg.querySelector('.search-quickadd-cancel'),
        dlg.querySelector('.search-quickadd-confirm'),
      ].filter((x): x is HTMLElement => !!x);
      const idx = stops.indexOf(cur as HTMLElement);
      if (idx < 0) return;
      e.preventDefault();
      e.stopPropagation();
      const next = stops[(idx + (e.shiftKey ? -1 : 1) + stops.length) % stops.length];
      // 列表站进站 = 无选中选首个 + 焦点落选中项（白框）；其余站直聚焦
      if (next === listEl) {
        focusListStop();
      } else {
        next?.focus?.();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [focusListStop]);

  /** 单项列表键盘：↑/↓ 单选移动（radio）、Shift+↑/↓ 从锚点到终点范围
   *  多选（文件区列表模式同款）；移动后焦点回列表容器（白框消失）；
   *  review 24：上下位置（右侧滚动条）跟随键盘焦点——scrollIntoView
   *  保持聚焦项可见；Shift+Esc 取消所有选择（文件区 Esc 清选同款——
   *  普通 Esc 留给 md-dialog 关闭语义） */
  const handleListKey = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      setSelected(new Set());
      setCursor(null);
      setAnchor(null);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const mimes = list.map((x) => x.mime);
    if (mimes.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const curIdx = cursor !== null ? mimes.indexOf(cursor) : -1;
    const anchorIdx = anchor !== null ? mimes.indexOf(anchor) : -1;
    const base = curIdx < 0 ? (anchorIdx >= 0 ? anchorIdx : 0) : curIdx;
    const nextIdx = e.key === 'ArrowDown' ? Math.min(mimes.length - 1, base + 1) : Math.max(0, base - 1);
    const nextMime = mimes[nextIdx];
    setCursor(nextMime);
    if (e.shiftKey) {
      const aIdx = anchorIdx >= 0 ? anchorIdx : (curIdx >= 0 ? curIdx : 0);
      const [lo, hi] = aIdx < nextIdx ? [aIdx, nextIdx] : [nextIdx, aIdx];
      setSelected(new Set(mimes.slice(lo, hi + 1)));
    } else {
      setSelected(new Set([nextMime]));
      setAnchor(nextMime);
    }
    // review 24：滚动跟随键盘焦点
    document.querySelector<HTMLElement>(`md-dialog[open] .search-quickadd-item[data-mime="${nextMime}"]`)?.scrollIntoView({ block: 'nearest' });
    listRef.current?.focus();
  }, [list, cursor, anchor]);

  return (
    <Dialog
      title={t('search.quick_add')}
      open={true}
      onClose={onClose}
      backdrop
      actions={
        <>
          <Button
            variant="text"
            className="search-quickadd-toggle"
            style={{ marginRight: 'auto' }}
            onClick={() => setShowIncomplete((v) => !v)}
          >
            {t('search.show_incomplete')}
          </Button>
          <Button variant="text" className="search-quickadd-cancel" onClick={onClose}>
            {t('dialog.button.cancel')}
          </Button>
          <Button
            className="search-quickadd-confirm"
            onClick={() => {
              onAdd(Array.from(selected));
              onClose();
            }}
          >
            {t('dialog.button.confirm')}
          </Button>
        </>
      }
    >
      <div className="search-quickadd-body">
        <OutlinedTextField
          className="search-quickadd-search"
          label={t('search.formats_search')}
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
          style={{ width: '100%' }}
        />
        <div
          className="search-quickadd-list"
          ref={listRef}
          tabIndex={-1}
          onKeyDown={handleListKey}
        >
          {list.length === 0 ? (
            <div className="search-quickadd-empty">{t('search.formats_empty')}</div>
          ) : (
            <List>
              {list.map((e) => {
                const name = e.description ?? e.mime;
                const isSelected = selected.has(e.mime);
                return (
                  <ListItem
                    key={e.mime}
                    className="search-quickadd-item"
                    data-mime={e.mime}
                    data-selected={isSelected ? 'true' : 'false'}
                    onClick={() => { toggle(e.mime); setCursor(e.mime); setAnchor(e.mime); }}
                    style={{ cursor: 'pointer' }}
                  >
                    <span slot="headline">{name}</span>
                    <span slot="supporting-text">{e.extensions.join('  ')}</span>
                    {isSelected && (
                      <span slot="end">
                        <Icon name="check" className="search-quickadd-check" />
                      </span>
                    )}
                  </ListItem>
                );
              })}
            </List>
          )}
        </div>
      </div>
    </Dialog>
  );
}
