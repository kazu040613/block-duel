// 通信: PeerJS (WebRTC) で2台のブラウザを直接つなぐ。
// URL に ?local を付けると、同じブラウザの別タブ同士で BroadcastChannel を使って通信する (動作確認用)。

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
  }

  on(event, fn) {
    this.handlers[event] = fn;
    return this;
  }

  emit(event, ...args) {
    this.handlers[event]?.(...args);
  }

  /** 部屋を作り、部屋コードを返す */
  host() {
    return this.local ? this.hostLocal() : this.hostPeer();
  }

  /** 部屋コードで参加する */
  join(code) {
    code = normalizeCode(code);
    return this.local ? this.joinLocal(code) : this.joinPeer(code);
  }

  send(msg) {
    if (!this.open || this.closed) return;
    if (this.local) this.channel.postMessage({ k: 'msg', msg });
    else this.conn.send(msg);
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

  requirePeer() {
    if (typeof window.Peer !== 'function') {
      throw netError('no-peerjs', '通信ライブラリを読み込めませんでした');
    }
  }

  hostPeer() {
    this.requirePeer();
    return new Promise((resolve, reject) => {
      const tryOpen = (attempt) => {
        const code = randomCode();
        const peer = new window.Peer(PREFIX + code, { debug: 0 });
        let opened = false;
        peer.on('open', () => {
          opened = true;
          this.peer = peer;
          this.code = code;
          resolve(code);
        });
        peer.on('connection', (conn) => {
          if (this.conn) {
            conn.on('open', () => {
              conn.send({ t: 'full' });
              setTimeout(() => conn.close(), 500);
            });
            return;
          }
          this.attach(conn);
        });
        peer.on('disconnected', () => {
          // 仲介サーバーとの接続が切れても、相手との直接通信は続く。部屋の受付のために再接続する。
          if (!this.closed && !peer.destroyed) peer.reconnect();
        });
        peer.on('error', (err) => {
          if (!opened) {
            peer.destroy();
            if (err.type === 'unavailable-id' && attempt < 5) tryOpen(attempt + 1);
            else reject(err);
          } else if (err.type !== 'network' || !this.open) {
            this.emit('error', err);
          }
        });
      };
      tryOpen(0);
    });
  }

  joinPeer(code) {
    this.requirePeer();
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) {
          this.emit('error', err);
          return;
        }
        settled = true;
        this.close();
        reject(err);
      };
      const peer = new window.Peer({ debug: 0 });
      this.peer = peer;
      peer.on('open', () => {
        const conn = peer.connect(PREFIX + code, { reliable: true });
        this.attach(conn, () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });
      peer.on('error', fail);
      setTimeout(() => {
        if (!settled) fail(netError('timeout'));
      }, 15000);
    });
  }

  attach(conn, onOpen) {
    this.conn = conn;
    conn.on('open', () => {
      this.open = true;
      onOpen?.();
      this.emit('open');
    });
    conn.on('data', (data) => {
      if (data && data.t === 'full') {
        this.emit('error', netError('full'));
        this.close();
        return;
      }
      this.emit('message', data);
    });
    conn.on('close', () => {
      if (this.open && !this.closed) {
        this.open = false;
        this.emit('close');
      }
    });
    conn.on('error', (err) => this.emit('error', err));
  }

  // ---- 同じブラウザ内のテスト用 ----

  hostLocal() {
    const code = randomCode();
    this.code = code;
    this.channel = new BroadcastChannel(PREFIX + code);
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
    return Promise.resolve(code);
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
    case 'timeout':
      return '接続がタイムアウトしました。もう一度試してください。';
    case 'no-peerjs':
      return '通信ライブラリを読み込めませんでした。インターネット接続を確認してください。';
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
