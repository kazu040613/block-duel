// ゲームのルールのテスト:  node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, ROWS, COLS, CELLS, PIECE_TYPES, HIDDEN_ROWS, MAX_LOCK_RESETS, LOCK_DELAY } from '../js/game.js';

function collect(seed = 1) {
  const events = [];
  const game = new Game(seed, (type, data) => events.push({ type, data }));
  return { game, events };
}

function clearBoard(g) {
  for (const row of g.board) row.fill(null);
}

test('7種1巡: 7個ごとに全種類が1回ずつ出る', () => {
  const g = new Game(123);
  const seq = [g.piece.type];
  for (let i = 0; i < 27; i++) {
    g.holdUsed = false;
    seq.push(g.queue.shift());
    g.refill();
  }
  for (let i = 0; i < 28; i += 7) assert.deepEqual(seq.slice(i, i + 7).sort(), [...PIECE_TYPES].sort());
});

test('同じシードなら同じ順番でブロックが出る', () => {
  const a = new Game(42);
  const b = new Game(42);
  assert.equal(a.piece.type, b.piece.type);
  assert.deepEqual(a.queue, b.queue);
  assert.notDeepEqual(new Game(43).queue.slice(0, 14), a.queue.slice(0, 14));
});

test('ブロックの形: 4つのマスでできていて、4回転で元に戻る', () => {
  for (const t of PIECE_TYPES) {
    for (const cells of CELLS[t]) assert.equal(cells.length, 4);
  }
  assert.deepEqual(CELLS.T[0], [[1, 0], [0, 1], [1, 1], [2, 1]]);
  assert.deepEqual(CELLS.T[1], [[1, 0], [1, 1], [2, 1], [1, 2]]);
  assert.deepEqual(CELLS.I[1], [[2, 0], [2, 1], [2, 2], [2, 3]]);
});

test('出現位置: 中央 (I/JLSTZ は 4-7 列目、O は 5-6 列目) に出る', () => {
  for (const t of PIECE_TYPES) {
    const g = new Game(1);
    g.piece = null;
    g.spawn(t);
    const xs = g.cellsOf(g.piece).map((c) => c[0]);
    if (t === 'O') assert.deepEqual([Math.min(...xs), Math.max(...xs)], [4, 5]);
    else if (t === 'I') assert.deepEqual([Math.min(...xs), Math.max(...xs)], [3, 6]);
    else assert.deepEqual([Math.min(...xs), Math.max(...xs)], [3, 5]);
    // 出現直後は見えている範囲の一番上にかかっている
    const ys = g.cellsOf(g.piece).map((c) => c[1]);
    assert.ok(Math.max(...ys) >= HIDDEN_ROWS);
  }
});

test('移動: 壁で止まる', () => {
  const g = new Game(1);
  g.piece = { type: 'O', rot: 0, x: 4, y: 30 };
  let n = 0;
  while (g.move(-1)) n++;
  assert.equal(n, 4);
  assert.equal(g.move(-1), false);
  while (g.move(1));
  assert.equal(Math.max(...g.cellsOf(g.piece).map((c) => c[0])), COLS - 1);
});

test('SRS: 壁際の I ブロックは壁蹴りで回転できる', () => {
  const g = new Game(1);
  clearBoard(g);
  g.piece = { type: 'I', rot: 1, x: -2, y: 30 }; // 縦向きで左の壁にぴったり
  assert.equal(g.collides(g.piece), false);
  assert.equal(g.rotate(1), true);
  assert.equal(g.piece.rot, 2);
  assert.ok(g.cellsOf(g.piece).every(([x]) => x >= 0));
});

test('SRS: O ブロックは回転しない', () => {
  const g = new Game(1);
  g.piece = { type: 'O', rot: 0, x: 4, y: 30 };
  assert.equal(g.rotate(1), false);
});

test('ライン消し: 4ライン + パーフェクトクリアの攻撃', () => {
  const { game: g, events } = collect();
  clearBoard(g);
  for (let y = ROWS - 4; y < ROWS; y++) for (let x = 1; x < COLS; x++) g.board[y][x] = 'G';
  g.piece = { type: 'I', rot: 1, x: -2, y: 25 };
  g.hardDrop();
  assert.equal(g.lines, 4);
  const clear = events.find((e) => e.type === 'clear').data;
  assert.equal(clear.lines, 4);
  assert.equal(clear.perfect, true);
  assert.equal(events.find((e) => e.type === 'attack').data, 4 + 10);
});

test('Tスピン ダブル: 回転で差し込むと判定され 4 段攻撃', () => {
  const { game: g, events } = collect(2);
  clearBoard(g);
  const by = ROWS - 1;
  for (let x = 0; x < COLS; x++) {
    if (x !== 4) g.board[by][x] = 'G';
    if (x < 3 || x > 5) g.board[by - 1][x] = 'G';
  }
  g.board[by - 2][3] = 'G';
  // 2段目の上に残る1マスを置き、パーフェクトクリアにならないようにする
  g.board[by - 2][9] = 'G';
  g.piece = { type: 'T', rot: 1, x: 3, y: by - 2 };
  assert.equal(g.collides(g.piece, 0, 1), true);
  assert.equal(g.rotate(1), true);
  assert.deepEqual([g.piece.rot, g.piece.x, g.piece.y], [2, 3, by - 2]);
  g.lock();
  const clear = events.find((e) => e.type === 'clear').data;
  assert.equal(clear.tspin, 'full');
  assert.equal(clear.lines, 2);
  assert.equal(events.find((e) => e.type === 'attack').data, 4);
});

