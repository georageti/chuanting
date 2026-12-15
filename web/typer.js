// 纯单词模式的拼写器：照川打（ChuanDa/src/js/typer.js）逐个字母判定，打错重打。
// 这个文件只管状态和生成 HTML，不碰页面，所以可以直接在 Node 里测（tests/typer.test.js）。app.js 负责接键盘和显示。
//
// 规则（方案第二版 3.3 节）：
// - 不区分大小写；弯撇号 ’ ‘ 当作 '；带重音的字母按基本字母算（café 打 cafe）。
// - 只有字母和数字要打。空格、连字符、撇号的位置直接显示出来，不用打，打了也不算错。
// - 词组里的占位符 sb / sth / sb's / sth's / one's / oneself 显示成灰色的 [sb]，光标跳过，只拼实词。
// - 打错一个字母：单词整词重打；词组只重打打错的那个词，前面拼对的词保留。
// - 看答案（错满 3 次或点“不会”）以后，字母全部显示出来，照着打一遍；这时打错不再计数，也不重打。

const TYPER_PLACEHOLDERS = new Set(['sb', 'sth', "sb's", "sth's", "one's", 'oneself']);
const typerBase = (c) => c.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const typerTypable = (b) => /^[a-z0-9]$/.test(b);
const typerEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

class WordTyper {
  /**
   * @param {string} answer  要拼的单词或词组（生词本里的 key）
   * @param {{phrase?: boolean}} [o]  phrase=false 时不把 sb / sth 当占位符（单词本身就叫 oneself 的情况）
   */
  constructor(answer, { phrase = true } = {}) {
    const words = String(answer).replace(/[’‘]/g, "'").trim().split(/\s+/).filter(Boolean);
    const isPh = (w) => TYPER_PLACEHOLDERS.has(w.toLowerCase());
    // 全是占位符的话（比如单词 oneself），就都要拼
    const usePh = phrase && words.some((w) => !isPh(w));
    this.tokens = words.map((w) => ({
      text: w,
      ph: usePh && isPh(w),
      chars: [...w].map((c) => { const b = typerBase(c); return { c, b, t: typerTypable(b) }; }),
    }));
    /** 要打的位置，按顺序：[第几个词, 词里第几个字符] */
    this.slots = [];
    this.tokens.forEach((tok, ti) => {
      if (!tok.ph) tok.chars.forEach((ch, ci) => { if (ch.t) this.slots.push([ti, ci]); });
    });
    this.pos = 0;
    this.mistakes = 0;   // 看答案之前打错的次数
    this.hinted = false; // 偷看过
    this.peeking = false;
    this.revealed = false;
    this.wrong = null;   // 刚打错的位置，显示 0.3 秒红字：{slot, typed}
  }

  get length() { return this.slots.length; }
  get done() { return this.pos >= this.slots.length; }
  /** 实际要拼的部分（去掉占位符），用于朗读后的提示和测试 */
  get target() { return this.tokens.filter((t) => !t.ph).map((t) => t.text).join(' '); }

  /**
   * 打一个字符。返回：
   * 'ok' 对了；'done' 对了而且拼完了；'wrong' 打错；'skip' 空格、标点这类不用打的字符；'idle' 已经拼完
   */
  input(ch) {
    if (this.done) return 'idle';
    const b = typerBase(String(ch));
    if (b.length !== 1 || !typerTypable(b)) return 'skip';
    const [ti, ci] = this.slots[this.pos];
    if (b === this.tokens[ti].chars[ci].b) {
      this.pos++;
      this.wrong = null;
      return this.done ? 'done' : 'ok';
    }
    this.wrong = { slot: this.pos, typed: ch };
    if (!this.revealed) {
      this.mistakes++;
      // 回到这个词的开头
      while (this.pos > 0 && this.slots[this.pos - 1][0] === ti) this.pos--;
    }
    return 'wrong';
  }

  /** 红字闪过以后调用 */
  clearWrong() { this.wrong = null; }

  /** 偷看一眼（算“模糊”）。看过答案或已经拼完时没有意义，返回 false */
  peek() {
    if (this.done || this.revealed) return false;
    this.hinted = true;
    this.peeking = true;
    return true;
  }
  unpeek() { this.peeking = false; }

