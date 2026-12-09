import { Game, COLS, VISIBLE_ROWS, SHOWN_HIDDEN_ROWS } from './game.js?v=6';
import { setupCanvas, drawBoard, drawPreview } from './render.js?v=6';
import { Net, describeError, normalizeCode } from './net.js?v=6';

// 更新したときは、ここと index.html・各 import の ?v= の数字をそろえて1つ増やす
const VERSION = 6;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const LOCAL = params.has('local');

const BOARD_ROWS = VISIBLE_ROWS + SHOWN_HIDDEN_ROWS;
const MY_CELL = 28;
const OPP_CELL = 20;
const DAS = 167; // 横移動の連続入力が始まるまで (ms)
const ARR = 33; // 連続入力の間隔 (ms)
const STATE_INTERVAL = 33; // 相手に盤面を送る間隔 (ms)
const EMPTY_ROWS = Array.from({ length: BOARD_ROWS }, () => '.'.repeat(COLS));

// ---- キャンバス ----
const myCtx = setupCanvas($('my-board'), COLS * MY_CELL, BOARD_ROWS * MY_CELL);
const oppCtx = setupCanvas($('opp-board'), COLS * OPP_CELL, BOARD_ROWS * OPP_CELL);
const holdCtx = setupCanvas($('hold-canvas'), 88, 60);
const nextCtx = setupCanvas($('next-canvas'), 88, 5 * 52);
const oppHoldCtx = setupCanvas($('opp-hold'), 60, 42);
const oppNextCtx = setupCanvas($('opp-next'), 60, 5 * 36);

// ---- 状態 ----
/** 'menu' | 'wait' | 'lobby' | 'countdown' | 'playing' | 'result' | 'disconnected' */
let phase = 'menu';
let solo = false;
let net = null;
let isHost = false;
let game = null;
let myReady = false;
let oppReady = false;
let oppState = null;
let countdownEnd = 0;
let lastSent = 0;
let sentVersion = -1;
let lastMatch = null;
let wins = 0;
let losses = 0;
let rtt = null; // 通信の往復時間 (ms)
let lastPing = 0;

// ---- 画面切り替え ----
function showScreen(name) {
  for (const s of ['menu', 'wait', 'game']) $(`screen-${s}`).classList.toggle('hidden', s !== name);
  document.body.classList.toggle('playing', name === 'game');
  document.body.classList.toggle('solo', solo);
}

function showOverlay({ title, text = '', titleClass = '', ready = null, status = '' }) {
  $('overlay').classList.remove('hidden');
  $('overlay-title').textContent = title;
  $('overlay-title').className = titleClass;
  $('overlay-text').textContent = text;
  const btn = $('btn-ready');
  btn.classList.toggle('hidden', ready === null);
  if (ready !== null) {
    btn.textContent = ready;
    btn.disabled = false;
  }
  $('overlay-status').textContent = status;
}

function hideOverlay() {
  $('overlay').classList.add('hidden');
}

function setMenuMessage(text) {
  $('menu-msg').textContent = text;
}

// ---- メニュー ----
$('btn-host').addEventListener('click', async () => {
  setMenuMessage('');
  solo = false;
  isHost = true;
  ensureNet();
  setMenuButtons(true);
  try {
    const code = await net.host();
    phase = 'wait';
    $('room-code').textContent = code;
    const url = new URL(location.href);
    url.search = '';
    url.searchParams.set('room', code);
    if (LOCAL) url.searchParams.set('local', '');
    $('share-url').value = url.toString();
    showScreen('wait');
  } catch (err) {
    setMenuMessage(describeError(err));
    freshNet();
  } finally {
    setMenuButtons(false);
  }
});

$('btn-join').addEventListener('click', joinRoom);
$('join-code').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joinRoom();
});

