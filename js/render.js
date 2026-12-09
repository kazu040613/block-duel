import { COLORS, CELLS, COLS, SHOWN_HIDDEN_ROWS } from './game.js?v=10';

/** 高解像度ディスプレイでもくっきり描くための準備 */
export function setupCanvas(canvas, width, height) {
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

export function drawCell(ctx, x, y, s, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, s, s);
  const e = Math.max(2, s * 0.14);
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(x, y, s, e);
  ctx.fillRect(x, y, e, s);
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(x, y + s - e, s, e);
  ctx.fillRect(x + s - e, y, e, s);
  ctx.strokeStyle = 'rgba(0,0,0,0.4)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1);
}

function drawGhost(ctx, x, y, s, color) {
  ctx.fillStyle = color + '33';
  ctx.fillRect(x + 1, y + 1, s - 2, s - 2);
  ctx.strokeStyle = color + 'aa';
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 2, y + 2, s - 4, s - 4);
}

/**
 * @param {string[][]|string[]} rows 盤面 (先頭 SHOWN_HIDDEN_ROWS 行は隠しエリア)
 */
export function drawBoard(ctx, rows, s, { dead = false } = {}) {
  const h = rows.length;
  const W = COLS * s;
  const top = SHOWN_HIDDEN_ROWS * s;
  ctx.clearRect(0, 0, W, h * s);
  ctx.fillStyle = '#0b0f1e';
  ctx.fillRect(0, top, W, h * s - top);

  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 1; x < COLS; x++) {
    ctx.moveTo(x * s + 0.5, top);
    ctx.lineTo(x * s + 0.5, h * s);
  }
  for (let y = SHOWN_HIDDEN_ROWS + 1; y < h; y++) {
    ctx.moveTo(0, y * s + 0.5);
    ctx.lineTo(W, y * s + 0.5);
  }
  ctx.stroke();

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < COLS; x++) {
      const c = rows[y][x];
      if (!c || c === '.') continue;
      const upper = c.toUpperCase();
      const color = COLORS[upper] || COLORS.G;
      if (c !== upper) drawGhost(ctx, x * s, y * s, s, color);
      else drawCell(ctx, x * s, y * s, s, dead ? '#3a3f4f' : color);
    }
  }

  // 天井ライン
  ctx.fillStyle = 'rgba(255,80,80,0.35)';
  ctx.fillRect(0, top - 1, W, 2);
}

/** ホールド・ネクスト用の小さなブロックを (cx, cy) を中心に描く */
export function drawPreview(ctx, type, cx, cy, s, { dim = false } = {}) {
  if (!type) return;
  const cells = CELLS[type][0];
  const xs = cells.map((c) => c[0]);
  const ys = cells.map((c) => c[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(...xs) - minX + 1;
  const h = Math.max(...ys) - minY + 1;
  const ox = cx - (w * s) / 2;
  const oy = cy - (h * s) / 2;
  for (const [x, y] of cells) {
    drawCell(ctx, ox + (x - minX) * s, oy + (y - minY) * s, s, dim ? '#4b5060' : COLORS[type]);
  }
}