  /** 显示答案，从头照着打一遍 */
  reveal() {
    this.revealed = true;
    this.peeking = false;
    this.pos = 0;
    this.wrong = null;
  }

  /** 字母格的 HTML：没打的字母是空格子（不把答案写进页面），打过的显示出来 */
  html() {
    const showAll = this.revealed || this.peeking;
    // 刚打错时，这个词里已经拼对的字母先留着，红字闪完再清掉
    const donePos = this.wrong ? this.wrong.slot : this.pos;
    let k = 0;
    return this.tokens.map((tok) => {
      if (tok.ph) return `<span class="tw tw--ph" title="占位词，不用拼">[${typerEsc(tok.text)}]</span>`;
      const inner = tok.chars.map((ch) => {
        if (!ch.t) return `<span class="tc tc--fixed">${typerEsc(ch.c)}</span>`;
        const i = k++;
        if (this.wrong && this.wrong.slot === i) return `<span class="tc tc--wrong">${typerEsc(this.wrong.typed)}</span>`;
        if (i < donePos) return `<span class="tc tc--done">${typerEsc(ch.c)}</span>`;
        const cur = i === donePos ? ' tc--cur' : '';
        return showAll ? `<span class="tc tc--ghost${cur}">${typerEsc(ch.c)}</span>` : `<span class="tc tc--blank${cur}"> </span>`;
      }).join('');
      return `<span class="tw">${inner}</span>`;
    }).join('<span class="tgap" aria-hidden="true"></span>');
  }
}

// 手机输入：软键盘只在输入框有焦点时弹出，所以拼写区上面盖一个透明输入框（照川打 softinput.js）。
// 电脑上也走同一个输入框，只是看不见。
// - 字母从 input 事件里拿（安卓键盘的 keydown 一律是 229）；
// - Gboard 这类键盘打英文也会“组字”，从组字串里取新增的字母；
// - 组字串里出现汉字，或者被键盘改写得对不上（拼音、自动纠错），不算错，只提示切换到英文键盘。
const TYPER_CJK = /[㐀-鿿豈-﫿　-〿＀-￯]/;

const TypeInput = {
  el: null,
  composing: false,
  seen: '',
  handlers: null, // {onChar(c), onIME()}

  attach(el, handlers) {
    this.el = el;
    this.handlers = handlers;
    el.addEventListener('compositionstart', () => { this.composing = true; this.seen = ''; });
    el.addEventListener('compositionend', () => {
      this.composing = false;
      this.seen = '';
      setTimeout(() => { if (!this.composing) el.value = ''; });
    });
    el.addEventListener('input', (e) => this._input(e));
  },

  _input(e) {
    const hd = this.handlers;
    if (this.composing || e.isComposing) {
      const text = e.data ?? this.el.value;
      const letters = text.replace(/[^A-Za-z0-9 '’‘.-]/g, '');
      if (this.seen.startsWith(letters) && !TYPER_CJK.test(text)) { this.seen = letters; return; } // 按了退格：已经收下的字母不倒回去
      if (TYPER_CJK.test(text) || !letters.startsWith(this.seen)) { hd.onIME(); return; }
      for (const c of letters.slice(this.seen.length)) hd.onChar(c);
      this.seen = letters;
      return;
    }
    const value = this.el.value;
    this.el.value = '';
    if (TYPER_CJK.test(value)) { hd.onIME(); return; }
    for (const c of value) hd.onChar(c);
  },

  focus() {
    if (!this.el) return;
    this.el.value = '';
    this.el.focus({ preventScroll: true });
  },

  blur() { this.el?.blur(); },

  /**
   * 手机上拼完一个词：把输入法里还没上屏的字母收掉。不收的话，拼音键盘的第一下回车只是确认候选，要按两下才到下一个词。
   * 做法是焦点换到占位输入框再换回来，键盘不会收起来。
   */
  settle() {
    if (!TOUCH || !this.composing) return;
    setTimeout(() => {
      if (!this.composing || !this.focused) return;
      Keyboard.hold();
      this.composing = false;
      this.seen = '';
      this.focus();
    });
  },

  get focused() { return !!this.el && document.activeElement === this.el; },
};

if (typeof module !== 'undefined') module.exports = { WordTyper, TypeInput, TYPER_PLACEHOLDERS };
