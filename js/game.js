// ゲームエンジン: ガイドライン準拠のブロック仕様
// (7種のブロック / SRS回転と壁蹴り / 7種1巡ランダム / ホールド / ネクスト5個 / ゴースト / ロック遅延)

export const COLS = 10;
export const VISIBLE_ROWS = 20;
export const HIDDEN_ROWS = 20;
export const ROWS = VISIBLE_ROWS + HIDDEN_ROWS;
/** 画面に表示する、フィールド上の隠しエリアの行数 */
export const SHOWN_HIDDEN_ROWS = 2;

export const LOCK_DELAY = 500; // ms
export const MAX_LOCK_RESETS = 15;
export const MAX_GARBAGE_PER_LOCK = 8;

export const COLORS = {
  I: '#2ec4f0',
  O: '#f5d40c',
  T: '#a64bd6',
  S: '#43c045',
  Z: '#ee2b36',
  J: '#3d5ee0',
  L: '#f28a1c',
  G: '#6b7280', // おじゃまブロック
};

const BASE_SHAPES = {
  I: [
    [0, 0, 0, 0],
    [1, 1, 1, 1],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ],
  J: [
    [1, 0, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  L: [
    [0, 0, 1],
    [1, 1, 1],
    [0, 0, 0],
  ],
  O: [
    [1, 1],
    [1, 1],
  ],
  S: [
    [0, 1, 1],
    [1, 1, 0],
    [0, 0, 0],
  ],
  T: [
    [0, 1, 0],
    [1, 1, 1],
    [0, 0, 0],
  ],
  Z: [
    [1, 1, 0],
    [0, 1, 1],
    [0, 0, 0],
  ],
};

export const PIECE_TYPES = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];

function rotateCW(m) {
  const n = m.length;
  return m.map((row, y) => row.map((_, x) => m[n - 1 - x][y]));
}

/** CELLS[type][rot] = [[x, y], ...] (回転状態 0:初期 1:右 2:逆 3:左) */
export const CELLS = {};
for (const t of PIECE_TYPES) {
  CELLS[t] = [];
  let m = BASE_SHAPES[t];
  for (let r = 0; r < 4; r++) {
    const cells = [];
    m.forEach((row, y) => row.forEach((v, x) => v && cells.push([x, y])));
    CELLS[t].push(cells);
    m = rotateCW(m);
  }
}

// SRS 壁蹴りテーブル (x, y は上方向が正。適用時に y を反転する)
const KICKS_JLSTZ = {
  '01': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '10': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '12': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '21': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '23': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '32': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '30': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '03': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};
const KICKS_I = {
  '01': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '10': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '12': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
  '21': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '23': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '32': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '30': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '03': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};

// 攻撃力 (送るおじゃまブロックの段数)
const ATTACK_NORMAL = [0, 0, 1, 2, 4];
const ATTACK_TSPIN = [0, 2, 4, 6];
const ATTACK_TSPIN_MINI = [0, 0, 1];
const COMBO_TABLE = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5];
const PERFECT_CLEAR_BONUS = 10;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Game {
  /**
   * @param {number} seed 両プレイヤーで同じ値にすると同じ順番でブロックが出る
   * @param {(type: string, data?: any) => void} onEvent
   */
  constructor(seed, onEvent = () => {}) {
    this.board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    this.bagRng = mulberry32(seed);
    this.garbageRng = mulberry32((seed ^ 0x5bd1e995) >>> 0);
    this.onEvent = onEvent;
    this.queue = [];
    this.hold = null;
    this.holdUsed = false;
    this.pending = []; // [{ n, hole }]
    this.combo = -1;
    this.b2b = false;
    this.lines = 0;
    this.attackSent = 0;
    this.pieces = 0;
    this.softDrop = false;
    this.wasSoftDrop = false;
    this.over = false;
    this.piece = null;
    this.gravityAcc = 0;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.lowestY = 0;
    this.lastRotate = false;
    this.lastKick = -1;
    this.version = 0;
    this.refill();
    this.spawn();
  }

  get level() {
    return Math.min(15, 1 + Math.floor(this.lines / 10));
  }

  get pendingTotal() {
    return this.pending.reduce((s, g) => s + g.n, 0);
  }

  get next() {
    return this.queue.slice(0, 5);
  }

  gravityInterval() {
    const l = this.level;
    return Math.pow(0.8 - (l - 1) * 0.007, l - 1) * 1000;
  }

  changed() {
    this.version++;
  }

  refill() {
    while (this.queue.length < 14) {
      const bag = [...PIECE_TYPES];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.bagRng() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      this.queue.push(...bag);
    }
  }

  cellsOf(p, dx = 0, dy = 0, rot = p.rot) {
    return CELLS[p.type][rot].map(([x, y]) => [p.x + x + dx, p.y + y + dy]);
  }

  collides(p, dx = 0, dy = 0, rot = p.rot) {
    for (const [x, y] of this.cellsOf(p, dx, dy, rot)) {
      if (x < 0 || x >= COLS || y >= ROWS) return true;
      if (y >= 0 && this.board[y][x]) return true;
    }
    return false;
  }

  isFilled(x, y) {
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    return y >= 0 && !!this.board[y][x];
  }

  spawn(type) {
    const t = type ?? this.queue.shift();
    this.refill();
    const p = { type: t, rot: 0, x: t === 'O' ? 4 : 3, y: HIDDEN_ROWS - 2 };
    if (this.collides(p)) {
      this.topOut('block out');
      return;
    }
    this.piece = p;
    if (!this.collides(p, 0, 1)) p.y++;
    this.lowestY = p.y;
    this.lockTimer = 0;
    this.lockResets = 0;
    this.gravityAcc = 0;
    this.lastRotate = false;
    this.lastKick = -1;
    this.changed();
  }

  onGround() {
    return this.piece && this.collides(this.piece, 0, 1);
  }

  afterMove(rotated) {
    const p = this.piece;
    this.lastRotate = rotated;
    if (p.y > this.lowestY) {
      this.lowestY = p.y;
      this.lockResets = 0;
      this.lockTimer = 0;
    }
    if (this.onGround() && this.lockResets < MAX_LOCK_RESETS) {
      this.lockTimer = 0;
      this.lockResets++;
    }
    this.changed();
  }

  move(dx) {
    if (this.over || !this.piece) return false;
    if (this.collides(this.piece, dx, 0)) return false;
    this.piece.x += dx;
    this.afterMove(false);
    return true;
  }

  rotate(dir) {
    if (this.over || !this.piece) return false;
    const p = this.piece;
    if (p.type === 'O') return false;
    const to = (p.rot + dir + 4) % 4;
    const kicks = (p.type === 'I' ? KICKS_I : KICKS_JLSTZ)[`${p.rot}${to}`];
    for (let i = 0; i < kicks.length; i++) {
      const dx = kicks[i][0];
      const dy = -kicks[i][1];
      if (!this.collides(p, dx, dy, to)) {
        p.x += dx;
        p.y += dy;
        p.rot = to;
        this.lastKick = i;
        this.afterMove(true);
        return true;
      }
    }
    return false;
  }

  hardDrop() {
    if (this.over || !this.piece) return;
    let d = 0;
    while (!this.collides(this.piece, 0, 1)) {
      this.piece.y++;
      d++;
    }
    if (d > 0) this.lastRotate = false;
    this.lock();
  }

  holdPiece() {
    if (this.over || !this.piece || this.holdUsed) return;
    const cur = this.piece.type;
    const held = this.hold;
    this.hold = cur;
    this.holdUsed = true;
    this.piece = null;
    this.spawn(held ?? undefined);
  }

  ghostY() {
    const p = this.piece;
    let d = 0;
    while (!this.collides(p, 0, d + 1)) d++;
    return p.y + d;
  }

  update(dt) {
    if (this.over || !this.piece) return;
    const p = this.piece;
    const base = this.gravityInterval();
    const interval = this.softDrop ? base / 20 : base;
    if (this.softDrop && !this.wasSoftDrop) {
      // 押した瞬間は1段だけ落とす。通常の落下でたまっていた時間は持ち越さない (一気に落ちるのを防ぐ)
      this.gravityAcc = interval;
    } else {
      this.gravityAcc += dt;
    }
    this.wasSoftDrop = this.softDrop;
    // 1フレームで落ちるのは、経過時間に見合った段数まで (止まっていた分をまとめて落とさない)
    this.gravityAcc = Math.min(this.gravityAcc, Math.max(interval, dt));
    while (this.gravityAcc >= interval) {
      this.gravityAcc -= interval;
      if (!this.collides(p, 0, 1)) {
        p.y++;
        this.lastRotate = false;
        if (p.y > this.lowestY) {
          this.lowestY = p.y;
          this.lockResets = 0;
          this.lockTimer = 0;
        }
        this.changed();
      } else {
        this.gravityAcc = 0;
        break;
      }
    }
    if (this.onGround()) {
      this.lockTimer += dt;
      if (this.lockTimer >= LOCK_DELAY || this.lockResets >= MAX_LOCK_RESETS) this.lock();
    } else {
      this.lockTimer = 0;
    }
  }

  detectTSpin() {
    const p = this.piece;
    if (p.type !== 'T' || !this.lastRotate) return null;
    const corners = [
      [p.x, p.y],
      [p.x + 2, p.y],
      [p.x + 2, p.y + 2],
      [p.x, p.y + 2],
    ].map(([x, y]) => this.isFilled(x, y));
    const count = corners.filter(Boolean).length;
    if (count < 3) return null;
    // 向いている側の2つの角 (左上=0, 右上=1, 右下=2, 左下=3)
    const front = [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 0],
    ][p.rot];
    if ((corners[front[0]] && corners[front[1]]) || this.lastKick === 4) return 'full';
    return 'mini';
  }

  lock() {
    const p = this.piece;
    const tspin = this.detectTSpin();
    let allHidden = true;
    for (const [x, y] of this.cellsOf(p)) {
      if (y >= 0) this.board[y][x] = p.type;
      if (y >= HIDDEN_ROWS) allHidden = false;
    }
    this.piece = null;
    this.pieces++;

    const fullRows = [];
    for (let y = 0; y < ROWS; y++) {
      if (this.board[y].every((c) => c)) fullRows.push(y);
    }
    for (const y of fullRows) {
      this.board.splice(y, 1);
      this.board.unshift(Array(COLS).fill(null));
    }
    const n = fullRows.length;
    this.lines += n;

    if (allHidden && n === 0) {
      this.topOut('lock out');
      return;
    }

    let attack = 0;
    let difficult = false;
    let b2bBonus = false;
    if (tspin === 'full') {
      attack = ATTACK_TSPIN[n];
      difficult = n > 0;
    } else if (tspin === 'mini') {
      attack = ATTACK_TSPIN_MINI[n];
      difficult = n > 0;
    } else {
      attack = ATTACK_NORMAL[n];
      difficult = n === 4;
    }
    let perfect = false;
    if (n > 0) {
      this.combo++;
      if (difficult) {
        if (this.b2b) {
          attack += 1;
          b2bBonus = true;
        }
        this.b2b = true;
      } else {
        this.b2b = false;
      }
      attack += COMBO_TABLE[Math.min(this.combo, COMBO_TABLE.length - 1)];
      perfect = this.board.every((row) => row.every((c) => !c));
      if (perfect) attack += PERFECT_CLEAR_BONUS;
    } else {
      this.combo = -1;
    }

    // 送る前に、自分に溜まっているおじゃまブロックと相殺する
    let remaining = attack;
    while (remaining > 0 && this.pending.length) {
      const g = this.pending[0];
      const c = Math.min(g.n, remaining);
      g.n -= c;
      remaining -= c;
      if (g.n === 0) this.pending.shift();
    }

    if (n > 0 || tspin) {
      this.onEvent('clear', {
        lines: n,
        tspin,
        b2b: b2bBonus,
        combo: n > 0 ? this.combo : -1,
        perfect,
        attack,
      });
    }
    if (remaining > 0) {
      this.attackSent += remaining;
      this.onEvent('attack', remaining);
    }

    this.holdUsed = false;
    if (n === 0 && this.applyGarbage()) {
      this.topOut('garbage');
      return;
    }
    this.spawn();
  }

  receiveGarbage(n) {
    if (this.over || n <= 0) return;
    this.pending.push({ n, hole: Math.floor(this.garbageRng() * COLS) });
    this.changed();
  }

  /** 溜まっているおじゃまブロックを盤面に追加する。上にはみ出したら true */
  applyGarbage() {
    let total = 0;
    let overflow = false;
    while (this.pending.length && total < MAX_GARBAGE_PER_LOCK) {
      const g = this.pending[0];
      const take = Math.min(g.n, MAX_GARBAGE_PER_LOCK - total);
      for (let i = 0; i < take; i++) {
        const top = this.board.shift();
        if (top.some((c) => c)) overflow = true;
        const row = Array(COLS).fill('G');
        row[g.hole] = null;
        this.board.push(row);
      }
      total += take;
      g.n -= take;
      if (g.n === 0) this.pending.shift();
    }
    if (total > 0) this.changed();
    return overflow;
  }

  topOut(reason) {
    this.over = true;
    this.piece = null;
    this.changed();
    this.onEvent('topout', reason);
  }

  /**
   * 描画用の盤面 (表示する隠し行 + 見えている20行)。
   * '.' = 空、大文字 = ブロック、小文字 = ゴースト
   */
  grid({ ghost = true } = {}) {
    const top = HIDDEN_ROWS - SHOWN_HIDDEN_ROWS;
    const rows = [];
    for (let y = top; y < ROWS; y++) rows.push(this.board[y].map((c) => c || '.'));
    const p = this.piece;
    if (p) {
      if (ghost) {
        const gy = this.ghostY();
        for (const [x, y] of this.cellsOf(p, 0, gy - p.y)) {
          if (y >= top && rows[y - top][x] === '.') rows[y - top][x] = p.type.toLowerCase();
        }
      }
      for (const [x, y] of this.cellsOf(p)) {
        if (y >= top) rows[y - top][x] = p.type;
      }
    }
    return rows;
  }

  /** 対戦相手に送る状態 */
  snapshot() {
    return {
      b: this.grid({ ghost: false })
        .map((r) => r.join(''))
        .join(''),
      h: this.hold,
      n: this.next.join(''),
      g: this.pendingTotal,
      o: this.over,
      l: this.lines,
      a: this.attackSent,
    };
  }
}
