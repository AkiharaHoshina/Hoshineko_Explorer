/**
 * 宿主当前图标子集的候选名（安装期图标校验的「已知集合」）。
 *
 * **由 `scripts/subset-icons.py` 生成，不要手改**：脚本扫描 `src/` 与 `electron/`
 * 里的标识符式字符串，加上 `EXTRA_NAMES`，得到交给 pyftsubset 的候选名。
 * 字体子集只会命中其中的一部分，所以这里是一份**安全超集**——名字不在这里，
 * 就一定不在字体里（会显示成字面文字）；在集合内但字体没有的名字，安装时不会告警。
 *
 * 图标名在安装期只做格式校验 + 该集合告警（不是硬失败）：未知图标只影响显示，
 * 不影响插件运行。重新运行 `pnpm run icons:subset` 会重写本文件。
 */
export const KNOWN_ICONS: ReadonlySet<string> = new Set(`
  abort aborted about absolute account_tree activate active actual_brightness add addr
  address admin agender alacritty album amd amdgpu android animationend app_shortcut
  application applications appmenu apps archive aromantic arrow_downward arrow_drop_down arrow_forward arrow_upward
  article as asc ascii asexual ask ass async audio audio_file
  authors auto auto_delete autofocus avc1 awesome ay back backend background
  backlight balanced base base64 bash battery_full bhimio1 bigender bin bisexual
  block blue blur bolt book_2 boolean bpf breadcrumbs brightness broken_image
  browse brush bsdtar bspwm btrfs budgie busy button bytes cache
  calculate calculating calendar_today cancel cancelled canvas capacity center cgroup cgroup2
  change changelog charge_control_end_threshold check checkbox chevron_left chevron_right child_process cinnamon class
  clear clear_all click clipboard close closed cloud_download cmd code collapse
  color colorize column commands compress config configfs connect console consumed
  contain containerfile content_copy content_cut content_paste contributing convert copy copying cover
  cpu crashed create_new_folder crop_square crypt crypto css csv current_pending_sector custom
  cut cyan cycle_count dark dark_mode darwin dashboard data data_object database
  date dbus debugfs deepin default defaultrecovery delete delete_forever delete_sweep demiboy
  demigirl deployed_code desc description deselect desktop desktop_windows destroyed dev developer_board
  development device device_thermostat devices devpts devtmpfs dialog difference directory disabled
  disk display div diversity_3 dms doc dockerfile documents dompurify done
  down download downloads drag drag_pan dragend dragenter dragover dragstart drive_file_rename_outline
  drop du dusk dwm eacces ebusy edit editing eject electron
  ellipsis empty en en_us encrypted end energy_full energy_now enlightenment enospc
  eperm eq erofs error error_container exec exists exit expand_less expand_more
  experimental explore exports ext ext4 extension failed fallback false favorite
  file file_json file_open file_present filelist files filled filter_list filter_none find
  find_replace first flatpak flex fluxbox fm focus focusin folder folder_open
  folder_shared folder_special folder_zip font font_download foot forbidden foreign format fresh
  fs ftyp fullscreen fullscreen_exit function fusectl gap gemfile genderfluid genderqueer
  geoclue get ghostty gio gnome gnumakefile good gphoto2 gpu gpu_busy_percent
  gputop granted green greeting grid grid_view group gsettings gt gvfs
  hard_drive header headline heic heix help herbstluftwm hex hicolor hidden
  history home hoshineko hoshinekofm href html hub hue hugetlbfs hwmon
  hyprland i18n i3 i915 icon icons id idle ignore image
  img import_contacts incompatible individual info inherit inode input insert_drive_file integration
  integration_instructions integrity intel intel_gpu_top intersection intersex invalid inverse_on_surface inverse_primary inverse_surface
  io ip isom italic item items iw ja javascript jenkinsfile
  jpg js json kde kdeglobals key keyboard keyboard_return keydown keyup
  kgx kill kind kitty konsole kreadconfig kreadconfig6 labwc language language_auto
  language_name last launch launcher lazy leftwm lesbian license light light_blue
  light_mode limit link link_off list listbox lo loading loc locale
  localhost localstorage location_on lock lock_open longtask loop lspci lt lxde
  lxqt magenta makefile map markdown marked marquee mate matugen max
  max_brightness maximize md5 media media_wearout mem mem_info_vram_total mem_info_vram_used memory menu
  metadata middle mif1 mime min minimize missing mode monitor more_vert
  mount mounted mouse mousedown mousemove mouseup move movie mp41 mp42
  mqueue msf1 mtime mtp multiple music music_note my_location name native
  navigation nc ne nearest net network ni nice niri nk
  nonbinary none note_add nowrap ntfs number nvidia nvme object objects
  ok olive omnisexual on_background on_error on_error_container on_primary on_primary_container on_secondary on_secondary_container
  on_surface on_surface_variant on_tertiary on_tertiary_container open open_in_new open_with openbox operstate option
  orange os other outdated outline outline_variant outlined own package_2 packages
  packaging paging palette pansexual pantheon parse part partition path pause
  pc pdf percentage_used performance photo_camera pick picker picture_as_pdf pictures pid
  pink pipe pkexec plasma play_arrow plugin plugins png pointer pointermove
  pointerup polyamory polysexual popover portal power power_cycle power_on_hours power_settings_new power_supply
  prefix presentation preset preview pride primary primary_container print priv proc
  process processor procfile progress_activity pstore ptmx purple push_pin qtile query
  rakefile react read readme ready reallocated_sector red redo refresh relative
  remove renice repaired replace reset resize restart restart_alt restore_from_trash rfcomm
  right river root ru running rwx rx_bytes save sbchild scalable
  scale scheme science script scripts scroll sd_card search secondary secondary_container
  section securityfs seed select_all selected selinuxfs sensitivity separator set settings
  settings_ethernet sh sha256 share shortcut show show_chart sidebar signal size
  skip skipped slideshow smart smartctl smartphone sort sort_by_alpha span sparkline
  spawn spectrwm speed square src stacking stacks standard star star_border
  start starting state statistics status stopped storage straighten stream string
  style stylus subdirectory_arrow_right subtitle success suffix surface surface_bright surface_container surface_container_high
  surface_container_highest surface_container_low surface_container_lowest surface_dim surface_variant swap swap_vert sway switch sync
  sysfs system systemctl tab tabbar table tag tar teal temp
  temp1_input temperature term terminal terminal_2 tertiary tertiary_container text theme thermal
  thermostat thumbnail thumbnails tiling tilix timeout timer tmpfs todo tonal
  too_large total tracefs transgender translate transparent trash true tty tune
  tx_bytes txt type typescript uevent uk unarchive unavailable undefined undo
  union unity unknown unmaximize unmount unmounted unresponsive unsafe_shutdown unsupported unzip
  up upload url usb user utf8 util vagrantfile values vendor
  version vertical vertical_align_center vfat video video_file videos view_agenda view_list views
  visibility visibility_off visibilitychange wallpaper warning wayfire wear_leveling web_asset weston wezterm
  wheel which widgets wifi win32 window wireless wrap write wx
  xclip xdg_current_desktop xdg_session_desktop xe xfce xml xmonad xterm yellow yue
  zh zip zoom zoom_in
`.trim().split(/\s+/));