async function joinRoom() {
  const code = normalizeCode($('join-code').value);
  if (!code) {
    setMenuMessage('部屋コードを入力してください。');
    return;
  }
  setMenuMessage('接続しています…');
  $('menu-msg').classList.remove('error');
  solo = false;
  isHost = false;
  ensureNet();
  setMenuButtons(true);
  try {
    await net.join(code);
    setMenuMessage('');
  } catch (err) {
    $('menu-msg').classList.add('error');
    setMenuMessage(describeError(err));
    freshNet();
  } finally {
    $('menu-msg').classList.add('error');
    setMenuButtons(false);
  }
}

function setMenuButtons(disabled) {
  for (const id of ['btn-host', 'btn-join', 'btn-solo']) $(id).disabled = disabled;
}

$('btn-solo').addEventListener('click', () => {
  solo = true;
  wins = losses = 0;
  showScreen('game');
  game = null;
  startCountdown((Math.random() * 2 ** 32) >>> 0);
});

$('btn-copy').addEventListener('click', async () => {
  const input = $('share-url');
  try {
    await navigator.clipboard.writeText(input.value);
  } catch {
    input.select();
    document.execCommand('copy');
  }
  $('btn-copy').textContent = 'コピーしました';
  setTimeout(() => ($('btn-copy').textContent = 'コピー'), 1500);
});

$('btn-cancel').addEventListener('click', backToMenu);
$('btn-leave').addEventListener('click', backToMenu);

function backToMenu() {
  if (net?.open) net.send({ t: 'bye' });
  freshNet();
  phase = 'menu';
  solo = false;
  game = null;
  oppState = null;
  hideOverlay();
  $('countdown').classList.add('hidden');
  showScreen('menu');
}

// ---- 通信 ----
/** 新しい接続を用意し、仲介サーバーへの接続を裏で始めておく */
function freshNet() {
  resetNet();
  net = new Net({ local: LOCAL });
  net.prepare();
  net.on('open', onConnected);
  net.on('message', onMessage);
  net.on('close', onDisconnected);
  net.on('error', (err) => {
    if (phase === 'menu' || phase === 'wait') setMenuMessage(describeError(err));
  });
}

function resetNet() {
  if (net) net.close();
  net = null;
  rtt = null;
}

/** 使える (まだ部屋を作っても参加してもいない) 接続を用意する */
function ensureNet() {
  if (!net || net.closed || net.role) freshNet();
}

function onConnected() {
  wins = losses = 0;
  lastMatch = null;
  enterLobby('対戦相手とつながりました！', '準備ができたら「準備OK」を押してください。');
}

function enterLobby(title, text) {
  phase = 'lobby';
  myReady = false;
  oppReady = false;
  showScreen('game');
  showOverlay({ title, text, ready: '準備OK' });
  updateOppWait();
}

function onDisconnected() {
  if (phase === 'menu') return;
  if (phase === 'wait') {
    // 相手が待機中に抜けた: そのまま待ち続ける
    return;
  }
  phase = 'disconnected';
  if (game && !game.over) game.over = true;
  $('countdown').classList.add('hidden');
  showOverlay({ title: '接続が切れました', text: '相手との接続が切れました。', ready: null });
  resetNet();
}

function onMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.t) {
    case 'ready':
      oppReady = !!msg.v;
      updateReadyStatus();
      if (isHost) maybeStart();
      break;
    case 'start':
      if (!isHost) startCountdown(msg.seed >>> 0);
      break;
    case 'state':
      oppState = msg;
      break;
    case 'attack':
      if (phase === 'playing' && game && !game.over) game.receiveGarbage(Math.min(20, msg.n | 0));
      break;
    case 'over':
      if (oppState) oppState.o = true;
      if (phase === 'playing' || phase === 'countdown') endMatch(true);
      break;
    case 'bye':
      onDisconnected();
      break;
    case 'ping':
      net?.send({ t: 'pong', ts: msg.ts });
      break;
    case 'pong':
      if (typeof msg.ts === 'number') {
        const r = performance.now() - msg.ts;
        rtt = rtt === null ? r : rtt * 0.7 + r * 0.3;
        updatePing();
      }
      break;
  }
}

