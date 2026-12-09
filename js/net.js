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

// 相手と直接つなぐための道案内サーバー (STUN) と、直接つながらないときの中継サーバー (TURN)
const ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
  {
    urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'],
    username: 'peerjs',
    credential: 'peerjsp',
  },
];

const JOIN_ATTEMPTS = 3; // 参加に失敗したときに試す回数
const JOIN_ATTEMPT_TIMEOUT = 10000; // 1回あたりの待ち時間 (ms)
const BROKER_TIMEOUT = 8000; // 仲介サーバーへのつなぎ直しの待ち時間 (ms)
// この種類のエラーは、やり直しても結果が同じなのですぐに伝える
const FINAL_ERRORS = new Set(['peer-unavailable', 'full', 'self', 'no-peerjs', 'browser-incompatible', 'cancelled']);

/** テスト用: URL の ?peerhost=&peerport= で仲介サーバーを差し替える */
function peerOptions() {
  const q = new URLSearchParams(location.search);
  const opts = { debug: 0, config: { iceServers: ICE_SERVERS } };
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
    this.watchdog = null;
    this.onWake = () => this.kickBroker();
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
    if (this.local) {
      await this.prepare();
      this.listenLocal();
    } else {
      await this.ensureBroker();
    }
    return this.code;
  }

  /** 部屋コードで参加する */
  async join(code) {
    code = normalizeCode(code);
    this.role = 'guest';
    if (this.local) {
      await this.prepare();
      if (code === this.code) throw netError('self');
      return this.joinLocal(code);
    }
    return this.joinPeer(code);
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
        clearInterval(this.watchdog);
        window.removeEventListener('online', this.onWake);
        document.removeEventListener('visibilitychange', this.onWake);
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
      const timer = setTimeout(() => {
        if (opened) return;
        peer.destroy();
        reject(netError('server-timeout'));
      }, BROKER_TIMEOUT);
      peer.on('open', () => {
        if (!opened) {
          opened = true;
          clearTimeout(timer);
          if (this.closed) {
            peer.destroy();
            return;
          }
          this.peer = peer;
          this.code = code;
          this.startWatchdog();
          resolve(code);
        }
        this.emit('broker', true);
      });
      peer.on('connection', (conn) => {
        if (this.role !== 'host' || (this.conn && this.open)) {
          // 部屋を作っていない、またはすでに2人そろっている
          conn.on('open', () => {
            conn.send({ t: 'full' });
            setTimeout(() => conn.close(), 500);
          });
          return;
        }
        // つながる途中で失敗した前の接続が残っていたら、新しい方に置きかえる
        if (this.conn) {
          try {
            this.conn.close();
          } catch {
            /* 何もしない */
          }
        }
        this.attach(conn);
      });
      peer.on('disconnected', () => {
        // 仲介サーバーとの接続が切れても、相手との直接通信は続く。次の受付のためにつなぎ直す。
        this.emit('broker', false);
        setTimeout(() => this.kickBroker(), 500);
      });
      peer.on('error', (err) => {
        if (!opened) {
          clearTimeout(timer);
          peer.destroy();
          if (err.type === 'unavailable-id' && attempt < 5) this.openPeer(attempt + 1).then(resolve, reject);
          else reject(err);
          return;
        }
        if (err.type === 'peer-unavailable' && this.joinReject) {
          this.joinReject(err);
          return;
        }
        // 仲介サーバーとの通信の問題は、見張り役が自動でつなぎ直すので画面には出さない
        if (['network', 'server-error', 'socket-error', 'socket-closed', 'disconnected'].includes(err.type)) return;
        this.emit('error', err);
      });
    });
  }

  /** 仲介サーバーとの接続を見張り、切れていたらつなぎ直す */
  startWatchdog() {
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => this.kickBroker(), 3000);
    window.addEventListener('online', this.onWake);
    document.addEventListener('visibilitychange', this.onWake);
  }

  kickBroker() {
    const peer = this.peer;
    if (this.closed || !peer || peer.destroyed || !peer.disconnected) return;
    try {
      peer.reconnect();
    } catch {
      /* 次の見張りでもう一度試す */
    }
  }

  /** 仲介サーバーにつながっている状態にする (切れていればつなぎ直す) */
  async ensureBroker() {
    try {
      await this.prepare();
    } catch (err) {
      if (this.closed || FINAL_ERRORS.has(err.type)) throw err;
      this.ready = null; // ページを開いたときに失敗していたら、もう一度
      await this.prepare();
    }
    const peer = this.peer;
    if (peer.open) return;
    if (peer.destroyed) {
      this.ready = null;
      this.peer = null;
      await this.prepare();
      return;
    }
    this.emit('status', 'サーバーにつなぎ直しています…');
    await new Promise((resolve, reject) => {
      const ok = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        peer.off('open', ok);
        reject(netError('server-timeout'));
      }, BROKER_TIMEOUT);
      peer.once('open', ok);
      this.kickBroker();
    });
  }

  async joinPeer(code) {
    let lastErr = null;
    for (let i = 0; i < JOIN_ATTEMPTS; i++) {
      if (this.closed) throw netError('cancelled');
      if (i > 0) this.emit('status', `つながらなかったので、もう一度試しています… (${i + 1}/${JOIN_ATTEMPTS})`);
      try {
        await this.ensureBroker();
        if (code === this.code) throw netError('self');
        await this.joinOnce(code, JOIN_ATTEMPT_TIMEOUT);
        return;
      } catch (err) {
        lastErr = err;
        if (FINAL_ERRORS.has(err.type)) throw err;
      }
    }
    throw lastErr;
  }

  /** 1回分の参加。どの段階で止まったかでエラーの種類を変える */
  joinOnce(code, timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let stage = 'signal'; // signal: 相手の応答待ち → ice: 直接通信の確立中 → channel: 最後の確認中
      let timer = null;
      let poll = null;
      const conn = this.peer.connect(PREFIX + code, { reliable: true, serialization: 'json' });
      const done = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(poll);
        this.joinReject = null;
        if (err) {
          try {
            conn.close();
          } catch {
            /* 何もしない */
          }
          if (this.conn === conn) this.conn = null;
          reject(err);
        } else resolve();
      };
      this.joinReject = done;
      this.emit('status', '相手を探しています…');
      timer = setTimeout(() => {
        done(netError({ signal: 'no-answer', ice: 'ice-timeout', channel: 'timeout' }[stage]));
      }, timeoutMs);
      poll = setInterval(() => {
        const pc = conn.peerConnection;
        if (!pc) return;
        if (stage === 'signal' && pc.remoteDescription) {
          stage = 'ice';
          this.emit('status', '相手が見つかりました。つないでいます…');
        }
        const ice = pc.iceConnectionState;
        if (ice === 'connected' || ice === 'completed') stage = 'channel';
        if (ice === 'failed') done(netError('ice-failed'));
      }, 200);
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
      return '部屋が見つかりません。部屋コードを確認するか、相手に「部屋を作る」からやり直してもらってください。';
    case 'no-answer':
      return '相手から応答がありませんでした。相手のページを開き直して、新しい部屋を作ってもらってください。';
    case 'ice-failed':
    case 'ice-timeout':
      return 'ネットワークの制限で、相手と直接つながれませんでした。学校や会社の Wi-Fi、スマホのテザリングなどで起きやすいです。2人とも自宅の Wi-Fi など、別の回線で試してください。';
    case 'server-timeout':
      return '接続用のサーバーに時間内につながりませんでした。インターネット接続を確認して、もう一度試してください。';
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
