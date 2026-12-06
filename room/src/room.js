// 一个房间一个 Durable Object（SQLite 后端，免费版只能用这种）。房间都是实时对战（kind: battle）：
// WebSocket 连进来一起比，整个房间（含选手）存在 meta 里，规则和状态机在 battle.js。
// 原来的房间码挑战（kind: challenge）2026-12-05 下线了：还没过期的旧挑战房间打开时说“已下线”，到期照样自动删掉。
// WebSocket 用休眠接口（acceptWebSocket）：没人说话时对象可以休眠、不计费；客户端的 "ping" 由运行时直接回 "pong"。
// 每个对象同一时间只能有一个 alarm，所以“该做的事”统一由 #schedule() 排：每次唤醒先处理所有到期的事，再把 alarm 设到剩下最早的那个。
// 实时打字进度（{t: 'typing', i, n, len, bad}：第几个词、打对了几个字母、这个词几个字母、刚才那一下错没错）不读不写存储，
// 原样加上发的人的 pid 转给房间里其他人；不带字母本身。每个连接 1 秒最多转 6 条（客户端最多发 4 条）。
import { DurableObject } from 'cloudflare:workers';
import * as C from './common.js';
import * as B from './battle.js';

const gone = () => ({ status: 404, error: '这个房间不存在，或者已经过期了' });
export const RETIRED = '挑战已经下线了，现在只有实时对战。可以开一个对战房间，把房间码发给朋友';
const OPEN = 1;
const RATE = 20;
const TYPING_RATE = 6;
// 一条消息最长多少字：房主换题时整局的词一起发（最多 100 个，带音标和释义大约 8 KB），留足余量
const MAX_MSG = 32 * 1024;
// 关闭连接的代码：4000 在别的页面打开了；4003 进不去（满了、已经开始）；4004 房间没了
const CLOSE = { replaced: 4000, refused: 4003, gone: 4004 };

function publicMeta(m) {
  return { code: m.code, kind: m.kind, title: m.title, creator: m.creator, count: m.words.length,
    createdAt: m.createdAt, expireAt: m.expireAt, ...B.summary(m) };
}

// RPC 调用里抛的错误到了 Worker 那边会丢掉类型，所以在这里就转成 {status, error}
async function safe(fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof C.BadRequest) return { status: e.status, error: e.message };
    throw e;
  }
}