$('btn-ready').addEventListener('click', () => {
  if (solo) {
    startCountdown((Math.random() * 2 ** 32) >>> 0);
    return;
  }
  if (!net || !net.open) return;
  myReady = true;
  net.send({ t: 'ready', v: true });
  $('btn-ready').disabled = true;
  $('btn-ready').textContent = '相手を待っています…';
  updateReadyStatus();
  if (isHost) maybeStart();
});

function updateReadyStatus() {
  if (phase !== 'lobby' && phase !== 'result') return;
  $('overlay-status').textContent = oppReady ? '相手は準備OKです' : '相手はまだ準備中です';
}

function maybeStart() {
  if (!myReady || !oppReady) return;
  if (phase !== 'lobby' && phase !== 'result') return;
  const seed = (Math.random() * 2 ** 32) >>> 0;
  net.send({ t: 'start', seed });
  startCountdown(seed);
}

// ---- 試合 ----
function startCountdown(seed) {
  phase = 'countdown';
  document.activeElement?.blur?.(); // 入力欄にカーソルが残っていてもキー操作が効くように
  myReady = false;
  oppReady = false;
  oppState = null;
  sentVersion = -1;
  lastMatch = null;
  game = new Game(seed, onGameEvent);
  input.reset();
  hideOverlay();
  showScreen('game');
  countdownEnd = performance.now() + 3000;
  $('countdown').classList.remove('hidden');
  $('my-action').classList.remove('show');
  updateOppWait();
}

function onGameEvent(type, data) {
  if (type === 'attack') {
    if (net) net.send({ t: 'attack', n: data });
  } else if (type === 'clear') {
    showAction(data);
  } else if (type === 'topout') {
    if (solo) {
      phase = 'result';
      showOverlay({
        title: 'ゲームオーバー',
        text: `消したライン: ${game.lines}\n置いたブロック: ${game.pieces}`,
        titleClass: 'lose',
        ready: 'もう一度',
      });
    } else {
      net?.send({ t: 'state', ...game.snapshot() });
      net?.send({ t: 'over' });
      endMatch(false);
    }
  }
}

function endMatch(win) {
  if (phase !== 'playing' && phase !== 'countdown') return;
  phase = 'result';
  $('countdown').classList.add('hidden');
  if (game) game.over = true;
  if (win) wins++;
  else losses++;
  lastMatch = { win };
  showOverlay({
    title: win ? '勝ち！' : '負け…',
    titleClass: win ? 'win' : 'lose',
    text: `消したライン: ${game.lines}　送った攻撃: ${game.attackSent}\n通算成績: ${wins}勝 ${losses}敗`,
    ready: 'もう一度',
    status: '',
  });
}

let actionTimer = 0;
function showAction({ lines, tspin, b2b, combo, perfect, attack }) {
  const parts = [];
  if (b2b) parts.push('B2B');
  if (tspin === 'full') parts.push('Tスピン');
  if (tspin === 'mini') parts.push('Tスピン ミニ');
  const lineNames = ['', 'シングル', 'ダブル', 'トリプル', '4ライン'];
  if (lines > 0) parts.push(lineNames[lines]);
  let html = parts.join(' ');
  if (combo >= 1) html += `<br>${combo} REN`;
  if (perfect) html += '<br>パーフェクト！';
  if (!html) return;
  if (attack > 0) html += `<span class="atk">+${attack}</span>`;
  const el = $('my-action');
  el.innerHTML = html;
  el.classList.add('show');
  clearTimeout(actionTimer);
  actionTimer = setTimeout(() => el.classList.remove('show'), 1200);
}

