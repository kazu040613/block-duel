// 画面を実際に動かす通しテスト:  npm run test:e2e
// 手元で PeerJS の仲介サーバーを立てて、2つのブラウザを実際に WebRTC でつないで対戦させる。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { PeerServer } = require('peer');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

function startStatic() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const file = path.join(ROOT, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

/** 仲介サーバー。テストのために止めたり、また動かしたりできる */
function startPeerServer(port) {
  return new Promise((r) => {
    PeerServer({ port, host: '127.0.0.1', path: '/' }, (server) => {
      const sockets = new Set();
      server.on('connection', (sock) => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
      });
      r({
        stop: () =>
          new Promise((done) => {
            server.close(() => done());
            for (const sock of sockets) sock.destroy();
          }),
      });
    });
  });
}

const results = [];
async function check(name, fn) {
  const t = Date.now();
  try {
    const info = await fn();
    results.push({ name, ok: true });
    console.log(`ok   ${name} (${Date.now() - t}ms)${info ? ' — ' + info : ''}`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`FAIL ${name}\n     ${e.message.split('\n')[0]}`);
  }
}
function assert(c, msg) {
  if (!c) throw new Error(msg);
}

(async () => {
  const web = await startStatic();
  const peerPort = 9000 + Math.floor(Math.random() * 500);
  let peer = await startPeerServer(peerPort);
  const BASE = `http://127.0.0.1:${web.address().port}/`;
  const Q = `?peerhost=127.0.0.1&peerport=${peerPort}`;
  const browser = await chromium.launch();
  const errors = [];

  async function open(name, query = Q) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    p.on('console', (m) => m.type() === 'error' && errors.push(`${name}: ${m.text()}`));
    await p.goto(BASE + query);
    return p;
  }
  const game = (p, fn, arg) => p.evaluate(fn, arg);

  async function connectPair(query = Q) {
    const a = await open('A', query);
    const b = await open('B', query);
    await a.waitForTimeout(300); // 人がボタンを押すまでの間に仲介サーバーへの接続が済む
    let t = Date.now();
    await a.click('#btn-host');
    await a.waitForSelector('#screen-wait:not(.hidden)');
    const hostMs = Date.now() - t;
    const code = await a.textContent('#room-code');
    await b.fill('#join-code', code);
    t = Date.now();
    await b.click('#btn-join');
    await b.waitForSelector('#btn-ready:visible');
    const joinMs = Date.now() - t;
    await a.waitForSelector('#btn-ready:visible');
    return { a, b, code, hostMs, joinMs };
  }

  async function startMatch(a, b, { space = false } = {}) {
    if (space) {
      // スペースキーで「準備OK」
      await a.keyboard.press('Space');
      await b.keyboard.press('Space');
    } else {
      await a.click('#btn-ready');
      await b.click('#btn-ready');
    }
    await a.waitForSelector('#countdown:not(.hidden)');
    await b.waitForSelector('#countdown:not(.hidden)');
    const t = Date.now();
    await a.waitForFunction(() => document.getElementById('countdown').textContent === 'GO!', null, { timeout: 5000 });
    await b.waitForFunction(() => document.getElementById('countdown').textContent === 'GO!', null, { timeout: 5000 });
    return Date.now() - t;
  }

  // ---- 実際の PeerJS での対戦 ----
  let pair;
  await check('部屋を作って参加できる (PeerJS)', async () => {
    pair = await connectPair();
    assert(pair.hostMs < 1000, `部屋を作るのに ${pair.hostMs}ms`);
    assert(pair.joinMs < 3000, `参加に ${pair.joinMs}ms`);
    return `部屋作成 ${pair.hostMs}ms / 参加 ${pair.joinMs}ms`;
  });
  const { a, b } = pair;

  await check('2人がスペースキーで準備OKすると同時にスタートし、同じ順番でブロックが出る', async () => {
    const ms = await startMatch(a, b, { space: true });
    const qa = await game(a, () => window.__debug.game.queue.join(''));
    const qb = await game(b, () => window.__debug.game.queue.join(''));
    assert(qa === qb, 'ブロックの順番が違う');
    assert(ms < 2500, `準備OKから開始まで ${ms}ms`);
    return `準備OK から開始まで ${ms}ms`;
  });

  await check('相手の盤面が表示される', async () => {
    await a.keyboard.press('Shift');
    await b.waitForFunction(() => document.getElementById('opp-stats').textContent.includes('ライン'), null, { timeout: 2000 });
  });

  await check('攻撃が相手に届く (到達時間を計測)', async () => {
    const lat = [];
    for (let i = 0; i < 10; i++) {
      await game(a, () => {
        const g = window.__debug.game;
        for (let y = 20; y < 40; y++) g.board[y].fill(null);
        for (let y = 38; y < 40; y++) for (let x = 1; x < 10; x++) g.board[y][x] = 'G';
        g.piece = { type: 'I', rot: 1, x: -2, y: 22 };
      });
      const t0 = await game(a, () => {
        window.__debug.game.hardDrop();
        return performance.timeOrigin + performance.now();
      });
      const t1 = await game(b, () => new Promise((res) => {
        const f = () => (window.__debug.game.pendingTotal > 0 ? res(performance.timeOrigin + performance.now()) : setTimeout(f, 1));
        f();
      }));
      lat.push(t1 - t0);
      await game(b, () => (window.__debug.game.pending = []));
    }
    lat.sort((x, y) => x - y);
    assert(lat[9] < 500, `最大 ${lat[9]}ms`);
    return `中央値 ${lat[5].toFixed(1)}ms / 最大 ${lat[9].toFixed(1)}ms`;
  });

  await check('通信の遅れ (ping) が表示される', async () => {
    await b.waitForFunction(() => /通信 \d+ms/.test(document.getElementById('ping').textContent), null, { timeout: 5000 });
    return await b.textContent('#ping');
  });

  await check('先に積み上がった方が負け、相手は勝ち', async () => {
    await game(a, () => {
      const g = window.__debug.game;
      for (let i = 0; i < 100 && !g.over; i++) g.hardDrop();
    });
    await a.waitForFunction(() => document.getElementById('overlay-title').textContent === '負け…');
    await b.waitForFunction(() => document.getElementById('overlay-title').textContent === '勝ち！');
  });

  await check('スペースキーで「もう一度」対戦できる', async () => {
    await startMatch(a, b, { space: true });
    assert(!(await game(a, () => window.__debug.game.over)), '新しい試合が始まっていない');
  });

  await check('ほかの人は満員の部屋に入れない', async () => {
    const c = await open('C');
    await c.fill('#join-code', pair.code);
    await c.click('#btn-join');
    await c.waitForFunction(() => document.getElementById('menu-msg').textContent.includes('2人そろって'), null, { timeout: 5000 });
    await c.context().close();
  });

  await check('相手が閉じたら「接続が切れました」', async () => {
    await a.close({ runBeforeUnload: true });
    await b.waitForFunction(() => document.getElementById('overlay-title').textContent === '接続が切れました', null, { timeout: 5000 });
    await b.click('#btn-leave');
    await b.waitForSelector('#screen-menu:not(.hidden)');
  });

  await check('メニューに戻った後も、また部屋を作れる', async () => {
    await b.click('#btn-host');
    await b.waitForSelector('#screen-wait:not(.hidden)');
    await b.click('#btn-cancel');
  });
  await b.context().close();

  // ---- 接続の安定性 (タイムアウト対策) ----
  await check('仲介サーバーとの接続が切れていても、自動でつなぎ直して参加できる', async () => {
    const h = await open('H1');
    const g = await open('G1');
    await h.click('#btn-host');
    const code = await h.textContent('#room-code');
    // スリープやバックグラウンドで、2人とも仲介サーバーとの接続が切れた状態にする
    await game(h, () => window.__debug.net.peer.disconnect());
    await game(g, () => window.__debug.net.peer.disconnect());
    await h.waitForFunction(() => document.getElementById('wait-msg').textContent.includes('つなぎ直して'), null, { timeout: 2000 }).catch(() => {});
    await h.waitForFunction(() => window.__debug.net.peer.open, null, { timeout: 8000 });
    assert((await h.textContent('#wait-msg')).includes('待っています'), '部屋側の表示が戻らない');
    assert((await h.textContent('#room-code')) === code, '部屋コードが変わってしまった');
    await game(g, () => window.__debug.net.peer.disconnect());
    const t = Date.now();
    await g.fill('#join-code', code);
    await g.click('#btn-join');
    await g.waitForSelector('#btn-ready:visible', { timeout: 15000 });
    await h.waitForSelector('#btn-ready:visible', { timeout: 5000 });
    const ms = Date.now() - t;
    await h.context().close();
    await g.context().close();
    return `つなぎ直してから ${ms}ms で接続`;
  });

  await check('仲介サーバーが一時的に止まっても、復旧したら自動でつなぎ直して参加できる', async () => {
    const h = await open('H4');
    const g = await open('G4');
    await h.click('#btn-host');
    const code = await h.textContent('#room-code');
    await peer.stop(); // スリープや回線の瞬断で、しばらくサーバーに届かない状態
    await h.waitForFunction(() => document.getElementById('wait-msg').textContent.includes('つなぎ直して'), null, { timeout: 5000 });
    await h.waitForTimeout(4000);
    peer = await startPeerServer(peerPort);
    await h.waitForFunction(() => window.__debug.net.peer.open, null, { timeout: 10000 });
    await h.waitForFunction(() => document.getElementById('wait-msg').textContent.includes('待っています'), null, { timeout: 2000 });
    await g.fill('#join-code', code);
    await g.click('#btn-join');
    await g.waitForSelector('#btn-ready:visible', { timeout: 20000 });
    await h.waitForSelector('#btn-ready:visible', { timeout: 5000 });
    await h.context().close();
    await g.context().close();
  });

  await check('途中で失敗した参加があっても、次の人は参加できる (満員あつかいにならない)', async () => {
    const h = await open('H2');
    await h.click('#btn-host');
    const code = await h.textContent('#room-code');
    // 参加しかけてすぐ閉じた人
    const c = await open('C2');
    await c.fill('#join-code', code);
    await c.click('#btn-join');
    await c.context().close();
    await h.waitForTimeout(300);
    const g = await open('G2');
    await g.fill('#join-code', code);
    await g.click('#btn-join');
    await g.waitForSelector('#btn-ready:visible', { timeout: 15000 });
    const hostLobby = await h.waitForSelector('#btn-ready:visible', { timeout: 5000 }).then(() => true, () => false);
    assert(hostLobby, '部屋側が対戦画面にならない');
    await h.context().close();
    await g.context().close();
  });

  await check('参加中の途中経過が表示される', async () => {
    const h = await open('H3');
    await h.click('#btn-host');
    const code = await h.textContent('#room-code');
    const g = await open('G3');
    const seen = [];
    await g.exposeFunction('__seen', (t) => seen.push(t));
    await g.evaluate(() => {
      const el = document.getElementById('menu-msg');
      new MutationObserver(() => window.__seen(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true });
    });
    await g.fill('#join-code', code);
    await g.click('#btn-join');
    await g.waitForSelector('#btn-ready:visible', { timeout: 15000 });
    await h.context().close();
    await g.context().close();
    assert(seen.some((t) => t.includes('相手を探しています')), `表示: ${seen.join(' → ')}`);
    return seen.filter(Boolean).join(' → ');
  });

  await check('招待リンクを開くと自動で参加する', async () => {
    const h = await open('H');
    await h.click('#btn-host');
    const url = await h.inputValue('#share-url');
    const g = await open('G', '');
    const t = Date.now();
    await g.goto(url + '&peerhost=127.0.0.1&peerport=' + peerPort);
    await g.waitForSelector('#btn-ready:visible', { timeout: 5000 });
    await h.waitForSelector('#btn-ready:visible');
    const ms = Date.now() - t;
    await h.context().close();
    await g.context().close();
    return `リンクを開いてから ${ms}ms で接続`;
  });

  await check('存在しない部屋コードはエラーになる', async () => {
    const p = await open('X');
    await p.fill('#join-code', 'ZZZZZ');
    await p.click('#btn-join');
    await p.waitForFunction(() => document.getElementById('menu-msg').textContent.includes('見つかりません'), null, { timeout: 8000 });
    await p.context().close();
  });

  await check('やめた部屋のコードでは参加できない', async () => {
    const p = await open('S');
    await p.click('#btn-host');
    const code = await p.textContent('#room-code');
    await p.click('#btn-cancel');
    // メニューに戻ると部屋は閉じられ、新しいコードになる
    await p.fill('#join-code', code);
    await p.click('#btn-join');
    await p.waitForFunction(() => document.getElementById('menu-msg').classList.contains('error') && document.getElementById('menu-msg').textContent, null, { timeout: 15000 });
    const msg = await p.textContent('#menu-msg');
    assert(/見つかりません|自分の部屋/.test(msg), msg);
    await p.context().close();
  });

  // ---- テスト用のタブ間通信 (?local) ----
  await check('?local モードで対戦できる', async () => {
    const ctx = await browser.newContext();
    const x = await ctx.newPage();
    const y = await ctx.newPage();
    await x.goto(BASE + '?local');
    await y.goto(BASE + '?local');
    await x.click('#btn-host');
    await y.fill('#join-code', await x.textContent('#room-code'));
    await y.click('#btn-join');
    await x.waitForSelector('#btn-ready:visible');
    await startMatch(x, y);
    await ctx.close();
  });

  // ---- ひとりで練習 ----
  await check('ひとりで練習: キー操作で遊べて、ゲームオーバー後にやり直せる', async () => {
    const p = await open('P');
    await p.click('#btn-solo');
    await p.waitForFunction(() => document.getElementById('countdown').textContent === 'GO!', null, { timeout: 5000 });
    const piece = () => game(p, () => ({ ...window.__debug.game.piece, hold: window.__debug.game.hold }));
    const k0 = await piece();
    await p.keyboard.press('KeyJ');
    assert((await piece()).x === k0.x - 1, 'J で左に動かない');
    await p.keyboard.press('KeyL');
    await p.keyboard.press('KeyL');
    assert((await piece()).x === k0.x + 1, 'L で右に動かない');
    if (k0.type !== 'O') {
      await p.keyboard.press('KeyD');
      assert((await piece()).rot === 1, 'D で右回転しない');
      await p.keyboard.press('KeyA');
      await p.keyboard.press('KeyA');
      assert((await piece()).rot === 3, 'A で左回転しない');
    }
    // ソフトドロップを一瞬だけ押しても、一気に落ちない (以前はワープしていた)
    await game(p, () => { window.__debug.game.gravityAcc = 0; });
    await p.waitForTimeout(800);
    const yt = (await piece()).y;
    await p.keyboard.press('KeyI');
    const dy = (await piece()).y - yt;
    assert(dy <= 2, `ソフトドロップを一瞬押しただけで ${dy} 段落ちた`);
    await p.keyboard.down('KeyI');
    const y0 = (await piece()).y;
    await p.waitForTimeout(250);
    await p.keyboard.up('KeyI');
    assert((await piece()).y >= y0 + 3, 'I でソフトドロップしない');
    for (const old of ['ArrowLeft', 'ArrowUp', 'KeyZ', 'KeyX', 'KeyC', 'Space', 'KeyS']) {
      const before = await piece();
      await p.keyboard.press(old);
      const after = await piece();
      assert(after.type === before.type && after.x === before.x && after.rot === before.rot && after.hold === before.hold, `前のキー ${old} がまだ効いている`);
    }
    await p.keyboard.press('KeyW');
    assert((await piece()).hold === k0.type, 'W でホールドしない');
    const placed = await game(p, () => window.__debug.game.pieces);
    await p.keyboard.press('Shift');
    assert((await game(p, () => window.__debug.game.pieces)) === placed + 1, 'Shift でハードドロップしない');
    for (let i = 0; i < 80; i++) {
      await p.keyboard.press('Shift');
      if (await p.isVisible('#overlay')) break;
    }
    await p.waitForFunction(() => document.getElementById('overlay-title').textContent === 'ゲームオーバー');
    await p.keyboard.press('Space');
    await p.waitForSelector('#countdown:not(.hidden)');
    await p.context().close();
    return 'J / L / Shift / I / A / D / W / Space(もう一度) を確認';
  });

  // ---- 操作設定 ----
  await check('操作設定: キーを変えると反映され、再読み込みしても残る / 初期設定に戻せる', async () => {
    const p = await open('K');
    await p.click('#btn-keys');
    await p.waitForSelector('#keys-modal:not(.hidden)');
    // 左移動を ← に、ホールドに C を追加
    await p.click('.key-slot[data-action="left"][data-slot="0"]');
    await p.keyboard.press('ArrowLeft');
    await p.click('.key-slot[data-action="hold"][data-slot="1"]');
    await p.keyboard.press('KeyC');
    // 右回転に A (左回転のキー) を割り当てると、左回転から外れる
    await p.click('.key-slot[data-action="cw"][data-slot="0"]');
    await p.keyboard.press('KeyA');
    const msg = await p.textContent('#keys-msg');
    assert(msg.includes('左回転'), `重複の案内が出ない: ${msg}`);
    // 設定画面ではキーがゲームに伝わらない / Esc で閉じる
    await p.keyboard.press('Escape');
    await p.waitForSelector('#keys-modal.hidden', { state: 'attached' });
    const help = await p.textContent('#help-keys');
    assert(help.includes('←') && help.includes('C'), `操作説明が更新されない: ${help}`);

    await p.reload();
    const saved = await p.textContent('#help-keys');
    assert(saved.includes('←'), '再読み込みで設定が消えた');

    await p.click('#btn-solo');
    await p.waitForFunction(() => document.getElementById('countdown').textContent === 'GO!', null, { timeout: 5000 });
    const piece = () => game(p, () => ({ ...window.__debug.game.piece, hold: window.__debug.game.hold }));
    const k0 = await piece();
    await p.keyboard.press('ArrowLeft');
    assert((await piece()).x === k0.x - 1, '← で左に動かない');
    await p.keyboard.press('KeyJ');
    assert((await piece()).x === k0.x - 1, '前のキー J がまだ効いている');
    if (k0.type !== 'O') {
      await p.keyboard.press('KeyA');
      assert((await piece()).rot === 1, 'A で右回転しない');
    }
    await p.keyboard.press('KeyC');
    assert((await piece()).hold === k0.type, '追加した C でホールドしない');

    // 試合中のオーバーレイからも設定を開ける → 初期設定に戻す
    for (let i = 0; i < 80; i++) {
      await p.keyboard.press('Shift');
      if (await p.isVisible('#overlay')) break;
    }
    await p.click('#btn-keys2');
    await p.click('#btn-keys-reset');
    await p.click('#btn-keys-close');
    const reset = await p.textContent('#help-keys');
    assert(reset.includes('J') && !reset.includes('←'), '初期設定に戻らない');
    await p.context().close();
  });

  // サーバーを止めたテスト中の接続失敗のログは除く
  const real = errors.filter((e) => !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(e));
  await check('ブラウザのエラーが出ていない', async () => {
    assert(real.length === 0, real.join(' | '));
  });

  await browser.close();
  await peer.stop();
  web.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} 合格`);
  process.exit(failed ? 1 : 0);
})();
