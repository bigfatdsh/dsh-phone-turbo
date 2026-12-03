/**
 * Screen text: parse, compact, resolve.
 *
 * The phone bridge renders one line per element in a stable shape:
 *
 *   屏幕 s7 · 高德地图 · 竖屏 · 键盘收起 · 共 12 项
 *   中部
 *     [1] 按钮 返回
 *     [2] 输入框 "瑞幸咖啡" · 已聚焦
 *
 * This module never invents or drops an element. `compactScreenText` only
 * removes indentation spaces and boilerplate that repeat on every result, and
 * refuses its own output when the set of element ids changes.
 */

/** Roles the renderer puts before an element label. */
const ROLES = new Set([
  '按钮', '文本', '标题', '输入框', '标签', '列表', '图像', '图片', '图标',
  '开关', '复选框', '单选按钮', '进度条', '滚动条', '菜单', '菜单项',
  '工具栏', '选项卡', '对话框', '链接', '编辑框', '搜索框', '视频', '音频',
  '可下滑', '可上滑', '可左滑', '可右滑', '可上下滑', '可左右滑', '可点击',
]);

const HEADER_RE = /^\s*屏幕\s+([sb]\d+)\s*[·｜]\s*(.*)$/;
const HEADER_SPLIT_RE = /\s*[·｜]\s*/;

/**
 * Split `按钮 返回` into `{role:'按钮', label:'返回'}`. Unknown roles stay in
 * the label on purpose: an unfamiliar role is still a better match key than
 * nothing.
 *
 * @param {string} body - element text after `[id]`.
 * @returns {{role: string, label: string}}
 */
export function splitRole(body) {
  const text = String(body ?? '').replace(/\s+/g, ' ').trim();
  if (text === '') return { role: '', label: '' };
  const space = text.indexOf(' ');
  if (space < 0) return ROLES.has(text) ? { role: text, label: '' } : { role: '', label: text };
  const head = text.slice(0, space);
  if (!ROLES.has(head)) return { role: '', label: text };
  return { role: head, label: text.slice(space + 1).trim() };
}

/**
 * Normalize a label for identity comparison. State suffixes and coordinates
 * (`@120,240`) are properties of the observation, not of the target.
 *
 * @param {string} label
 * @returns {string}
 */