// ---- キー入力 ----
const KEYMAP = {
  ShiftLeft: 'hard',
  ShiftRight: 'hard',
  KeyJ: 'left',
  KeyL: 'right',
  KeyI: 'soft',
  KeyA: 'ccw',
  KeyD: 'cw',
  KeyW: 'hold',
};
// e.code が取れない環境向けに、文字 (e.key) でも判定する
const KEYMAP_BY_CHAR = { shift: 'hard', j: 'left', l: 'right', i: 'soft', a: 'ccw', d: 'cw', w: 'hold' };

function keyAction(e) {
  return KEYMAP[e.code] || KEYMAP_BY_CHAR[String(e.key || '').toLowerCase()];
}

const input = {
  held: new Set(),
  dir: 0,
  das: 0,
  arr: 0,
  reset() {
    this.held.clear();
    this.dir = 0;
    this.das = 0;
    this.arr = 0;
  },
  setDir(dir) {
    this.dir = dir;
    this.das = 0;
    this.arr = 0;
  },
  update(dt) {
    if (!game) return;
    game.softDrop = this.held.has('soft');
    if (!this.dir) return;
    const prev = this.das;
    this.das += dt;
    if (this.das < DAS) return;
    if (prev < DAS) {
      game.move(this.dir);
      this.arr = this.das - DAS;
    } else {
      this.arr += dt;
    }
    while (this.arr >= ARR) {
      this.arr -= ARR;
      if (!game.move(this.dir)) {
        this.arr = 0;
        break;
      }
    }
  },
};

window.addEventListener('keydown', (e) => {
  // スペースキーで「準備OK」「もう一度」を押す
  if (e.code === 'Space' || e.key === ' ') {
    const btn = $('btn-ready');
    if (!$('overlay').classList.contains('hidden') && !btn.classList.contains('hidden')) {
      e.preventDefault();
      if (!e.repeat && !btn.disabled) {
        document.activeElement?.blur?.();
        btn.click();
      }
      return;
    }
    if (phase === 'playing' || phase === 'countdown') e.preventDefault(); // 画面がスクロールしないように
  }
  const action = keyAction(e);
  if (!action) return;
  if (phase !== 'playing' && phase !== 'countdown') return;
  e.preventDefault();
  if (e.repeat) return;
  input.held.add(action);
  const playing = phase === 'playing' && game && !game.over;
  switch (action) {
    case 'left':
    case 'right': {
      const dir = action === 'left' ? -1 : 1;
      input.setDir(dir);
      if (playing) game.move(dir);
      break;
    }
    case 'hard':
      if (playing) game.hardDrop();
      break;
    case 'cw':
      if (playing) game.rotate(1);
      break;
    case 'ccw':
      if (playing) game.rotate(-1);
      break;
    case 'hold':
      if (playing) game.holdPiece();
      break;
  }
});

window.addEventListener('keyup', (e) => {
  const action = keyAction(e);
  if (!action) return;
  input.held.delete(action);
  if (action === 'left' && input.dir === -1) input.setDir(input.held.has('right') ? 1 : 0);
  if (action === 'right' && input.dir === 1) input.setDir(input.held.has('left') ? -1 : 0);
});

window.addEventListener('blur', () => input.reset());

function leavePage() {
  if (net) {
    if (net.open) net.send({ t: 'bye' });
    net.close();
  }
}
window.addEventListener('pagehide', leavePage);
window.addEventListener('beforeunload', leavePage);

// ---- 描画 ----
function renderMine() {
  if (game) {
    drawBoard(myCtx, game.grid(), MY_CELL, { dead: game.over && lastMatch?.win !== true });
  } else {
    drawBoard(myCtx, EMPTY_ROWS, MY_CELL);
  }
  holdCtx.clearRect(0, 0, 88, 60);
  if (game?.hold) drawPreview(holdCtx, game.hold, 44, 30, 18, { dim: game.holdUsed });
  nextCtx.clearRect(0, 0, 88, 5 * 52);
  if (game) game.next.forEach((t, i) => drawPreview(nextCtx, t, 44, 26 + i * 52, i === 0 ? 20 : 16));
  const pending = game ? game.pendingTotal : 0;
  $('my-meter').style.height = `${Math.min(100, (pending / VISIBLE_ROWS) * 100)}%`;
  $('my-stats').innerHTML = game
    ? `ライン<br><b>${game.lines}</b><br>攻撃<br><b>${game.attackSent}</b><br>レベル<br><b>${game.level}</b>` +
      (solo ? '' : `<br>成績<br><b>${wins}-${losses}</b>`)
    : '';
}