export class RoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.cfg = B.config(env);
    this.rate = new WeakMap(); // 每个连接 1 秒内收了几条消息（对象休眠后清零，不要紧）
    this.typing = new WeakMap(); // 打字进度另外计数
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async #meta() {
    const m = await this.ctx.storage.get('meta');
    if (m && Date.now() >= m.expireAt) { await this.#wipe(); return null; }
    return m || null;
  }

  async #wipe() {
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(CLOSE.gone, '房间已经过期'); } catch { /* 已经断了 */ } }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async #schedule(m) {
    const at = m.kind === 'battle' ? B.nextAt(m, this.cfg) : m.expireAt; // 下线前开的挑战房间：只等到期删掉
    // 设 alarm 也算一次写入：时间没变就不重设。比赛中报一个词原来要写两次（房间 + alarm），现在一次
    if ((await this.ctx.storage.getAlarm()) !== at) await this.ctx.storage.setAlarm(at);
  }

  async #commit(m) {
    await this.ctx.storage.put('meta', m);
    await this.#schedule(m);
  }

  #send(ws, data) {
    try { if (ws.readyState === OPEN) ws.send(JSON.stringify(data)); } catch { /* 对方已经断了，等 webSocketClose */ }
  }

  /** 给房间里每个连接发一份“他自己视角”的状态 */
  #broadcast(m, extra) {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      if (extra) this.#send(ws, extra);
      this.#send(ws, B.snapshot(m, ws.deserializeAttachment()?.token, now, this.cfg));
    }
  }

  async alarm() {
    const m = await this.ctx.storage.get('meta');
    if (!m) return;
    if (Date.now() >= m.expireAt) { await this.#wipe(); return; }
    if (m.kind === 'battle' && B.tick(m, Date.now(), this.cfg)) {
      await this.ctx.storage.put('meta', m);
      this.#broadcast(m);
    }
    await this.#schedule(m);
  }

  // ---------- RPC 方法（给 Worker 调，必须是类上的普通方法） ----------
  create({ code, title, creator, words, token, ttl, src, per, mode, secs }) { return safe(async () => {
    if (await this.ctx.storage.get('meta')) return { status: 409, error: '房间码已被占用' };
    const m = B.newBattle({ code, title, creator, token, words, now: Date.now(), ttl, src, per, mode, secs });
    await this.#commit(m);
    return { status: 201, body: publicMeta(m) };
  }); }

  info(token) { return safe(async () => {
    const m = await this.#meta();
    if (!m) return gone();
    if (m.kind !== 'battle') return { status: 410, error: RETIRED };
    // 告诉前端“你是不是已经在房间里了”（刷新页面后直接连回去，不用再填名字）
    return { status: 200, body: { ...publicMeta(m), joined: !!(token && m.players[token]) } };
  }); }

  // ---------- 实时对战：WebSocket ----------
  /** Worker 转过来的升级请求（已经查过来源）。地址里带 token 和 name */
  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('这里要用 WebSocket 连接', { status: 426 });
    const url = new URL(request.url);
    let token;
    try { token = C.cleanToken(url.searchParams.get('token')); } catch (e) { return new Response(e.message, { status: 400 }); }
    const name = C.cleanText(url.searchParams.get('name'), C.LIMITS.name, '匿名');
    const [client, server] = Object.values(new WebSocketPair());
    const m = await this.#meta();
    // 进不去的情况也先接下连接，发一条说明再关，前端才能告诉用户原因（直接拒绝的话浏览器只知道“连不上”）
    const refuse = (error, code) => {
      server.accept();
      server.send(JSON.stringify({ t: 'error', error, fatal: true }));
      server.close(code, 'refused');
      return new Response(null, { status: 101, webSocket: client });
    };
    if (!m) return refuse(gone().error, CLOSE.gone);
    if (m.kind !== 'battle') return refuse(RETIRED, CLOSE.refused);
    const now = Date.now();
    B.tick(m, now, this.cfg);
    let p;
    try { p = B.join(m, { token, name, now }, this.cfg); } catch (e) {
      if (e instanceof C.BadRequest) return refuse(e.message, CLOSE.refused);
      throw e;
    }
    for (const old of this.ctx.getWebSockets(token)) {
      try { old.close(CLOSE.replaced, 'replaced'); } catch { /* 已经断了 */ }
    }
    this.ctx.acceptWebSocket(server, [token]);
    server.serializeAttachment({ token, pid: p.pid }); // pid 给打字进度转发用（别人看到的是 pid，不是令牌）
    B.tick(m, now, this.cfg);
    await this.#commit(m);
    if (m.state !== 'lobby') this.#send(server, { t: 'words', words: m.words, round: m.round || 1 });
    this.#broadcast(m);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** 限速：每个连接 1 秒最多 RATE 条（正常拼词远到不了），多的直接丢掉，免得有人刷消息把每天的免费写入额度用完 */
  #tooFast(ws, map = this.rate, max = RATE) {
    const now = Date.now();
    let r = map.get(ws);
    if (!r || now - r.at >= 1000) { r = { at: now, n: 0 }; map.set(ws, r); }
    return ++r.n > max;
  }

  /** 打字进度：检查一下数字，加上 pid 转给其他人。不读不写存储（不知道比赛到哪了，过时的由客户端按词序号丢掉） */
  #relayTyping(ws, msg) {
    const pid = ws.deserializeAttachment()?.pid;
    if (!pid || this.#tooFast(ws, this.typing, TYPING_RATE)) return;
    const int = (v) => (Number.isInteger(v) ? v : -1);
    const i = int(msg.i), n = int(msg.n), len = int(msg.len), round = msg.round == null ? null : int(msg.round);
    if (!(i >= 0 && i < C.LIMITS.words && len >= 1 && len <= 80 && n >= 0 && n <= len) || (round != null && !(round >= 1))) return;
    const out = JSON.stringify({ t: 'typing', id: pid, round, i, n, len, bad: msg.bad === true });
    for (const w of this.ctx.getWebSockets()) {
      if (w === ws || w.readyState !== OPEN) continue;
      try { w.send(out); } catch { /* 对方已经断了 */ }
    }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MSG || this.#tooFast(ws)) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    // 对时：客户端发本地时间 c，服务器带上自己的时间 s 原样回去，客户端用来估算时钟差
    if (msg?.t === 'sync') { this.#send(ws, { t: 'sync', c: msg.c, s: Date.now() }); return; }
    if (msg?.t === 'typing') { this.#relayTyping(ws, msg); return; }
    const token = ws.deserializeAttachment()?.token;
    const m = await this.#meta();
    if (!m || m.kind !== 'battle') { try { ws.close(CLOSE.gone, 'gone'); } catch { /* 已经断了 */ } return; }
    const now = Date.now();
    let changed = B.tick(m, now, this.cfg);
    const r = B.handle(m, token, msg, now, this.cfg);
    if (r.error) this.#send(ws, { t: 'error', error: r.error });
    if (B.tick(m, now, this.cfg)) changed = true;
    if (r.changed || changed) {
      await this.#commit(m);
      this.#broadcast(m, r.started ? { t: 'words', words: m.words, round: m.round || 1 } : null);
    } else if (r.ack) {
      this.#send(ws, B.snapshot(m, token, now, this.cfg));
    }
    if (r.leave) { try { ws.close(1000, 'leave'); } catch { /* 已经断了 */ } }
  }

  async webSocketClose(ws) {
    try { ws.close(); } catch { /* 运行时已经回过关闭帧了 */ }
    const token = ws.deserializeAttachment()?.token;
    const m = await this.#meta();
    if (!m || m.kind !== 'battle' || !token || !m.players[token]) return;
    // 同一个人还有别的连接开着（刚换了页面），不算掉线
    if (this.ctx.getWebSockets(token).some((w) => w !== ws && w.readyState === OPEN)) return;
    const now = Date.now();
    if (!B.setOffline(m, token, now)) return;
    B.tick(m, now, this.cfg);
    await this.#commit(m);
    this.#broadcast(m);
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
}
