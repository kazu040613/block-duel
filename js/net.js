// 通信: PeerJS (WebRTC) で2台のブラウザを直接つなぐ。
// URL に ?local を付けると、同じブラウザの別タブ同士で BroadcastChannel を使って通信する (動作確認用)。
//
// 速くするための工夫:
// - ページを開いた時点で仲介サーバーにつないでおく (prepare)。ボタンを押したらすぐ部屋を作れる / 参加できる
// - データは JSON で送る (PeerJS 既定の binary より変換が軽い)

const PREFIX = 'blockduel-v1-';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomCode(len = 5) {
  const buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  return Array.from(buf, (v) => ALPHABET[v % ALPHABET.length]).join('');
}

export function normalizeCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/** テスト用: URL の ?peerhost=&peerport= で仲介サーバーを差し替える */
function peerOptions() {
  const q = new URLSearchParams(location.search);
  const opts = { debug: 0 };
  if (q.get('peerhost')) {
    opts.host = q.get('peerhost');
    opts.port = Number(q.get('peerport') || 9000);
    opts.path = q.get('peerpath') || '/';
    opts.secure = q.get('peersecure') === '1';
  }
  return opts;
}

function netError(type, message) {
  const e = new Error(message || type);
  e.type = type;
  return e;
}

export class Net {
  constructor({ local = false } = {}) {
    this.local = local;
    this.handlers = {};
    this.peer = null;
    this.conn = null;
    this.channel = null;
    this.open = false;
    this.closed = false;
    this.code = null;
    this.role = null; // 'host' | 'guest'
    this.ready = null; // prepare() の Promise
  }

  on(event, fn) {
    this.handlers[event] = fn;
    return this;
  }

  emit(event, ...args) {
    this.handlers[event]?.(...args);
  }

  /** 仲介サーバーへの接続を先に始めておく。何度呼んでもよい */
  prepare() {
    if (!this.ready) {
      this.ready = this.local ? Promise.resolve((this.code = randomCode())) : this.openPeer(0);
      this.ready.catch(() => {}); // 失敗は host() / join() のときに伝える
    }
    return this.ready;
  }

  /** 部屋を作り、部屋コードを返す */
  async host() {
    this.role = 'host';
    await this.prepare();
    if (this.local) this.listenLocal();
    return this.code;
  }

  /** 部屋コードで参加する */
  async join(code) {
    code = normalizeCode(code);
    this.role = 'guest';
    await this.prepare();
    if (code === this.code) throw netError('self');
    return this.local ? this.joinLocal(code) : this.joinPeer(code);
  }

