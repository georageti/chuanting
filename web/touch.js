// 手机和平板专用：键盘弹出时的版面、iPhone 上自动弹键盘、系统返回键、练习时不锁屏。
// 在 typer.js 之后、app.js 之前加载；电脑上这里什么也不做。页面元素用到时才去找，所以可以在 Node 里测（tests/touch.test.js）。

const TOUCH = matchMedia('(hover: none) and (pointer: coarse)').matches;

// ---------- 键盘 ----------
// 键盘弹出来时浏览器不会告诉页面，只能看“可见高度”（visualViewport）变矮了多少。
// - body.kb-open：键盘开着；--kb：页面底部被键盘盖住多高（安卓有的浏览器会把页面一起压矮，那时是 0）；--vvt：可见区域离页面顶端多远；
//   --kbh：键盘本身多高，不随滚动变（页面底部的留白用它；用 --kb 的话，一滚动页面就变短，又把自己弹回去）。
const Keyboard = {
  open: null,      // true / false；null 是不知道（电脑、很旧的浏览器）
  base: 0,         // 键盘没弹出时的可见高度
  width: 0,
  changed: null,   // 弹出、收起时叫一声（app.js 设）

  init() {
    const vv = window.visualViewport;
    if (!TOUCH || !vv) return;
    this.open = false;
    const update = () => this.update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', () => setTimeout(update, 60)); // 焦点换到另一个输入框时，中间有一瞬间谁都没有焦点
    update();
  },

  update() {
    const vv = window.visualViewport, root = document.documentElement;
    if (vv.scale > 1.05) return; // 双指放大时可见高度也会变小，不是键盘
    if (Math.abs(vv.width - this.width) > 1) { this.width = vv.width; this.base = 0; } // 转屏：重新量
    this.base = Math.max(this.base, vv.height, window.innerHeight);
    const el = document.activeElement;
    const typing = !!el && /^(INPUT|TEXTAREA)$/.test(el.tagName) && !/^(checkbox|file|radio|button)$/.test(el.type);
    const open = typing && this.base - vv.height > 120; // 地址栏收起、展开最多差一百像素
    root.style.setProperty('--kb', `${open ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0}px`);
    root.style.setProperty('--kbh', `${open ? Math.max(0, Math.round(window.innerHeight - vv.height)) : 0}px`);
    root.style.setProperty('--vvt', `${open ? Math.max(0, Math.round(vv.offsetTop)) : 0}px`);
    if (open === this.open) return;
    this.open = open;
    document.body.classList.toggle('kb-open', open);
    this.changed?.(open);
  },

  /** 页面尽量停在最上面，同时让 el 的底边露在键盘上面；el 比可见区域还高时，从它的开头看起 */
  show(el) {
    if (!this.open || !el?.getBoundingClientRect) return;
    const vv = window.visualViewport, box = el.getBoundingClientRect();
    // 可见区域的顶边在元素坐标里是多少。不能直接用 offsetTop：iPhone 键盘开着时滚动，元素坐标已经跟着动了，再减一次就滚不到位
    const top = Math.max(0, (vv.pageTop ?? window.scrollY + vv.offsetTop) - window.scrollY);
    const over = Math.min(box.bottom + 12 - (top + vv.height), box.top - 8 - top);
    const y = Math.max(0, window.scrollY + over);
    if (Math.abs(y - window.scrollY) > 1) window.scrollTo(0, y);
  },

  /**
   * iPhone 只有在点按的那一刻聚焦输入框才弹键盘，题目准备好以后再聚焦就不弹了。
   * 所以点下去时先聚焦一个看不见的输入框把键盘叫出来，等真正的输入框出现了再把焦点交过去。
   */
  hold() {
    const k = document.querySelector('#kb-keeper');
    if (!TOUCH || !k) return;
    k.value = '';
    k.focus({ preventScroll: true });
  },
  release() {
    const k = document.querySelector('#kb-keeper');
    if (k && document.activeElement === k) k.blur();
  },
};

// ---------- 系统返回键 / 右滑返回 ----------
// 练习、开房、对战、看文档都在同一个网页里，直接返回会整个退出川听（对战时等于掉线）。
// 进到里面的页面时往历史记录里多放一条，按返回就当作点了页面上的返回按钮；要确认的照样弹确认，点“取消”就留在原处。
const Back = {
  armed: false,
  leaving: null, // 从页面上的按钮退出来了，正在把多放的那条收回去：记着该显示的网址

  /** 现在该按哪个按钮退一层；已经在最外面就是 null */
  button() {
    const on = (id) => { const el = document.querySelector(id); return !!el && !el.hidden; };
    const page = (id) => document.querySelector(id)?.classList.contains('active');
    const id = page('#practice') ? (on('#practice-run') ? '#quit' : on('#practice-battle') ? '#bt-leave' : on('#practice-setup') ? '#su-back' : on('#practice-done') ? '#back-home' : null)
      : page('#docs') && on('#doc-view') ? '#doc-back'
        : page('#words') && on('#w-bar') ? '#w-bar-done' : null;
    return id && document.querySelector(id);
  },

  sync() {
    if (this.leaving) return;
    const inner = !!this.button();
    if (inner && !this.armed) {
      this.armed = true;
      history.pushState({ chuanting: 'inner' }, '', location.href);
    } else if (!inner && this.armed) {
      this.armed = false;
      this.leaving = location.href;
      history.back();
    }
  },

  popped() {
    if (this.leaving) {
      const url = this.leaving;
      this.leaving = null;
      history.replaceState(null, '', url);
      this.sync();
      return;
    }
    if (!this.armed) return;
    this.armed = false;
    this.button()?.click();
    this.sync(); // 点了“取消”、或者外面还有一层：再放一条
  },
};

// ---------- 不锁屏 ----------
// 听一个词想半天，或者在对战房间里等人，屏幕暗掉会断线。练习和对战时请系统别锁屏；切到后台系统会自动收回，回来再要一次
const Awake = {
  lock: null,
  busy: false,
  wanted() {
    const on = (id) => { const el = document.querySelector(id); return !!el && !el.hidden; };
    return document.visibilityState === 'visible' && (on('#practice-run') || on('#practice-battle'));
  },
  async sync() {
    const want = this.wanted();
    if (this.busy || !navigator.wakeLock || want === !!this.lock) return;
    this.busy = true;
    try {
      if (want) {
        const lock = this.lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => { if (this.lock === lock) this.lock = null; });
      } else {
        const lock = this.lock;
        this.lock = null;
        await lock.release();
      }
    } catch { this.busy = false; this.lock = null; return; /* 省电模式、不支持：照系统设置锁屏 */ }
    this.busy = false;
    if (this.wanted() !== want) this.sync(); // 申请的这一会儿里又换了页面
  },
};

if (TOUCH && typeof MutationObserver === 'function') {
  Keyboard.init();
  const sync = () => { Back.sync(); Awake.sync(); };
  const seen = new MutationObserver(sync);
  for (const id of ['practice', 'docs', 'words']) seen.observe(document.getElementById(id), { attributes: true, attributeFilter: ['class'] });
  for (const id of ['practice-run', 'practice-battle', 'practice-setup', 'practice-done', 'doc-view', 'w-bar']) {
    seen.observe(document.getElementById(id), { attributes: true, attributeFilter: ['hidden'] });
  }
  window.addEventListener('popstate', () => Back.popped());
  document.addEventListener('visibilitychange', () => Awake.sync());
}

if (typeof module !== 'undefined') module.exports = { Keyboard, Back, Awake };