export function normalizeLabel(label) {
  return String(label ?? '')
    .replace(/@-?\d+,-?\d+/g, ' ')
    .replace(/[“”"]/g, '')
    .replace(/\s*·\s*已(?:选|聚焦|勾选|展开|禁用|不可用)\s*/g, ' ')
    .replace(/\s*·\s*可\s*(?:左滑|右滑|上滑|下滑)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse a phone screen text into its header and element index. Returns `null`
 * when the text has no screen header — callers must treat that as "leave it
 * alone".
 *
 * @param {string} text
 * @returns {null | {screenId: string, app: string, header: string, elements: Map<number, {id:number, role:string, label:string, raw:string}>}}
 */
export function parseScreen(text) {
  const source = String(text ?? '');
  const lines = source.split('\n');
  let header = '';
  let screenId = '';
  let app = '';
  for (const line of lines) {
    const match = HEADER_RE.exec(line);
    if (match === null) continue;
    header = line.trim();
    screenId = match[1];
    app = match[2].split(HEADER_SPLIT_RE)[0].trim();
    break;
  }
  if (screenId === '') return null;

  const elements = new Map();
  for (const line of lines) {
    const re = /\[(\d+)\]\s*([^\[]*)/g;
    let match;
    while ((match = re.exec(line)) !== null) {
      const id = Number(match[1]);
      const raw = match[2].trim();
      if (!Number.isSafeInteger(id) || raw === '' || elements.has(id)) continue;
      const { role, label } = splitRole(raw);
      elements.set(id, { id, role, label, raw });
    }
  }
  return { screenId, app, header, elements };
}

/**
 * Reduce the fixed indentation and the two boilerplate lines. The element
 * ids, order, roles and labels are preserved byte for byte after whitespace
 * normalization.
 *
 * @param {string} text
 * @param {{hasImage?: boolean}} [options]
 * @returns {{text: string, changed: boolean, beforeIds: number, afterIds: number}}
 */
export function compactScreenText(text, options = {}) {
  const source = String(text ?? '');
  if (source === '') return { text: source, changed: false, beforeIds: 0, afterIds: 0 };
  const parsed = parseScreen(source);
  if (parsed === null) return { text: source, changed: false, beforeIds: 0, afterIds: 0 };

  const beforeIds = parsed.elements.size;
  let pixelSuffix = '';
  const lines = source.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!/^截图上的数字是元素编号/.test(trimmed)) continue;
    const size = /(\d+)\s*[×x]\s*(\d+)/.exec(trimmed);
    if (options.hasImage === true && size !== null) pixelSuffix = `px${size[1]}x${size[2]}`;
  }
  const out = [];
  let lastBlank = false;

  for (const line of lines) {
    const trimmed = line.trim();

    if (/^截图时间[:：]/.test(trimmed)) continue;

    if (/^截图上的数字是元素编号/.test(trimmed)) continue;

    if (trimmed === '') {
      if (!lastBlank && out.length > 0) out.push('');
      lastBlank = true;
      continue;
    }
    lastBlank = false;

    if (HEADER_RE.test(line)) {
      let header = trimmed.replace(/\s*[·｜]\s*/g, '·');
      header = header.replace(/共\s*(\d+)\s*项/, '$1项');
      if (pixelSuffix !== '' && !header.includes(pixelSuffix)) header += '·' + pixelSuffix;
      out.push(header);
      continue;
    }

    if (/^\s*[^\[]{0,8}\[\d+\]/.test(line)) {
      // Halve the tree indentation; every two leading spaces become one.
      const indent = /^ */.exec(line)[0];
      let body = line.slice(indent.length).replace(/ {3,}/g, '  ').replace(/\s+$/, '');
      // `文本` is the renderer's default, non-interactive role. Keeping it on
      // every question line costs tokens without changing what can be tapped;
      // every other role (按钮/输入框/标签/…) stays.
      if (options.stripTextRole !== false) body = body.replace(/(\[\d+\]\s*)文本\s+([^\s\[])/g, '$1$2');
      out.push(' '.repeat(Math.ceil(indent.length / 2)) + body);
      continue;
    }

    out.push(trimmed);
  }

  const after = out.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
  const afterParsed = parseScreen(after);
  const afterIds = afterParsed === null ? 0 : afterParsed.elements.size;

  // Safety gate: never return a "compressed" text that lost an element id.
  if (afterIds !== beforeIds) {
    return { text: source, changed: false, beforeIds, afterIds: beforeIds };
  }
  return { text: after, changed: after !== source, beforeIds, afterIds };
}

/**
 * Find the element `target` refers to in `screen`. Exact label + role wins;
 * a unique substring match is the only fuzzy fallback. Ambiguity returns
 * `null` so the caller can leave the original error in place.
 *
 * @param {ReturnType<typeof parseScreen>} screen
 * @param {{role?: string, label?: string}|null} target
 * @returns {{id:number, role:string, label:string, raw:string}|null}
 */
export function resolveElement(screen, target) {
  if (screen === null || target === null || target === undefined) return null;
  const label = normalizeLabel(target.label);
  if (label === '') return null;
  const role = String(target.role ?? '');
  const all = [...screen.elements.values()];
  const sameRole = (element) => role === '' || element.role === role;

  const exact = all.filter((element) => normalizeLabel(element.label) === label && sameRole(element));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    const byRole = exact.filter((element) => element.role === role);
    return byRole.length === 1 ? byRole[0] : null;
  }

  const fuzzy = all.filter((element) => {
    const candidate = normalizeLabel(element.label);
    return candidate !== '' && sameRole(element) && (candidate.includes(label) || label.includes(candidate));
  });
  return fuzzy.length === 1 ? fuzzy[0] : null;
}

/**
 * Join the text blocks of a tool result.
 *
 * @param {Array<{type?: string, text?: string}>|undefined} content
 * @returns {string}
 */
export function textOf(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
    .map((block) => String(block.text ?? ''))
    .join('\n');
}

/**
 * Attachment ids of the images in a result, in order.
 *
 * @param {Array<object>|undefined} content
 * @returns {string[]}
 */
export function imageIdsOf(content) {
  if (!Array.isArray(content)) return [];
  const ids = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object' || block.type !== 'image') continue;
    const id = block.attachment?.attachmentId ?? block.attachment?.id ?? block.attachmentId;
    if (typeof id === 'string' && id !== '') ids.push(id);
  }
  return ids;
}