  send(msg) {
    if (!this.open || this.closed) return;
    try {
      if (this.local) this.channel.postMessage({ k: 'msg', msg });
      else this.conn.send(msg);
    } catch {
      /* 切断直後など。close イベントで処理する */
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.local) {
        if (this.open) this.channel?.postMessage({ k: 'close' });
        this.channel?.close();
      } else {
        this.conn?.close();
        this.peer?.destroy();
      }
    } catch {
      /* 何もしない */
    }
    this.open = false;
  }

  // ---- PeerJS ----

  openPeer(attempt) {
    if (typeof window.Peer !== 'function') return Promise.reject(netError('no-peerjs'));
    return new Promise((resolve, reject) => {
      const code = randomCode();
      const peer = new window.Peer(PREFIX + code, peerOptions());
      let opened = false;
      peer.on('open', () => {
        opened = true;
        if (this.closed) {
          peer.destroy();
          return;
        }
        this.peer = peer;
        this.code = code;
        resolve(code);
      });
      peer.on('connection', (conn) => {
        if (this.role !== 'host' || this.conn) {
          // 部屋を作っていない、またはすでに2人そろっている
          conn.on('open', () => {
            conn.send({ t: 'full' });
            setTimeout(() => conn.close(), 500);
          });
          return;
        }
        this.attach(conn);
      });
      peer.on('disconnected', () => {
        // 仲介サーバーとの接続が切れても、相手との直接通信は続く。次の受付のために再接続する。
        if (!this.closed && !peer.destroyed) peer.reconnect();
      });
      peer.on('error', (err) => {
        if (!opened) {
          peer.destroy();
          if (err.type === 'unavailable-id' && attempt < 5) this.openPeer(attempt + 1).then(resolve, reject);
          else reject(err);
          return;
        }
        if (err.type === 'peer-unavailable' && this.joinReject) {
          this.joinReject(err);
          return;
        }
        if (err.type !== 'network' || !this.open) this.emit('error', err);
      });
    });
  }

  joinPeer(code) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        this.joinReject = null;
        clearTimeout(timer);
        if (err) {
          this.conn?.close();
          this.conn = null;
          reject(err);
        } else resolve();
      };
      this.joinReject = done;
      const timer = setTimeout(() => done(netError('timeout')), 15000);
      const conn = this.peer.connect(PREFIX + code, { reliable: true, serialization: 'json' });
      this.attach(conn, () => done());
    });
  }

  /**
   * 部屋を作った側は、受け入れた相手に 'welcome' を送る。
   * 参加する側は 'welcome' が届いた時点で接続完了とする (満員なら 'full' が届く)。
   */
  attach(conn, onOpen) {
    this.conn = conn;
    const guest = this.role === 'guest';
    const markOpen = () => {
      if (this.open) return;
      this.open = true;
      onOpen?.();
      this.emit('open');
    };
    conn.on('open', () => {
      if (!guest) {
        conn.send({ t: 'welcome' });
        markOpen();
      }
    });
    conn.on('data', (data) => {
      if (data && data.t === 'welcome') {
        if (guest) markOpen();
        return;
      }
      if (data && data.t === 'full') {
        if (this.joinReject) this.joinReject(netError('full'));
        else this.emit('error', netError('full'));
        return;
      }
      if (this.open) this.emit('message', data);
    });
    conn.on('close', () => {
      if (!this.open && this.conn === conn) this.conn = null; // つながる前に失敗した: 次の参加を受け付ける
      if (this.open && !this.closed) {
        this.open = false;
        this.emit('close');
      }
    });
    conn.on('error', (err) => this.emit('error', err));
  }

  // ---- 同じブラウザ内のテスト用 ----

  listenLocal() {
    this.channel = new BroadcastChannel(PREFIX + this.code);
    this.channel.onmessage = (e) => {
      const d = e.data;
      if (d.k === 'join') {
        if (this.open) {
          this.channel.postMessage({ k: 'full' });
          return;
        }
        this.open = true;
        this.channel.postMessage({ k: 'accept' });
        this.emit('open');
      } else this.handleLocal(d);
    };
  }

  joinLocal(code) {
    return new Promise((resolve, reject) => {
      this.channel = new BroadcastChannel(PREFIX + code);
      let settled = false;
      this.channel.onmessage = (e) => {
        const d = e.data;
        if (d.k === 'accept' && !settled) {
          settled = true;
          this.open = true;
          resolve();
          this.emit('open');
        } else if (d.k === 'full' && !settled) {
          settled = true;
          reject(netError('full'));
        } else if (settled) this.handleLocal(d);
      };
      this.channel.postMessage({ k: 'join' });
      setTimeout(() => {
        if (!settled) {
          settled = true;
          this.channel.close();
          reject(netError('peer-unavailable'));
        }
      }, 2000);
    });
  }

  handleLocal(d) {
    if (!this.open) return;
    if (d.k === 'msg') this.emit('message', d.msg);
    else if (d.k === 'close') {
      this.open = false;
      this.emit('close');
    }
  }
}

export function describeError(err) {
  switch (err?.type) {
    case 'peer-unavailable':
      return '部屋が見つかりません。部屋コードを確認してください。';
    case 'full':
      return 'この部屋はすでに2人そろっています。';
    case 'self':
      return '自分の部屋には参加できません。';
    case 'timeout':
      return '接続がタイムアウトしました。もう一度試してください。';
    case 'no-peerjs':
      return '通信ライブラリを読み込めませんでした。ページを再読み込みしてください。';
    case 'browser-incompatible':
      return 'このブラウザは対戦機能に対応していません。Chrome / Edge / Firefox / Safari の最新版を使ってください。';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return '接続用のサーバーにつながりませんでした。しばらくしてからもう一度試してください。';
    default:
      return `接続エラーが発生しました (${err?.type || err?.message || '不明'})`;
  }
}