function renderOpp() {
  if (solo) return;
  const s = oppState;
  let rows = EMPTY_ROWS;
  if (s && typeof s.b === 'string' && s.b.length === COLS * BOARD_ROWS) {
    rows = [];
    for (let y = 0; y < BOARD_ROWS; y++) rows.push(s.b.slice(y * COLS, (y + 1) * COLS));
  }
  drawBoard(oppCtx, rows, OPP_CELL, { dead: !!s?.o });
  oppHoldCtx.clearRect(0, 0, 60, 42);
  if (s?.h) drawPreview(oppHoldCtx, s.h, 30, 21, 12);
  oppNextCtx.clearRect(0, 0, 60, 5 * 36);
  if (s?.n) [...s.n].slice(0, 5).forEach((t, i) => drawPreview(oppNextCtx, t, 30, 18 + i * 36, 11));
  $('opp-meter').style.height = `${Math.min(100, ((s?.g || 0) / VISIBLE_ROWS) * 100)}%`;
  $('opp-stats').innerHTML = s ? `ライン<br><b>${s.l | 0}</b><br>攻撃<br><b>${s.a | 0}</b>` : '';
}

function updatePing() {
  const el = $('ping');
  if (rtt === null || !net?.open) {
    el.textContent = '';
    return;
  }
  const ms = Math.round(rtt);
  el.textContent = `通信 ${ms}ms`;
  el.className = 'ping ' + (ms < 80 ? 'good' : ms < 200 ? 'ok' : 'bad');
}

function updateOppWait() {
  const el = $('opp-wait');
  if (phase === 'lobby') el.textContent = '相手の準備を\n待っています';
  else el.textContent = '';
}

// ---- メインループ ----
let last = performance.now();
function frame(now) {
  const dt = Math.min(now - last, 100);
  last = now;

  if (phase === 'countdown') {
    const remain = countdownEnd - now;
    if (remain <= 0) {
      phase = 'playing';
      $('countdown').textContent = 'GO!';
      setTimeout(() => {
        if (phase === 'playing') $('countdown').classList.add('hidden');
      }, 500);
      input.setDir(input.held.has('left') ? -1 : input.held.has('right') ? 1 : 0);
    } else {
      $('countdown').textContent = String(Math.ceil(remain / 1000));
    }
  }

  if (phase === 'playing' && game && !game.over) {
    input.update(dt);
    game.update(dt);
  }

  if (net && net.open && now - lastPing >= 2000) {
    net.send({ t: 'ping', ts: now });
    lastPing = now;
  }

  if (net && net.open && game && game.version !== sentVersion && now - lastSent >= STATE_INTERVAL) {
    net.send({ t: 'state', ...game.snapshot() });
    sentVersion = game.version;
    lastSent = now;
  }

  if (phase !== 'menu' && phase !== 'wait') {
    renderMine();
    renderOpp();
  }
  requestAnimationFrame(frame);
}

// ---- 起動 ----
if (LOCAL || params.has('peerhost')) window.__debug = { get game() { return game; } }; // 動作確認用 (?local のときだけ)

const roomParam = normalizeCode(params.get('room'));
$('version').textContent = `v${VERSION}`;
showScreen('menu');
freshNet();
requestAnimationFrame(frame);
if (roomParam) {
  // 招待リンクから開いたときは、そのまま参加する
  $('join-code').value = roomParam;
  const q = new URLSearchParams(location.search);
  q.delete('room');
  history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : ''));
  joinRoom();
}