test('B2B: 4ラインを続けると +1', () => {
  const { game: g, events } = collect();
  for (let k = 0; k < 2; k++) {
    clearBoard(g);
    for (let y = ROWS - 5; y < ROWS; y++) for (let x = 1; x < COLS; x++) g.board[y][x] = 'G';
    g.piece = { type: 'I', rot: 1, x: -2, y: 25 };
    g.hardDrop();
    // 次のブロックを置くまで REN が続かないよう、ライン消しなしで1つ置く
    if (k === 0) {
      clearBoard(g);
      g.piece = { type: 'O', rot: 0, x: 4, y: 25 };
      g.hardDrop();
    }
  }
  const attacks = events.filter((e) => e.type === 'attack').map((e) => e.data);
  assert.deepEqual(attacks, [4, 5]);
});

test('おじゃまブロック: 受けた分だけ穴1つの行がせり上がる / 相殺できる', () => {
  const g = new Game(3);
  clearBoard(g);
  g.receiveGarbage(3);
  assert.equal(g.pendingTotal, 3);
  g.piece = { type: 'O', rot: 0, x: 0, y: 25 };
  g.hardDrop();
  const rows = g.board.slice(ROWS - 3);
  for (const r of rows) assert.equal(r.filter((c) => c === 'G').length, COLS - 1);
  const hole = rows[0].indexOf(null);
  assert.ok(rows.every((r) => r.indexOf(null) === hole));

  // 相殺
  const { game: h, events } = collect(4);
  clearBoard(h);
  h.receiveGarbage(3);
  for (let y = ROWS - 4; y < ROWS; y++) for (let x = 1; x < COLS; x++) h.board[y][x] = 'G';
  h.board[ROWS - 5][5] = 'G';
  h.piece = { type: 'I', rot: 1, x: -2, y: 25 };
  h.hardDrop();
  assert.equal(h.pendingTotal, 0);
  assert.equal(events.find((e) => e.type === 'attack')?.data, 1); // 4 - 3
});

test('ロック遅延: 0.5秒で固定、移動でリセットは最大15回まで', () => {
  const g = new Game(5);
  clearBoard(g);
  g.piece = { type: 'T', rot: 0, x: 3, y: ROWS - 2 };
  g.update(LOCK_DELAY - 10);
  assert.ok(g.piece && g.piece.type === 'T' && g.pieces === 0);
  let dir = 1;
  for (let i = 0; i < MAX_LOCK_RESETS - 1; i++) {
    g.move(dir);
    dir = -dir;
    g.update(LOCK_DELAY - 10);
    assert.equal(g.pieces, 0, `リセット ${i + 1} 回目で固定されてしまった`);
  }
  g.move(dir);
  g.update(1);
  assert.equal(g.pieces, 1);
});

test('ソフトドロップ: 押した瞬間は1段だけ落ち、一気に落ちない', () => {
  const g = new Game(9);
  clearBoard(g);
  g.piece = { type: 'T', rot: 0, x: 3, y: 20 };
  g.update(900); // 通常の落下 (1段/1秒) の待ち時間がたまった状態
  assert.equal(g.piece.y, 20);
  g.softDrop = true;
  g.update(16);
  assert.equal(g.piece.y, 21, '押した瞬間に1段より多く落ちた');
  // 押し続けると 1段/50ms で落ちる
  for (let i = 0; i < 6; i++) g.update(16.7);
  assert.ok(g.piece.y >= 22 && g.piece.y <= 23, `y=${g.piece.y}`);
  // 離したら通常の速さに戻る
  g.softDrop = false;
  const y = g.piece.y;
  g.update(16);
  assert.equal(g.piece.y, y);
  assert.equal(g.pieces, 0, '固定されてしまった');
});

test('ソフトドロップを短く何度押しても、押した回数ぶんしか落ちない', () => {
  const g = new Game(10);
  clearBoard(g);
  g.piece = { type: 'T', rot: 0, x: 3, y: 20 };
  for (let i = 0; i < 5; i++) {
    g.update(800);
    g.softDrop = true;
    g.update(16);
    g.softDrop = false;
    g.update(16);
  }
  assert.ok(g.piece.y <= 20 + 5 + 4, `y=${g.piece.y}`); // 押した回数 + 通常落下ぶん
});

test('ホールド: 1回置くまでに1回だけ', () => {
  const g = new Game(6);
  const first = g.piece.type;
  const second = g.queue[0];
  g.holdPiece();
  assert.equal(g.hold, first);
  assert.equal(g.piece.type, second);
  g.holdPiece();
  assert.equal(g.piece.type, second);
  g.hardDrop();
  g.holdPiece();
  assert.equal(g.piece.type, first);
});

test('ゲームオーバー: 積み上がると topout が起きる', () => {
  const { game: g, events } = collect(7);
  for (let i = 0; i < 100 && !g.over; i++) g.hardDrop();
  assert.equal(g.over, true);
  assert.ok(events.some((e) => e.type === 'topout'));
});

test('相手に送る状態は 22 行 x 10 列', () => {
  const g = new Game(8);
  const s = g.snapshot();
  assert.equal(s.b.length, 22 * COLS);
  assert.equal(s.n.length, 5);
});
