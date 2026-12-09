// 操作キーの設定。ブラウザごとに localStorage に保存する。

const STORAGE_KEY = 'blockduel-keys-v1';

/** ゲーム中の操作 (同じキーを2つの操作に割り当てることはできない) */
export const GAME_ACTIONS = [
  { id: 'left', label: '左に移動' },
  { id: 'right', label: '右に移動' },
  { id: 'hard', label: 'ハードドロップ' },
  { id: 'soft', label: 'ソフトドロップ' },
  { id: 'ccw', label: '左回転' },
  { id: 'cw', label: '右回転' },
  { id: 'hold', label: 'ホールド' },
];

/** 試合の前後に使う操作 (ゲーム中の操作と同じキーでもよい) */
export const MENU_ACTIONS = [{ id: 'ready', label: '準備OK / もう一度' }];

export const ALL_ACTIONS = [...GAME_ACTIONS, ...MENU_ACTIONS];
export const SLOTS = 2; // 1つの操作に割り当てられるキーの数

export const DEFAULT_KEYS = {
  left: ['KeyJ'],
  right: ['KeyL'],
  hard: ['ShiftLeft', 'ShiftRight'],
  soft: ['KeyI'],
  ccw: ['KeyA'],
  cw: ['KeyD'],
  hold: ['KeyW'],
  ready: ['Space'],
};

/** 割り当てできないキー (設定画面の操作に使う) */
export const RESERVED = new Set(['Escape', 'Backspace', 'Delete', 'Tab']);

function clone(keys) {
  const out = {};
  for (const a of ALL_ACTIONS) out[a.id] = [...(keys[a.id] || [])];
  return out;
}

export function loadKeys() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      const out = {};
      for (const a of ALL_ACTIONS) {
        const list = Array.isArray(saved[a.id]) ? saved[a.id] : DEFAULT_KEYS[a.id];
        out[a.id] = list.filter((c) => typeof c === 'string' && c && !RESERVED.has(c)).slice(0, SLOTS);
      }
      return out;
    }
  } catch {
    /* 壊れた設定は無視して初期設定を使う */
  }
  return clone(DEFAULT_KEYS);
}

export function saveKeys(keys) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
  } catch {
    /* 保存できない環境 (プライベートブラウズなど) では、このページを開いている間だけ有効 */
  }
}

export function defaultKeys() {
  return clone(DEFAULT_KEYS);
}

/**
 * action の slot 番目にキーを割り当てる。
 * ゲーム中の操作どうしで同じキーがあれば、そちらからは外す。
 * @returns 外された操作の id (なければ null)
 */
export function assignKey(keys, action, slot, code) {
  if (keys[action].includes(code)) return null; // すでにこの操作に割り当て済み
  let removedFrom = null;
  const isGame = GAME_ACTIONS.some((a) => a.id === action);
  const group = isGame ? GAME_ACTIONS : MENU_ACTIONS;
  for (const a of group) {
    const idx = keys[a.id].indexOf(code);
    if (idx !== -1) {
      keys[a.id].splice(idx, 1);
      removedFrom = a.id;
    }
  }
  const list = keys[action];
  if (slot < list.length) list[slot] = code;
  else list.push(code);
  keys[action] = list.slice(0, SLOTS);
  return removedFrom;
}

export function clearKey(keys, action, slot) {
  keys[action].splice(slot, 1);
}

/** キーコード → ゲーム中の操作 */
export function gameCodeMap(keys) {
  const map = {};
  for (const a of GAME_ACTIONS) for (const c of keys[a.id]) map[c] = a.id;
  return map;
}

const NAMES = {
  Space: 'Space',
  ShiftLeft: '左Shift',
  ShiftRight: '右Shift',
  ControlLeft: '左Ctrl',
  ControlRight: '右Ctrl',
  AltLeft: '左Alt',
  AltRight: '右Alt',
  MetaLeft: '左⌘/Win',
  MetaRight: '右⌘/Win',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Enter: 'Enter',
  NumpadEnter: 'テンキーEnter',
  CapsLock: 'CapsLock',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  IntlRo: '\\ (ろ)',
  IntlYen: '¥',
  Minus: '-',
  Equal: '^ / =',
  Backquote: '半角/全角',
  NonConvert: '無変換',
  Convert: '変換',
  KanaMode: 'かな',
  Lang1: 'かな',
  Lang2: '英数',
};

export function keyLabel(code) {
  if (!code) return '';
  if (NAMES[code]) return NAMES[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return 'テンキー' + code.slice(6);
  if (/^F\d+$/.test(code)) return code;
  return code.replace(/^Numpad/, 'テンキー');
}
