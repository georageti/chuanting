// 一个房间一个 Durable Object（SQLite 后端，免费版只能用这种）。V2 只有“房间码挑战”：异步，大家各自拼完交卷。
// 存的东西：meta（题目、发起人、过期时间）；a:<身份令牌>（每个人的开始时间和成绩）。
// 每个对象同一时间只能有一个 alarm，所以“该做的事”统一由 schedule() 排：现在只有过期删除这一件，
// V3 实时对战的倒计时、截止时间以后也放进来，每次唤醒先处理所有到期的事，再把 alarm 设到剩下最早的那个。
import { DurableObject } from 'cloudflare:workers';
import * as C from './challenge.js';

const gone = () => ({ status: 404, error: '这个挑战不存在，或者已经过期了' });

function publicMeta(m) {
  return { code: m.code, kind: m.kind, title: m.title, creator: m.creator, count: m.words.length,
    createdAt: m.createdAt, expireAt: m.expireAt };
}

// RPC 调用里抛的错误到了 Worker 那边会丢掉类型，所以在这里就转成 {status, error}
async function safe(fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof C.BadRequest) return { status: e.status, error: e.message };
    throw e;
  }
}

export class RoomDO extends DurableObject {
  async #meta() {
    const m = await this.ctx.storage.get('meta');
    if (m && Date.now() >= m.expireAt) { await this.#wipe(); return null; }
    return m || null;
  }

  async #attempts() {
    return [...(await this.ctx.storage.list({ prefix: 'a:' })).values()];
  }

  async #wipe() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async #schedule(m) {
    await this.ctx.storage.setAlarm(Math.min(m.expireAt));
  }

  async alarm() {
    const m = await this.ctx.storage.get('meta');
    if (!m) return;
    if (Date.now() >= m.expireAt) await this.#wipe();
    else await this.#schedule(m);
  }

  // 下面四个是给 Worker 调的 RPC 方法（必须是类上的普通方法）
  create({ code, title, creator, words, token, ttl }) { return safe(async () => {
    if (await this.#meta()) return { status: 409, error: '房间码已被占用' };
    const now = Date.now();
    const m = { kind: 'challenge', code, title, creator, creatorToken: token, words, createdAt: now, expireAt: now + ttl };
    await this.ctx.storage.put('meta', m);
    await this.#schedule(m);
    return { status: 201, body: publicMeta(m) };
  }); }

  info(token) { return safe(async () => {
    const m = await this.#meta();
    if (!m) return gone();
    return { status: 200, body: { ...publicMeta(m), ...C.board(await this.#attempts(), token) } };
  }); }

  /** 开始：服务器记下开始时间。交过卷的直接返回成绩；开始了没交卷的（刷新了页面）沿用原来的开始时间 */
  start({ token, name }) { return safe(async () => {
    const m = await this.#meta();
    if (!m) return gone();
    const key = `a:${token}`;
    let a = await this.ctx.storage.get(key);
    if (a?.result) return { status: 200, body: { ...publicMeta(m), already: true, ...C.board(await this.#attempts(), token) } };
    if (!a) {
      const all = await this.#attempts();
      if (all.length >= C.LIMITS.players) return { status: 403, error: '这个挑战的人数已满' };
      a = { token, name: C.uniqueName(name, all.map((x) => x.name)), startedAt: Date.now(), result: null, finishedAt: null };
      await this.ctx.storage.put(key, a);
    }
    return { status: 200, body: { ...publicMeta(m), words: m.words, name: a.name, startedAt: a.startedAt, now: Date.now() } };
  }); }

  /** 交卷：用时 = 现在 − 开始时间（都是服务器时间）。只收第一次，重复交卷返回第一次的成绩 */
  submit({ token, results, keys }) { return safe(async () => {
    const m = await this.#meta();
    if (!m) return gone();
    const key = `a:${token}`;
    const a = await this.ctx.storage.get(key);
    if (!a) return { status: 409, error: '还没开始这个挑战' };
    if (!a.result) {
      const now = Date.now();
      a.result = C.score(m.words, results, keys, now - a.startedAt);
      a.finishedAt = now;
      await this.ctx.storage.put(key, a);
    }
    return { status: 200, body: { ...publicMeta(m), ...C.board(await this.#attempts(), token) } };
  }); }
}
