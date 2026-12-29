/* ==========================================================================
   TokenLens · 前端应用
   ========================================================================== */
(() => {
  'use strict';

  const $  = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  };
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const S = {
    boot: null, data: null, range: localStorage.getItem('tl.range') || '30d',
    view: localStorage.getItem('tl.view') || 'overview',
    metric: 'total', chartStyle: localStorage.getItem('tl.chart')==='bars'?'bars':'line', recOffset: 0, recTool: '', recOrder: 'ts', query: '', recRequest: 0,
    recProject: '', recModel: '', recProjectPaths: '',
    recColumns: (() => { try { return JSON.parse(localStorage.getItem('tl.rec.columns') || 'null') || {
      model: true, project: true, input: true, output: true, cache_read: true,
      cache_write: true, total: true, cost: true, source: true,
    }; } catch (_) { return { model:true, project:true, input:true, output:true, cache_read:true, cache_write:true, total:true, cost:true, source:true }; } })(),
    // 明细流水的时间筛选（YYYY-MM-DD，空串表示不额外收窄）
    recFrom: '', recTo: '', ledgerCur: 'usd',
    timer: null, rendered: {}, forceTheme: null, budgetWarned: 0,
    // 扫描进度走 SSE：scanAbort 用来关掉上一条流，避免重连时叠出多条
    scanAbort: null,
    scanState: null,
    autoTimer: null, drawerOpen: false, lastLoad: 0,
    // 会话抽屉的请求序号：快速连点会话时只允许最后一条响应落地，
    // closeDrawer 也会 +1 使在途请求失效。
    sessionRequest: 0,
    dashboardCache: new Map(), dashboardAbort: null, dashboardRequest: 0,
    themePreference: null,
    // 启动语言：**只认后端 config.json**，不读 localStorage。
    // localStorage 里存的是"上一次会话"的值，会在 bootstrap 返回之前抢先渲染，
    // 造成"设置里是中文、界面却是英文"。真正的语言在 main() 里由
    // applyLanguage(boot.config.language) 统一下发。
    language: 'zh-CN',
    warmEpoch: 0,
    // 今日分时段的显示粒度（30 / 60 分钟）；后端统一给 30 分钟桶
    intradayBucket: 60,
    // 渲染纪元：数据/配置一变就 +1，已经渲染过的视图凭它判断是否要重建
    epoch: 0, recCache: {},
    // 本次会话内改过的配置项。后端已经持久化了，但 /api/dashboard 的响应可能
    // 还是改动前的那一份（命中缓存、或请求在改配置之前就发出了）。设置页回填
    // 控件时以这里为准，否则「切成英文 → 去别的页 → 回设置」会读回旧值，
    // 下拉框被打回简体中文。刷新页面即清空，不会长期遮蔽服务端配置。
    cfgLocal: {},
    analysisContext: null, returnId: null,
  };

  const DASHBOARD_CACHE_LIMIT = 8;

  function cacheDashboard(range, data) {
    if (S.dashboardCache.has(range)) S.dashboardCache.delete(range);
    S.dashboardCache.set(range, data);
    if (S.dashboardCache.size > DASHBOARD_CACHE_LIMIT) {
      S.dashboardCache.delete(S.dashboardCache.keys().next().value);
    }
  }

  function clearDashboardCache() {
    S.dashboardCache.clear();
  }

  /* 记下"本次会话里用户刚改过的配置项"。
     为什么要本地记账：改配置走的是 POST /api/config，而设置页的控件是从
     /api/dashboard 的响应里回填的。如果那次响应在改配置之前就已经生成
     （命中服务端缓存，或请求早于这次修改发出），它带回来的就是旧值，
     离开设置页再回来，控件会被打回原样——用户明明选了英文，回来却又是
     「简体中文」。本地记账优先级高于服务端下发的值，刷新页面即失效。 */
  function rememberCfg(key, value) {
    if (key) S.cfgLocal[key] = value;
  }

  let preferenceWrites = Promise.resolve();
  const preferenceSaved = {}, preferenceRevision = {};
  function persistPreference(key, value, apply) {
    if (!(key in preferenceSaved)) {
      preferenceSaved[key] = cfgValue((S.data || S.boot || {}).config || {}, key, value);
    }
    const revision = preferenceRevision[key] = (preferenceRevision[key] || 0) + 1;
    rememberCfg(key, value);
    preferenceWrites = preferenceWrites.then(async () => {
      try {
        await api('/api/config', {method: 'POST', body: {[key]: value}});
        preferenceSaved[key] = value;
        if (S.boot && S.boot.config) S.boot.config[key] = value;
        if (S.data && S.data.config) S.data.config[key] = value;
        clearDashboardCache();
      } catch (e) {
        if (preferenceRevision[key] === revision) {
          rememberCfg(key, preferenceSaved[key]);
          apply(preferenceSaved[key], false);
          const input = $('#' + key + 'Select');
          if (input) input.value = preferenceSaved[key];
        }
        toast((isEn() ? 'Setting was not saved: ' : '设置未保存：') + e.message, 'err');
      }
    });
  }

  function bindAutoSettings() {
    const fields = {
      quickToggle:['codex_quick','bool'],scanOnStartToggle:['scan_on_start','bool'],rateInput:['usd_to_cny','number'],
      workerInput:['workers','integer'],maxMbInput:['max_file_mb','integer'],autoScanInput:['auto_scan_minutes','integer'],
      budgetTokensInput:['budget_tokens','integer'],budgetCostInput:['budget_cost','number'],budgetPeriodSelect:['budget_period','text'],
      warnRatioInput:['warn_ratio','percent'],bigLibToggle:['big_lib_mode','bool'],recPageInput:['records_page','integer'],
      listCapInput:['list_cap','integer'],defaultRangeSelect:['default_range','text'],
      aiWarmupToggle:['ai_warmup_enabled','bool'],aiHedgeToggle:['ai_hedge_enabled','bool']
    };
    const status = $('#settingsSaveStatus');
    const timers = new Map(), versions = new Map(), invalid = new Set(), failures = new Set(), pending = new Set();
    const showStatus = () => {
      if (!status) return;
      status.classList.toggle('error', invalid.size > 0 || failures.size > 0);
      status.textContent = invalid.size ? (isEn()?'Enter a valid value':'请输入有效的设置值')
        : failures.size ? (isEn()?'Save failed. Please retry.':'保存失败，请重试')
        : pending.size || timers.size ? (isEn()?'Saving…':'正在保存…')
        : (isEn()?'Saved automatically':'已自动保存');
    };
    const effects = (key,next) => {
      invalidateViews();
      if(key==='auto_scan_minutes')scheduleAutoScan(next);
      if(key.startsWith('budget_')||key==='warn_ratio')S.budgetWarned=0;
      if(key==='usd_to_cny')applyDisplayCurrency(cfgValue((S.data||S.boot||{}).config||{},'display_currency','auto'),false);
    };
    for (const [id,[key,kind]] of Object.entries(fields)) {
      const input = $('#'+id); if (!input) continue;
      const save = () => {
        clearTimeout(timers.get(id));timers.delete(id);
        const revision=versions.get(id)||0;
        let value=kind==='bool'?input.checked:kind==='text'?input.value:Number(input.value);
        const valid=kind==='bool'||(input.checkValidity()&&input.value.trim()!==''
          &&(kind==='text'||Number.isFinite(value))&&(kind!=='integer'||Number.isInteger(value)));
        if(!valid){invalid.add(id);input.setAttribute('aria-invalid','true');showStatus();return;}
        invalid.delete(id);input.removeAttribute('aria-invalid');
        if(kind==='percent')value/=100;
        failures.delete(id);
        if(cfgValue((S.data||S.boot||{}).config||{},key,null)===value){
          // A blur/change after the debounce may repeat the in-flight value.
          // Keep that write responsible for rollback of this identical edit.
          const repeated=[...pending].reverse().find(row=>row.id===id&&row.value===value);
          if(repeated)repeated.revision=revision;
          showStatus();return;
        }
        const token={id,revision,value};pending.add(token);showStatus();
        // The shared preference queue rolls back only the latest committed
        // write. Do not let its rollback replace a newer, still-debounced edit.
        persistPreference(key,value,next=>{
          if(versions.get(id)!==token.revision)return;
          if(kind==='bool')input.checked=!!next;else input.value=kind==='percent'?next*100:next;
          effects(key,next);
        });
        const write=preferenceWrites;
        write.then(()=>{
          pending.delete(token);
          const saved=preferenceSaved[key]===value;
          if(saved){
            // Side effects belong to each successful setting, even when a
            // different control was edited while this request was in flight.
            effects(key,value);
            if(versions.get(id)===token.revision){failures.delete(id);if(kind==='bool')input.checked=!!value;else input.value=kind==='percent'?value*100:value;}
          }else if(versions.get(id)===token.revision)failures.add(id);
          showStatus();
        });
      };
      input.addEventListener('change',()=>{versions.set(id,(versions.get(id)||0)+1);save();});
      if(['number','integer','percent'].includes(kind))input.addEventListener('input',()=>{
        versions.set(id,(versions.get(id)||0)+1);clearTimeout(timers.get(id));
        timers.set(id,setTimeout(save,450));showStatus();
      });
    }
  }

  /** 读取一项配置：本地刚改过的优先，其次服务端下发的，最后是兜底默认值。 */
  function cfgValue(c, key, fallback) {
    if (Object.prototype.hasOwnProperty.call(S.cfgLocal, key)) return S.cfgLocal[key];
    if (c && c[key] !== undefined && c[key] !== null) return c[key];
    return fallback;
  }

  function setDashboardBusy(busy) {
    document.documentElement.classList.toggle('dashboard-loading', !!busy);
    const meter = $('#fpsMeter');
    if (meter) meter.dataset.loading = busy ? '1' : '0';
  }
  function uiHidden() {return document.hidden || !!window.TLDesktop?.hidden;}

  function initFpsMeter() {
    const meter = $('#fpsMeter'), value = $('#fpsValue'), state = $('#fpsState');
    if (!meter || !value || !state) return;
    // rAF callback cadence, never a guessed refresh rate or a capped/faked FPS.
    // No geometry reads in this loop: reading offsetParent can force layout.
    const intervals = new Float64Array(1200);
    let count = 0, cursor = 0, previous = 0, windowStart = 0, frames = 0, raf = 0;
    let latest = { fps: null, frameP95Ms: null, frameMaxMs: null, cadenceFps: null, slowFrames: 0 };
    let longTaskCount = 0, longTaskMs = 0;
    const longTasks = [], renders = [];
    const samples = () => Array.from(intervals.subarray(0, count)).sort((a, b) => a - b);
    const percentile = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] : null;
    const shouldSample = () => !uiHidden() && !document.documentElement.classList.contains('no-fps');
    const diagnostics = {
      snapshot() {
        const sorted = samples();
        return { ...latest, frameSamples: count, frameP95Ms: percentile(sorted, .95),
          frameP99Ms: percentile(sorted, .99), frameMaxMs: sorted.length ? sorted[sorted.length - 1] : null,
          longTaskSupported: !!longObserver, longTaskCount, longTaskMs,
          longTasks: longTasks.slice(), renders: renders.slice(),
          visible: !uiHidden(), sampling: !!raf, view: S.view,
          domNodes: document.getElementsByTagName('*').length,
          recordRows: $('#recordTable') ? Math.max(0, $('#recordTable').rows.length - 1) : 0,
          translation: window.TL_I18N && window.TL_I18N.stats ? window.TL_I18N.stats() : null };
      },
      reset() { count = cursor = frames = 0; previous = windowStart = 0;
        longTaskCount = longTaskMs = 0; longTasks.length = renders.length = 0;
        latest = { fps: null, frameP95Ms: null, frameMaxMs: null, cadenceFps: null, slowFrames: 0 };
      },
      recordRender(view, duration) {
        renders.push({ view, durationMs: +duration.toFixed(2), at: +performance.now().toFixed(1) });
        if (renders.length > 80) renders.shift();
      },
    };
    let longObserver = null;
    try {
      if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        longObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (uiHidden()) continue;
            longTaskCount++; longTaskMs += entry.duration;
            longTasks.push({ start: +entry.startTime.toFixed(1), durationMs: +entry.duration.toFixed(2) });
            if (longTasks.length > 80) longTasks.shift();
          }
        });
        longObserver.observe({ type: 'longtask' });
      }
    } catch (_) { longObserver = null; }
    window.__TL_PERF__ = diagnostics;
    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = frames = previous = windowStart = 0;
    };
    const tick = (now) => {
      raf = 0;
      if (!shouldSample()) return;
      if (!previous) { previous = windowStart = now; raf = requestAnimationFrame(tick); return; }
      const elapsed = now - previous;
      previous = now;
      if (elapsed > 0) { intervals[cursor] = elapsed; cursor = (cursor + 1) % intervals.length; count = Math.min(count + 1, intervals.length); }
      frames++;
      if (now - windowStart >= 500) {
        const fps = frames * 1000 / (now - windowStart);
        const sorted = samples(), baseline = percentile(sorted, .2), p95 = percentile(sorted, .95);
        const slowFrames = sorted.filter(ms => ms > baseline * 1.6).length;
        const smooth = count >= 20 && fps >= (1000 / baseline) * .85 && p95 <= baseline * 1.6;
        latest = { fps: +fps.toFixed(1), frameP95Ms: +p95.toFixed(2),
          frameMaxMs: +sorted[sorted.length - 1].toFixed(2), cadenceFps: +(1000 / baseline).toFixed(1), slowFrames };
        const text = String(Math.round(fps));
        if (value.textContent !== text) value.textContent = text;
        meter.classList.toggle('below-target', count >= 20 && !smooth);
        const label = count < 20 ? (isEn() ? 'Sampling' : '采样中') : smooth ? (isEn() ? 'Smooth' : '流畅') : (isEn() ? 'Busy' : '繁忙');
        if (state.textContent !== label) state.textContent = label;
        const title = `${fps.toFixed(1)} FPS · ${isEn() ? 'Frame p95' : '帧间隔 p95'} ${p95.toFixed(1)} ms`;
        if (meter.title !== title) meter.title = title;
        if (meter.dataset.fps !== String(latest.fps)) meter.dataset.fps = String(latest.fps);
        frames = 0; windowStart = now;
      }
      raf = requestAnimationFrame(tick);
    };
    const sync = () => {
      stop();
      if (shouldSample()) {
        value.textContent = '--';
        state.textContent = isEn() ? 'Sampling' : '采样中';
        raf = requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', sync, { passive: true });
    // applyBoolPref calls this when the FPS preference changes.
    fpsMeterSync = sync;
    sync();
  }

  let fpsMeterSync = null;
  let uiReady = false;

  /* ---------------- 数字与格式化 ----------------
     中文用「万 / 亿 / 万亿」，英文必须换成 K / M / B / T。
     这不能交给 i18n 的文本替换层：单位是跟着数字拼出来的，
     让「13.3亿」在英文界面里变成「13.3亿」是最扎眼的漏翻。
     isEn() 直接读当前语言，所以两套数字写法共用一个入口。 */
  const isEn = () => S.language === 'en-US';
  const NUMBER_FORMATS = {
    'zh-CN': new Intl.NumberFormat('zh-CN'),
    'en-US': new Intl.NumberFormat('en-US'),
  };
  // 区间标签由后端算（含"近 N 天"这类带插值的文案），后端给中英两份。
  const rangeLabel = (D) => (isEn() && D && D.range_label_en) ? D.range_label_en : ((D || {}).range_label || '');
  function humanNum(n) {
    n = +n || 0;
    const a = Math.abs(n);
    const trim = (s) => s.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
    if (isEn()) {
      if (a >= 1e12) return { v: trim((n / 1e12).toFixed(2)), u: 'T' };
      if (a >= 1e9)  return { v: trim((n / 1e9).toFixed(2)),  u: 'B' };
      if (a >= 1e6)  return { v: trim((n / 1e6).toFixed(2)),  u: 'M' };
      if (a >= 1e3)  return { v: trim((n / 1e3).toFixed(1)),  u: 'K' };
      return { v: NUMBER_FORMATS['en-US'].format(Math.round(n)), u: '' };
    }
    if (a >= 1e12) return { v: trim((n / 1e12).toFixed(2)), u: '万亿' };
    if (a >= 1e8)  return { v: trim((n / 1e8).toFixed(2)),  u: '亿' };
    if (a >= 1e4)  return { v: trim((n / 1e4).toFixed(1)),  u: '万' };
    return { v: NUMBER_FORMATS['zh-CN'].format(Math.round(n)), u: '' };
  }
  const fmt    = (n) => { const h = humanNum(n); return h.v + h.u; };
  const fmtExact = (n) => NUMBER_FORMATS[isEn() ? 'en-US' : 'zh-CN'].format(+n || 0);
  function configureMoney() {
    const c=S.data?.config || S.boot?.config || {};
    window.TLMoney?.configure?.({language:S.language,rate:cfgValue(c,'usd_to_cny',7.2),currency:cfgValue(c,'display_currency','auto')});
    S.ledgerCur=window.TLMoney?.currency?.()==='CNY'?'cny':'usd';
    $$('#ledgerSeg button').forEach(button=>button.classList.toggle('active',button.dataset.cur===S.ledgerCur));
  }
  function money(usd, rate) {
    if(window.TLMoney)return window.TLMoney.format(usd);
    const c = (+usd || 0) * (rate || 7.2);
    // 英文界面用 $ 计价更自然；汇率换算只对中文用户有意义。
    if (isEn()) {
      const v = +usd || 0;
      if (v >= 1000) return '$' + (v / 1000).toFixed(1) + 'k';
      if (v >= 1)    return '$' + v.toFixed(2);
      return '$' + v.toFixed(3);
    }
    if (c >= 10000) return '¥' + (c / 10000).toFixed(2) + ' 万';
    if (c >= 100)   return '¥' + c.toFixed(1);
    if (c >= 1)     return '¥' + c.toFixed(2);
    return '¥' + c.toFixed(3);
  }
  function applyDisplayCurrency(value, persist = true) {
    value=['auto','usd','cny'].includes(value)?value:'auto';rememberCfg('display_currency',value);
    if($('#displayCurrencySelect'))$('#displayCurrencySelect').value=value;
    configureMoney();invalidateViews();renderNavigationContext();
    if(S.data && uiReady)scheduleViewRender(S.view);
    if(persist)persistPreference('display_currency',value,applyDisplayCurrency);
  }
  const pct = (x) => (x == null ? '—' : (x > 0 ? '+' : '') + x.toFixed(1) + '%');
  const dd = (ts) => {
    if (!ts) return '—';
    const d = new Date(ts * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const dtime = (ts) => {
    if (!ts) return '—';
    const d = new Date(ts * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  /* ---------------- 提示气泡 ---------------- */
  const tipEl = $('#tooltip');
  let tipFrame = 0;
  let tipPending = null;
  function paintTip() {
    tipFrame = 0;
    const pending = tipPending;
    tipPending = null;
    if (!pending || !tipEl) return;
    const { html, x, y } = pending;
    tipEl.innerHTML = html;
    tipEl.classList.add('on');
    const r = tipEl.getBoundingClientRect();
    let left = x + 14, top = y + 14;
    if (left + r.width > innerWidth - 10) left = x - r.width - 14;
    if (top + r.height > innerHeight - 10) top = y - r.height - 14;
    tipEl.style.left = Math.max(8, left) + 'px';
    tipEl.style.top = Math.max(8, top) + 'px';
  }
  function showTip(html, x, y) {
    tipPending = { html, x, y };
    if (!tipFrame) tipFrame = requestAnimationFrame(paintTip);
  }
  const hideTip = () => {
    tipPending = null;
    if (tipFrame) { cancelAnimationFrame(tipFrame); tipFrame = 0; }
    if (tipEl) tipEl.classList.remove('on');
  };

  function toast(msg, kind = 'info', ms = 3200) {
    const n = el('div', 'toast ' + kind, esc(msg));
    $('#toastWrap').appendChild(n);
    setTimeout(() => { n.style.transition = 'opacity .3s,transform .3s'; n.style.opacity = 0;
      n.style.transform = 'translateX(20px)'; setTimeout(() => n.remove(), 320); }, ms);
  }

  /* ---------------- 应用内确认 ----------------
     浏览器原生 confirm 会脱离主题、阻塞页面线程，也无法跟随中英文界面。
     统一用 Promise 驱动的内置弹层，调用方仍保持「确认后继续」的线性写法。 */
  let confirmResolve = null;
  let confirmPreviousFocus = null;
  function closeConfirm(result) {
    const mask = $('#confirmMask');
    if (!mask || !confirmResolve) return;
    const resolve = confirmResolve;
    confirmResolve = null;
    mask.classList.remove('on');
    mask.setAttribute('aria-hidden', 'true');
    const previous = confirmPreviousFocus;
    confirmPreviousFocus = null;
    if (previous && typeof previous.focus === 'function') {
      try { previous.focus({ preventScroll: true }); } catch (_) { previous.focus(); }
    }
    resolve(!!result);
  }
  function confirmDialog(message, options = {}) {
    const mask = $('#confirmMask');
    const modal = mask && $('.confirm-modal', mask);
    const title = $('#confirmTitle');
    const copy = $('#confirmMessage');
    const kicker = $('#confirmKicker');
    const accept = $('#confirmAccept');
    const cancel = $('#confirmCancel');
    if (!mask || !modal || !title || !copy || !accept || !cancel) return Promise.resolve(false);
    if (confirmResolve) closeConfirm(false);
    const en = isEn();
    title.textContent = options.title || (en ? 'Confirm action' : '确认操作');
    copy.textContent = String(message == null ? '' : message);
    kicker.textContent = en ? 'CONFIRM ACTION' : '确认操作';
    accept.textContent = options.acceptLabel || (en ? 'Confirm' : '确定');
    cancel.textContent = options.cancelLabel || (en ? 'Cancel' : '取消');
    modal.classList.toggle('is-danger', !!options.danger);
    confirmPreviousFocus = document.activeElement;
    // 确认层可能是在配置/历史等弹窗之上打开。把它移到 body 最后，
    // 配合独立的高层级，确保不会被其它固定定位浮层或动态弹窗盖住。
    document.body.appendChild(mask);
    mask.classList.add('on');
    mask.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => (options.focus === 'cancel' ? cancel : accept).focus());
    return new Promise((resolve) => { confirmResolve = resolve; });
  }
  function initConfirmDialog() {
    const mask = $('#confirmMask');
    if (!mask) return;
    $('#confirmAccept').onclick = () => closeConfirm(true);
    $('#confirmCancel').onclick = () => closeConfirm(false);
    mask.onclick = (e) => { if (e.target === mask) closeConfirm(false); };
    mask.addEventListener('keydown', (e) => {
      if (!mask.classList.contains('on')) return;
      if (e.key === 'Escape') { e.preventDefault(); closeConfirm(false); }
      else if (e.key === 'Enter' && e.target !== $('#confirmCancel')) { e.preventDefault(); closeConfirm(true); }
    });
  }

  /* ---------------- 调色 ----------------
     图表配色必须跟着主题走。水墨主题用一套高饱和的蓝紫会立刻破功——
     画面上是宣纸和松烟墨，图里却是霓虹色，看起来像贴错了图。
     所以水墨单独给一组「国画颜料」色：花青、赭石、朱砂、藤黄、石绿、
     胭脂、黛、赭、靛——全部降饱和，能落在纸色上而不喧宾夺主。 */
  const PALETTE = ['#7c8cf8', '#a855f7', '#22d3ee', '#34d399', '#fbbf24', '#fb7185',
                   '#60a5fa', '#f97316', '#c084fc', '#2dd4bf', '#facc15', '#f472b6',
                   '#38bdf8', '#a3e635', '#e879f9', '#fda4af'];
  /* 水墨（烟雨远山）图表色：全部是冷调的青灰 / 黛 / 苔，饱和度压低，
     让图表"长"在山雾底色上，而不是浮在上面的一块霓虹。 */
  const PALETTE_INK = ['#2c5f6e', '#4a7a8c', '#7a9e6d', '#8c6d3a', '#6b7f99',
                       '#8c4a52', '#5f8a7a', '#7d939c', '#a3b6a0', '#4a6d7d',
                       '#96a8a0', '#6d8c99', '#b0795e', '#7a8ca3', '#8fa3ad', '#9c8c7a'];
  function palette() {
    return document.documentElement.getAttribute('data-theme') === 'ink'
      ? PALETTE_INK : PALETTE;
  }
  const colorOf = (i, meta) => (meta && meta.color) || palette()[i % palette().length];

  /* 图表里代表「某个工具」的系列色。
     后端给的是厂商品牌色（Codex 绿、DeepSeek 蓝…），这在普通主题下很好，
     但放到水墨主题里就是一排霓虹，和纸墨底色直接冲突。
     所以水墨主题下改用本主题的国画色板，工具身份由位置 + 图例文字承担；
     非水墨主题保持品牌色不变。 */
  function seriesColor(brandColor, i) {
    if (INK()) return palette()[i % palette().length];
    return brandColor || palette()[i % palette().length];
  }

  /* 语义色：图表里「总量 / 输入 / 输出 / 缓存读 / 缓存写 / 成本」这些固定角色
     也不能写死蓝紫——换到水墨主题就会和纸墨底色打架。统一从这里取。 */
  const INK = () => document.documentElement.getAttribute('data-theme') === 'ink';
  const ROLE = {
    total:  () => (INK() ? '#2c5f6e' : '#7c8cf8'),
    input:  () => (INK() ? '#4a7a8c' : '#22d3ee'),
    output: () => (INK() ? '#6b7f99' : '#a855f7'),
    cRead:  () => (INK() ? '#7a9e6d' : '#34d399'),
    cWrite: () => (INK() ? '#8c6d3a' : '#fbbf24'),
    cost:   () => (INK() ? '#5f8a7a' : '#059669'),
    ok:     () => (INK() ? '#4a7a5a' : '#34d399'),
    warn:   () => (INK() ? '#8c6d3a' : '#fbbf24'),
    danger: () => (INK() ? '#8c4a52' : '#fb7185'),
  };

  /* ---------------- SVG 工具 ---------------- */
  const NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs = {}) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }
  function niceMax(v) {
    if (v <= 0) return 1;
    const e = Math.pow(10, Math.floor(Math.log10(v)));
    const m = v / e;
    const s = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
    return s * e;
  }

  /* ======================================================================
     趋势面积图
     ====================================================================== */
  function openDay(day, calendar=false) {
    if(!day)return;
    hideTip();
    // The heatmap spans 53 weeks even when the dashboard is set to 7 days.
    navigateWithContext('records',{range:calendar?day+'~'+day:S.range,
      from:calendar?'':day,to:calendar?'':day,query:'',model:'',tool:'',project:'',project_paths:''});
  }

  function renderTrend(host, daily, metric) {
    host.innerHTML = '';
    if (!daily || !daily.length) { host.innerHTML = '<div class="empty">该时间范围内暂无数据</div>'; return; }

    const en=isEn();
    const W = Math.max(260, host.clientWidth || 640);
    const H = Math.max(160, host.clientHeight || 250);
    const specs = {
      total: [{ k:'total', name: en?'Tokens':'总 Token', c:ROLE.total() }],
      io: [{ k:'input', name:en?'Input':'输入', c:ROLE.input() }, { k:'output', name:en?'Output':'输出', c:ROLE.output() }],
      cache: [{ k:'cache_read', name:en?'Cache read':'缓存读', c:ROLE.cRead() }, { k:'cache_write', name:en?'Cache write':'缓存写', c:ROLE.cWrite() }],
      cost: [{ k:'cost', name:(en?'Cost':'费用')+' ('+window.TLMoney.currency()+')', c:ROLE.cost() }],
    }[metric];
    const pad = { l: metric==='cost'?85:57, r:20, t:11, b:26 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const n = daily.length;
    let max = 0;
    daily.forEach((d) => specs.forEach((s) => { max = Math.max(max, +d[s.k] || 0); }));
    max = niceMax(max);
    const toggle=$('#chartType');
    const canBar=window.TLWorkbench.barMode(n,iw,specs.length);
    const bars=S.chartStyle==='bars' && canBar;
    toggle.disabled=!canBar;
    toggle.title=!canBar?(en?'Choose a shorter multi-day range for bars':'请选择较短的多日范围查看柱状图'):
        (en?'Bar chart':'柱状图');
    toggle.setAttribute('aria-label',toggle.title);
    toggle.setAttribute('aria-pressed',String(bars));
    $$('#trendSeg button').forEach(b=>{
      b.classList.toggle('active',b.dataset.metric===metric);
      b.setAttribute('aria-pressed',String(b.dataset.metric===metric));
    });
    const hint=en?'Open daily records':'点选日期查看流水';
    $('#trendLegend').innerHTML=specs.map(s=>`<span><i style="background:${s.c}"></i>${s.name}</span>`).join('')+
      `<small>${hint} →</small>`;
    const x = (i) => pad.l + (n === 1 ? iw / 2 : bars ? ((i+.5)*iw)/n : (i * iw) / (n - 1));
    const y = (v) => pad.t + ih - ((+v || 0) / max) * ih;
    // Keep exact daily data for axes/tooltips; only simplify drawn paths. Each
    // bucket retains extrema, so a single expensive day cannot disappear.
    const drawIndices = new Set([0, n - 1]);
    const bucketWidth = Math.max(1, Math.ceil(n / Math.min(320, Math.max(80, Math.floor(iw / 2)))));
    for (let start = 0; start < n; start += bucketWidth) {
      const end = Math.min(n, start + bucketWidth);
      for (const spec of specs) {
        let lo = start, hi = start;
        for (let i = start + 1; i < end; i++) {
          if ((+daily[i][spec.k] || 0) < (+daily[lo][spec.k] || 0)) lo = i;
          if ((+daily[i][spec.k] || 0) > (+daily[hi][spec.k] || 0)) hi = i;
        }
        drawIndices.add(lo); drawIndices.add(hi);
      }
    }
    const drawPoints = Array.from(drawIndices).sort((a, b) => a - b);

    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
    const defs = svg('defs');
    specs.forEach((s, i) => {
      const g = svg('linearGradient', { id: 'tg' + i + metric, x1: 0, y1: 0, x2: 0, y2: 1 });
      g.appendChild(svg('stop', { offset: '0%', 'stop-color': s.c, 'stop-opacity': .27 }));
      g.appendChild(svg('stop', { offset: '62%', 'stop-color': s.c, 'stop-opacity': .10 }));
      g.appendChild(svg('stop', { offset: '100%', 'stop-color': s.c, 'stop-opacity': 0 }));
      defs.appendChild(g);
    });
    root.appendChild(defs);

    // 网格
    const grid = svg('g');
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i, yy = y(v);
      grid.appendChild(svg('line', { x1: pad.l, x2: W - pad.r, y1: yy, y2: yy,
        stroke:'var(--border-strong)', 'stroke-opacity': i === 0 ? .9 : .66, 'stroke-dasharray':i?'3 4':'none','stroke-width':1 }));
      const t = svg('text', { x: pad.l - 9, y: yy + 3.5, 'text-anchor': 'end',
        'font-size':11, fill:'var(--muted)' });
      t.textContent = metric === 'cost' ? window.TLMoney.format(v,{precision:max<.1?5:2}) : fmt(v);
      if(t.textContent.length>12){t.setAttribute('textLength',pad.l-12);t.setAttribute('lengthAdjust','spacingAndGlyphs');}
      grid.appendChild(t);
    }
    grid.setAttribute('color', 'rgba(150,165,200,1)');
    grid.style.color = 'currentColor';
    root.appendChild(grid);

    // 面积 + 线（基础态即最终态，入场只做淡入）
    const drawGrp = svg('g', { class: 'anim-fade' });
    root.appendChild(drawGrp);
    specs.forEach((s, si) => {
      if (bars) {
        const width=Math.min(28,iw/n*.74)/specs.length;
        daily.forEach((d,i)=>{
          const top=y(d[s.k]);
          drawGrp.appendChild(svg('rect',{x:x(i)+width*(si-specs.length/2), y:top, width:Math.max(1,width-.8),
            height:Math.max(0,y(0)-top),rx:Math.min(width*.18,3),fill:s.c,'fill-opacity':.88}));
        });
        return;
      }
      if(n===1)drawGrp.appendChild(svg('circle',{cx:x(0),cy:y(daily[0][s.k]),r:4,fill:s.c}));
      let dline = '';
      drawPoints.forEach((i, point) => {
        const d = daily[i];
        const px = x(i), py = y(d[s.k]);
        dline += (point ? 'L' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1) + ' ';
      });
      const darea = dline + `L${x(n - 1).toFixed(1)} ${pad.t + ih} L${x(0).toFixed(1)} ${pad.t + ih} Z`;
      drawGrp.appendChild(svg('path', { d: darea, fill: `url(#tg${si}${metric})` }));
      drawGrp.appendChild(svg('path', { d: dline, fill: 'none', stroke: s.c, 'stroke-width': 2.1,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    });

    // 底部日期标签
    const step = Math.max(1, Math.ceil((n-1) / Math.max(1,Math.min(8, Math.floor(iw/52)))));
    daily.forEach((d, i) => {
      if (i !== n-1 && (i % step || (i && x(n-1)-x(i)<48))) return;
      const t = svg('text', { x: x(i), y: H - 6, 'text-anchor': 'middle', 'font-size': 11,
        fill: 'var(--muted)',cursor:'pointer' });
      t.onclick=()=>openDay(d.day);
      t.textContent = (d.day || '').slice(5);
      root.appendChild(t);
    });

    // 悬停
    const guide = svg('line', { y1: pad.t, y2: pad.t + ih, stroke: 'currentColor',
      'stroke-opacity': .28, 'stroke-dasharray': '3 3', opacity: 0 });
    root.appendChild(guide);
    const dots = specs.map((s) => {
      const c = svg('circle', { r: 4, fill: s.c, stroke: 'var(--bg-0)', 'stroke-width': 2, opacity: 0 });
      root.appendChild(c); return c;
    });
    const hit = svg('rect', { x: pad.l, y: pad.t, width: iw, height: ih, fill: 'transparent' });
    root.appendChild(hit);
    const label=en?'Daily trend. Use arrow keys to select a date, Enter to open records.':'每日趋势。按方向键切换日期，回车查看流水。';
    root.setAttribute('tabindex','0');root.setAttribute('role','slider');
    root.setAttribute('aria-label',label);root.setAttribute('aria-valuemin',0);root.setAttribute('aria-valuemax',n-1);
    hit.style.cursor='pointer';
    function indexAt(e) {
      const box=root.getBoundingClientRect(), rx=(e.clientX-box.left)/box.width*W;
      const pos=(rx-pad.l)/iw;
      return Math.min(n-1,Math.max(0,bars?Math.floor(pos*n):Math.round(pos*(n-1))));
    }
    let selected=n-1;
    function describe(i) {
      root.setAttribute('aria-valuenow',i);
      root.setAttribute('aria-valuetext',daily[i].day+' '+specs.map(s=>s.name+' '+(metric==='cost'?money(daily[i][s.k]):fmtExact(daily[i][s.k]))).join(', '));
    }
    function inspect(i,e) {
      selected=i;describe(i);
      const d = daily[i];
      guide.setAttribute('x1', x(i)); guide.setAttribute('x2', x(i));
      guide.setAttribute('opacity', 1);
      specs.forEach((s, si) => { dots[si].setAttribute('cx', x(i)); dots[si].setAttribute('cy', y(d[s.k]));
        dots[si].setAttribute('opacity', 1); });
      let html = `<div class="tt-title">${esc(d.day || '')}</div>`;
      specs.forEach((s) => {
        const v = d[s.k] || 0;
        html += `<div class="tt-row"><span>${s.name}</span><b>${metric === 'cost' ? money(v) : fmtExact(v)}</b></div>`;
      });
      html += `<div class="tt-row"><span>${en?'Calls':'调用次数'}</span><b>${fmtExact(d.requests || 0)}</b></div>`;
      const box=root.getBoundingClientRect();
      showTip(html,e?.clientX ?? box.left+x(i),e?.clientY ?? box.top+y(d[specs[0].k]));
    }
    function clear() {
      guide.setAttribute('opacity',0);dots.forEach(c=>c.setAttribute('opacity',0));hideTip();
    }
    describe(selected);
    hit.onpointermove=e=>inspect(indexAt(e),e);
    hit.onpointerleave=clear;
    hit.onclick=e=>openDay(daily[indexAt(e)].day);
    root.onfocus=()=>inspect(selected);
    root.onblur=clear;
    root.onkeydown=e=>{
      const next={ArrowLeft:selected-1,ArrowDown:selected-1,ArrowRight:selected+1,ArrowUp:selected+1,Home:0,End:n-1}[e.key];
      if(next!==undefined){e.preventDefault();inspect(Math.max(0,Math.min(n-1,next)));}
      else if(e.key==='Enter'){e.preventDefault();openDay(daily[selected].day);}
      else if(e.key==='Escape')clear();
    };

    host.appendChild(root);
  }

  /* ======================================================================
     环形图（用路径弧绘制，避免 dasharray 在整圆上的歧义）
     ====================================================================== */
  function arcPath(cx, cy, r, a0, a1) {
    const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
    const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
    const large = (a1 - a0) > Math.PI ? 1 : 0;
    return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }

  function renderDonut(host, legendHost, items) {
    host.innerHTML = '';
    legendHost.replaceChildren();
    items=items.filter(it=>it.total>0);
    if(!items.length){host.innerHTML='<div class="empty">暂无数据</div>'; return;}
    const size = 142, r = 61, sw = 14, cx = size / 2, cy = size / 2;
    const total = items.reduce((a, b) => a + b.total, 0) || 1;
    const N = items.length;
    const gap = N > 1 ? Math.min(0.03, 0.9 / N) : 0;

    const root = svg('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size });
    root.appendChild(svg('circle', { cx, cy, r, fill: 'none', stroke: 'currentColor',
      'stroke-opacity': .07, 'stroke-width': sw }));
    const grp = svg('g', { class: 'anim-donut' });
    root.appendChild(grp);

    let a = -Math.PI / 2;
    items.forEach((it, i) => {
      const span = (it.total / total) * Math.PI * 2;
      const space=Math.min(gap,span*.18);
      const a0=a+space/2,a1=a+span-space/2;
      a += span;
      const p = svg(N===1?'circle':'path', {
        ...(N===1?{cx,cy,r}:{d:arcPath(cx,cy,r,a0,a1)}), fill:'none', stroke:it.color,
        'stroke-width': sw, 'stroke-linecap': 'butt',
      });
      if(it.tool){
        p.style.cursor='pointer';
        p.onclick=()=>{hideTip();navigateWithContext('records',{tool:it.tool});};
      }
      p.style.transition = 'stroke-width .18s ease';
      p.addEventListener('mousemove', (e) => {
        showTip(`<div class="tt-title">${esc(it.name)}</div>
          <div class="tt-row"><span>Token</span><b>${fmtExact(it.total)}</b></div>
          <div class="tt-row"><span>占比</span><b>${(it.total / total * 100).toFixed(2)}%</b></div>
          <div class="tt-row"><span>调用</span><b>${fmtExact(it.requests || 0)}</b></div>`,
          e.clientX, e.clientY);
        p.setAttribute('stroke-width', sw + 5);
      });
      p.addEventListener('mouseleave', () => { hideTip(); p.setAttribute('stroke-width', sw); });
      grp.appendChild(p);
    });

    const h = humanNum(total);
    const t1 = svg('text', { x:cx, y:cy-3, 'text-anchor':'middle','font-size':19, 'font-weight':650, fill:'var(--text)' });
    t1.textContent = h.v + h.u;
    const t2 = svg('text', { x:cx, y:cy+15, 'text-anchor':'middle','font-size':11, fill:'var(--muted)' });
    t2.textContent = isEn()?'Total tokens':'Token 总量';
    root.append(t1,t2);
    host.appendChild(root);

    items.forEach((it,i) => {
      const li = el(it.tool?'button':'div', 'li',
        `<span class="sw" style="background:${it.color}"></span>
         <span class="mix-name">${esc(it.name)}</span><span class="mix-amount">${fmt(it.total)}</span>
         <span class="vv">${(it.total/total*100).toFixed(1)}%</span>`);
      li.title=it.name+' · '+fmtExact(it.total)+' tokens';
      if(it.tool) {
        li.type='button';
        li.onclick=()=>navigateWithContext('records',{tool:it.tool});
        li.onfocus=li.onpointerenter=()=>grp.children[i].setAttribute('stroke-width',sw+5);
        li.onblur=li.onpointerleave=()=>grp.children[i].setAttribute('stroke-width',sw);
      }
      legendHost.appendChild(li);
    });
  }

  /* ======================================================================
     日历热力图
     ====================================================================== */
  function renderHeatmap(host, hm, dataVersion) {
    const theme = document.documentElement.getAttribute('data-theme') || 'dark';
    // 热力图与时间范围无关。范围切换和首屏二次布局时复用现有 SVG，避免重建
    // 近一年的数百个节点；扫描入库、主题或**界面语言**改变后才重新绘制。
    // 语言必须进缓存键：月份与星期标签是渲染时定下来的（9月 / Sep），
    // 漏掉它就会出现"切了英文但热力图上仍是中文月份"。
    const cacheKey = `${theme}:${S.language}:${dataVersion || ''}:${hm && hm.start || ''}:${hm && hm.end || ''}`;
    if (host._heatmapKey === cacheKey && host.childElementCount) return;
    host.innerHTML = '';
    if (!hm || !hm.days || !hm.days.length) {
      host.innerHTML = `<div class="empty">${isEn() ? 'No data' : '暂无数据'}</div>`;
      return;
    }
    const days = hm.days.slice(-371);
    const cell = 12, gap = 3.5, dowW = 26, monH = 16;
    const weeks = Math.ceil(days.length / 7);
    const W = dowW + weeks * (cell + gap), H = monH + 7 * (cell + gap);
    // 用非零数据的分位数做分级，避免个别极端值把整年压成同一档
    const nz = days.map((d) => d.total).filter((v) => v > 0).sort((a, b) => a - b);
    const q = (p) => (nz.length ? nz[Math.min(nz.length - 1, Math.floor(nz.length * p))] : 0);
    const t1 = q(.34), t2 = q(.62), t3 = q(.84), t4 = q(.955);
    const lv = (v) => {
      if (!v) return 0;
      if (v <= t1) return 1;
      if (v <= t2) return 2;
      if (v <= t3) return 3;
      return 4;
    };
    const COLORS = [0,1,2,3,4].map(i=>'var(--heat-'+i+')');
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
    root.setAttribute('aria-label', isEn()?'Daily tokens over 53 weeks':'近 53 周每日 Token 用量热力图');
    const start = new Date(days[0].day + 'T00:00:00');
    const firstDow = (start.getDay()+6)%7;
    let lastMonth = -1, lastWeek = -1;
    days.forEach((d, i) => {
      const idx = i + firstDow;
      const wk = Math.floor(idx / 7), dow = idx % 7;
      const x = dowW + wk * (cell + gap), y = monH + dow * (cell + gap);
      const l = lv(d.total);
      const rect = svg('rect', { x, y, width: cell, height: cell, rx: 3, fill: COLORS[l], class: 'hm-cell' });
      if (d.total || d.requests) rect.dataset.index = String(i);
      root.appendChild(rect);
      const m = new Date(d.day + 'T00:00:00').getMonth();
      if (m !== lastMonth && (lastWeek<0 || wk-lastWeek>=2) && dow <= 3 && wk<weeks-1) {
        lastMonth = m; lastWeek = wk;
        const t = svg('text', { x, y: monH - 5, class: 'hm-month' });
        // 热力图的月份标签：英文用三字母缩写，中文用「N月」。
        // 这两种写法长度差别大，所以标签宽度也跟着语言走。
        t.textContent = isEn()
          ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m]
          : (m + 1) + '月';
        root.appendChild(t);
      }
    });
    // 热力图的星期标签：中文用「日一二…」，英文用三字母缩写。
    (isEn() ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat','Sun']
            : ['一', '二', '三', '四', '五', '六','日']).forEach((w, i) => {
      if (i % 2) return;
      const t = svg('text', { x: dowW - 7, y: monH + i * (cell + gap) + cell - 2,
        'text-anchor': 'end', class: 'hm-dow' });
      t.textContent = w;
      root.appendChild(t);
    });
    // 只在 SVG 根节点监听一次。此前每个格子都注册 mousemove，并在 hover 时缩放，
    // 缩放会让指针离开原命中区，造成 tooltip 与格子连续闪烁。
    let activeIndex = '';
    root.addEventListener('pointermove', (e) => {
      const index = e.target && e.target.dataset ? e.target.dataset.index : undefined;
      if (index == null) {
        activeIndex = '';
        hideTip();
        return;
      }
      if (index === activeIndex) return;
      activeIndex = index;
      const d = days[Number(index)];
      showTip(`<div class="tt-title">${esc(d.day)}</div>
        <div class="tt-row"><span>Token</span><b>${fmtExact(d.total)}</b></div>
        <div class="tt-row"><span>调用</span><b>${fmtExact(d.requests || 0)}</b></div>
        <div class="tt-row"><span>成本</span><b>${money(d.cost || 0)}</b></div>`, e.clientX, e.clientY);
    }, { passive: true });
    root.addEventListener('pointerleave', () => { activeIndex = ''; hideTip(); }, { passive: true });
    root.addEventListener('click',e=>{
      const day=days[e.target.dataset.index]?.day;
      if(day)openDay(day,true);
    });
    const wrap = el('div', 'hm-wrap');
    wrap.appendChild(root);
    host.appendChild(wrap);
    host._heatmapKey = cacheKey;
  }

  /* ======================================================================
     横向排行
     ====================================================================== */
  function renderRank(host, items, opt) {
    host.innerHTML = '';
    if (!items || !items.length) { host.innerHTML = '<div class="empty">暂无数据</div>'; return; }
    const max = Math.max(1, ...items.map((i) => i.total));
    items.forEach((it, i) => {
      const c = it.color || palette()[i % palette().length];
      const row = el('button', 'rank-row');
      row.type='button';
      row.onclick=()=>{
        hideTip();
        const key={toolRank:'tool',modelRank:'model',projectRank:'project'}[host.id];
        if(key && it.raw[key]) navigateWithContext('records',{[key]:it.raw[key]});
      };
      row.innerHTML = `
        <div class="rank-badge" style="background:${c}">${i < 3 ? (i + 1) : ''}</div>
        <div class="rank-main">
          <div class="rank-top">
            <span class="rank-name">${esc(it.name)}</span>
            <span class="rank-val">${fmt(it.total)}</span>
          </div>
          <div class="rank-track"><div class="rank-fill" style="width:${Math.max(2, (it.total / max) * 100)}%;
            animation-delay:${i * 45}ms;background:linear-gradient(90deg,${c},${c}88)"></div></div>
          <div class="rank-sub">
            ${opt && opt.sub ? opt.sub(it) : ''}
          </div>
        </div>
        <div style="font-family:var(--mono);font-size:11px;color:var(--muted);text-align:right">
          ${it.share != null ? it.share.toFixed(1) + '%' : ''}
        </div>`;
      host.appendChild(row);
      if (opt && opt.tip) {
        row.addEventListener('mousemove', (e) => showTip(opt.tip(it), e.clientX, e.clientY));
        row.addEventListener('mouseleave', hideTip);
      }
    });
  }

  /* ======================================================================
     时段柱状图
     ====================================================================== */
  function renderHours(host, hourly) {
    host.innerHTML = '';
    const data = Array.from({ length: 24 }, (_, h) => {
      const f = (hourly || []).find((x) => x.hour === h);
      return { h, total: f ? f.total : 0, requests: f ? f.requests : 0 };
    });
    const W = Math.max(260, host.clientWidth || 320), H = 200;
    const pad = { l: 34, r: 8, t: 12, b: 22 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const max = niceMax(Math.max(1, ...data.map((d) => d.total)));
    const bw = iw / 24;
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
    const defs = svg('defs');
    const g1 = svg('linearGradient', { id: 'hg', x1: 0, y1: 0, x2: 0, y2: 1 });
    g1.appendChild(svg('stop', { offset: '0%', 'stop-color': ROLE.input(), 'stop-opacity': .95 }));
    g1.appendChild(svg('stop', { offset: '100%', 'stop-color': ROLE.total(), 'stop-opacity': .35 }));
    defs.appendChild(g1); root.appendChild(defs);

    for (let i = 0; i <= 3; i++) {
      const v = (max / 3) * i, yy = pad.t + ih - (v / max) * ih;
      root.appendChild(svg('line', { x1: pad.l, x2: W - pad.r, y1: yy, y2: yy,
        stroke: 'currentColor', 'stroke-opacity': i === 0 ? .18 : .07 }));
      const t = svg('text', { x: pad.l - 6, y: yy + 3.5, 'text-anchor': 'end', 'font-size': 9.5,
        fill: 'currentColor', 'fill-opacity': .45, 'font-family': 'var(--mono)' });
      t.textContent = fmt(v); root.appendChild(t);
    }
    data.forEach((d, i) => {
      const hh = Math.max(d.total ? 2.5 : 0, (d.total / max) * ih);
      const x = pad.l + i * bw + bw * .18;
      const r = svg('rect', { x, y: pad.t + ih - hh, width: bw * .64, height: hh,
        rx: 3, fill: 'url(#hg)', class: 'bar-anim' });
      r.style.animationDelay = (i * 20) + 'ms';
      root.appendChild(r);
      r.addEventListener('mousemove', (e) => showTip(
        `<div class="tt-title">${String(d.h).padStart(2, '0')}:00 - ${String(d.h).padStart(2, '0')}:59</div>
         <div class="tt-row"><span>Token</span><b>${fmtExact(d.total)}</b></div>
         <div class="tt-row"><span>调用</span><b>${fmtExact(d.requests)}</b></div>`, e.clientX, e.clientY));
      r.addEventListener('mouseleave', hideTip);
      if (i % 3 === 0) {
        const t = svg('text', { x: pad.l + i * bw + bw / 2, y: H - 6, 'text-anchor': 'middle',
          'font-size': 9.5, fill: 'currentColor', 'fill-opacity': .45 });
        t.textContent = isEn() ? (i + ':00') : (i + '时'); root.appendChild(t);
      }
    });
    host.appendChild(root);
  }

  /* ======================================================================
     迷你趋势线
     ====================================================================== */
  function sparkline(values, color, w = 74, h = 26) {
    if (!values || !values.length) return '';
    const max = values.reduce((maximum, value) => Math.max(maximum, +value || 0), 1);
    const n = values.length;
    // A tiny chart should not carry years of path coordinates. Retain each
    // bucket's low/high values and the endpoints, including isolated spikes.
    const indices = new Set([0, n - 1]);
    const bucket = Math.max(1, Math.ceil(n / Math.min(80, Math.max(8, Math.floor(w)))));
    for (let start = 0; start < n; start += bucket) {
      let low = start, high = start;
      for (let i = start + 1; i < Math.min(n, start + bucket); i++) {
        if (values[i] < values[low]) low = i;
        if (values[i] > values[high]) high = i;
      }
      indices.add(low); indices.add(high);
    }
    let d = '';
    Array.from(indices).sort((a, b) => a - b).forEach((i, point) => {
      const x = n === 1 ? w / 2 : (i * w) / (n - 1);
      const y = h - (values[i] / max) * (h - 3) - 1.5;
      d += (point ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
    });
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}" fill="none"
      stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" opacity=".85"/></svg>`;
  }

  /* ======================================================================
     总览视图
     ====================================================================== */
  function renderOverview() {
    const empty=!S.data.summary.records;
    $('.view[data-view="overview"]').classList.toggle('is-empty',empty);
    renderOverviewStatus();
    if(empty)return;
    renderKpis();
    renderPeriodReview();
    renderCharts();
  }

  function renderOverviewStatus() {
    if (!window.TLOverview || !S.data) return;
    window.TLOverview.render(S.data, S.scanState, isEn(), (action) => {
      if (['sources','prices','insights'].includes(action)&&!featureEnabled('nav_'+(action==='prices'?'manage':action)))window.TLWorkbench.showPrefs('appearance');
      else if (action === 'scan') startScan(false);
      else if (action === 'all') $('#rangeSeg button[data-range="all"]').click();
      else if(action==='settings'||action==='budget')window.TLWorkbench.showPrefs(action==='settings'?'scan':'budget');
      else if (action === 'quality' || action === 'prices') {
        switchView('manage');
        if (window.TLManage && window.TLManage.selectTab) window.TLManage.selectTab(action === 'quality' ? 'quality' : 'prices');
      } else switchView(action);
    });
  }

  function renderKpis(D = S.data, preview = false) {
    if (!D) return;
    const s = D.summary, rate = D.config.usd_to_cny;
    const metric = (v, unit = '') => {
      const h = humanNum(v);
      return h.v + h.u + `<span class="unit">${unit}</span>`;
    };
    const en = isEn();

    const estimatedOnly=s.estimated_records>0&&!s.actual_records;
    const detail = estimatedOnly
      ? fmtExact(s.estimated_records)+(en?' estimates':' 条估算')
      : s.actual_records&&!s.estimated_records ? fmtExact(s.actual_records)+(en?' actual charges':' 条实付')
      : s.actual_records ? (en?'Actual ':'实付 ')+displayMoney(s.actual_cost)+' · '+(en?'Est. ':'估算 ')+displayMoney(s.estimated_cost)
      : s.free_records ? fmtExact(s.free_records)+(en?' free records':' 条免费') : '';
    const unknown=s.records>0&&s.unknown_records===s.records;
    const amountLabel=unknown?(en?'Unpriced':'费用待确认'):estimatedOnly?(en?'Estimated cost':'估算费用'):(en?'Known cost':'已计价合计');
    const kpis = [
      { label: en ? 'Total tokens' : '总 Token 消耗', val: s.total, format: (v) => metric(v),
        sub: `<span>${en ? 'Recorded' : '已记录'} ${fmtExact(s.total)}</span>` },
      { label: en ? 'Input cache hit rate' : '输入缓存命中率', val: (window.TLUsage.cacheRatio(s) || 0) * 100,
        format: v => window.TLUsage.cacheRatio(s) === null ? (en ? 'N/A' : '—') : v.toFixed(1) + '<span class="unit">%</span>',
        sub: `<span title="${esc(window.TLUsage.cacheTitle(s, en))}">${en ? 'Cache read / all input' : '缓存读 / 全部输入'}</span><span>·</span><span>${fmt(s.cache_read)} ${en ? 'read' : '缓存读'}</span>` },
      { label: en ? 'Model calls' : '模型调用次数', val: s.requests, format: (v) => s.requests<1000000?fmtExact(Math.round(v))+(en?'':'<span class="unit">次</span>'):metric(v,en?'':'次'),
        sub: `<span>${en ? `${s.sessions} sessions` : `${s.sessions} 个会话`}</span><span>·</span><span title="${en ? 'Average tokens per call' : '平均每次调用的 Token 用量'}">${averageLabel(s)}${en ? ' / call' : ' / 次'}</span>` },
      { label:amountLabel, val:s.cost, format:v=>unknown?'—':displayMoney(v),
        sub:`<span>${detail}</span>
          ${s.unknown_records?`<span class="price-alert">${fmtExact(s.unknown_records)} ${en?'unpriced':'条未定价'}</span>`:''}` },
    ];
    kpis.unshift(kpis.pop());
    const countUp = !preview && motionEnabled();
    const kpiHost = $('#kpis'); kpiHost.innerHTML = '';
    kpis.forEach((k,index) => {
      const node = el('div', 'kpi');
      node.innerHTML = `
        <div class="label">${k.label}${!index?'<small>'+window.TLMoney.currency()+'</small>':''}</div>
        <div class="value" data-count="${k.val}">${k.format(countUp ? 0 : k.val)}</div>
        <div class="sub">${k.sub}</div>`;
      if(index===0 && !preview){
        const title=en?'Cost breakdown':'费用构成';
        const btn=el('button','cost-open','<span>'+(en?'Breakdown':title)+'</span> ↗');
        btn.title=title;btn.setAttribute('aria-label',title);
        btn.type='button';btn.setAttribute('aria-haspopup','dialog');
        btn.onclick=()=>window.TLOverview.breakdown(s,rangeLabel(D),en,
          ()=>navigateWithContext('records',{range:D.range}),
          featureEnabled('nav_manage')?()=>{switchView('manage');window.TLManage?.selectTab('quality');}:null);
        node.querySelector('.label').appendChild(btn);
      }
      kpiHost.appendChild(node);
      if (countUp) animateKpiValue(node.querySelector('.value'), k.val, k.format);
    });
    if (s.delta != null) {
      const chip = el('span', 'delta ' + (s.delta >= 0 ? 'up' : 'down'), pct(s.delta));
      chip.title = en?'Token change vs previous equal period':'Token 用量与上一等长周期相比';
      kpiHost.children[1].querySelector('.label').appendChild(chip);
    }
  }

  /* 单日区间（今天 / 自定义同一天）专属：把一天拆成 24 个小时看。
     按天聚合在"今天"这种区间上只会得到一根柱子，看不出几点在忙。 */
  function renderIntraday(D) {
    const card = $('#intradayCard'); if (!card) return;
    const intra = D.intraday || {};
    const show = !!D.range_is_single_day && (intra.buckets || []).length > 0;
    card.hidden = !show;
    if (!show) return;

    const all = intra.buckets;
    // 后端统一给 30 分钟粒度。
    // ⚠️ 按小时看时必须把两个半小时桶**合并**，不能只挑 minute===0 的那些：
    // 过滤会把每小时的后半小时整段丢掉，于是"按小时"的总量只有真实值的一半
    // （实测 166M vs 322M）。这个 bug 会让副标题的合计和柱高同时偏小。
    const srcBm = intra.bucket_minutes || 30;
    const bm = S.intradayBucket === 30 ? 30 : 60;
    let buckets = all;
    if (bm === 60 && srcBm < 60) {
      const per = Math.round(60 / srcBm);
      buckets = [];
      for (let i = 0; i < all.length; i += per) {
        const head = all[i];
        if (!head) continue;
        const merged = Object.assign({}, head, { minute: 0, label: head.label });
        for (let k = 1; k < per; k++) {
          const nx = all[i + k];
          if (!nx) continue;
          merged.total += nx.total;
          merged.input += nx.input;
          merged.output += nx.output;
          merged.cache_read += nx.cache_read;
          merged.requests += nx.requests;
          merged.cost += nx.cost;
        }
        buckets.push(merged);
      }
    }
    const host = $('#intradayChart');
    const total = buckets.reduce((a, b) => a + b.total, 0);
    $('#intradaySub').textContent = isEn()
      ? `${rangeLabel(D)} · by ${bm === 30 ? 'half hour' : 'hour'} · ${fmtExact(total)} tokens`
      : `${D.range_label} · 按${bm === 30 ? '半小时' : '小时'}统计 · 共 ${fmtExact(total)} tokens`;
    // 顶部小结：最忙的时段、峰值、活跃时段数
    const active = buckets.filter((b) => b.total > 0);
    const peak = active.reduce((a, b) => (b.total > (a ? a.total : -1) ? b : a), null);
    const stats = [];
    if (peak) {
      stats.push(`<div class="intraday-stat hot"><span>${isEn() ? 'Busiest slot' : '最忙时段'}</span><b>${esc(peak.label)}</b></div>`);
      stats.push(`<div class="intraday-stat"><span>${isEn() ? 'Peak usage' : '峰值用量'}</span><b>${fmtExact(peak.total)}</b></div>`);
    }
    stats.push(`<div class="intraday-stat"><span>${isEn() ? 'Active slots' : '活跃时段'}</span><b>${active.length} / ${buckets.length}</b></div>`);
    stats.push(`<div class="intraday-stat"><span>${isEn() ? 'Calls' : '调用次数'}</span><b>${fmtExact(buckets.reduce((a, b) => a + b.requests, 0))}</b></div>`);
    $('#intradayStats').innerHTML = stats.join('');

    host.innerHTML = '';
    if (!active.length) {
      host.innerHTML = `<div class="empty">${isEn() ? 'No usage recorded today' : '今天还没有用量记录'}</div>`;
      return;
    }

    const W = Math.max(320, host.clientWidth || 900);
    const H = Math.max(180, host.clientHeight || 230);
    const pad = { l: 58, r: 14, t: 18, b: 30 };
    const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
    const max = niceMax(Math.max.apply(null, buckets.map((b) => b.total)) || 1);
    const n = buckets.length;
    const slot = iw / n;
    const bw = Math.max(4, slot * 0.62);
    const y = (v) => pad.t + ih - ((+v || 0) / max) * ih;

    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H });
    const defs = svg('defs');
    const gid = 'igrad' + bm;
    const grad = svg('linearGradient', { id: gid, x1: 0, y1: 1, x2: 0, y2: 0 });
    grad.appendChild(svg('stop', { offset: '0%', 'stop-color': ROLE.total(), 'stop-opacity': .32 }));
    grad.appendChild(svg('stop', { offset: '100%', 'stop-color': ROLE.input(), 'stop-opacity': .95 }));
    defs.appendChild(grad);
    root.appendChild(defs);

    const grid = svg('g');
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i, yy = y(v);
      grid.appendChild(svg('line', { x1: pad.l, x2: W - pad.r, y1: yy, y2: yy,
        stroke: 'currentColor', 'stroke-opacity': i === 0 ? .18 : .07, 'stroke-width': 1 }));
      const t = svg('text', { x: pad.l - 9, y: yy + 3.5, 'text-anchor': 'end',
        'font-size': 10, fill: 'currentColor', 'fill-opacity': .5 });
      t.textContent = fmt(v);
      grid.appendChild(t);
    }
    root.appendChild(grid);

    const bars = svg('g', { class: 'anim-fade' });
    buckets.forEach((b, i) => {
      const x = pad.l + slot * i + (slot - bw) / 2;
      const h = Math.max(b.total > 0 ? 2 : 0, pad.t + ih - y(b.total));
      if (h <= 0) return;
      const r = svg('rect', {
        x: x.toFixed(1), y: (pad.t + ih - h).toFixed(1),
        width: bw.toFixed(1), height: h.toFixed(1), rx: Math.min(3, bw / 3),
        fill: `url(#${gid})`,
      });
      r.style.cursor = 'default';
      r.addEventListener('mousemove', (e) => showTip(
        `<div class="tt-title">${b.label} – ${nextLabel(b, bm)}</div>
        <div class="tt-row"><span>Token 合计</span><b>${fmtExact(b.total)}</b></div>
        <div class="tt-row"><span>输入</span><b>${fmtExact(b.input)}</b></div>
        <div class="tt-row"><span>输出</span><b>${fmtExact(b.output)}</b></div>
        <div class="tt-row"><span>缓存读</span><b>${fmtExact(b.cache_read)}</b></div>
        <div class="tt-row"><span>调用次数</span><b>${fmtExact(b.requests)}</b></div>`,
        e.clientX, e.clientY));
      r.addEventListener('mouseleave', hideTip);
      bars.appendChild(r);
    });
    root.appendChild(bars);

    // x 轴：按粒度决定标注密度，避免 24/48 根柱子标签重叠
    const step = bm === 30 ? 6 : 3;
    buckets.forEach((b, i) => {
      if (b.minute !== 0 || b.hour % step !== 0) return;
      const t = svg('text', {
        x: (pad.l + slot * i + slot / 2).toFixed(1), y: H - 9,
        'text-anchor': 'middle', 'font-size': 10, fill: 'currentColor', 'fill-opacity': .55 });
      t.textContent = `${String(b.hour).padStart(2, '0')}:00`;
      root.appendChild(t);
    });
    host.appendChild(root);
  }

  function nextLabel(b, bm) {
    const m = b.hour * 60 + b.minute + bm;
    return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }

  function renderCharts() {
    const D = S.data; if (!D||!D.summary.records) return;
    const rate = D.config.usd_to_cny;

    $('#trendSub').textContent = `${rangeLabel(D)}${isEn() ? ' · by day' : ' · 按天统计'}`;
    renderTrend($('#trendChart'), D.daily, S.metric);
    renderIntraday(D);

    const top6 = D.tools.slice(0, 6);
    const other = D.tools.slice(6).reduce((a, b) => a + b.total, 0);
    const donutItems = top6.map((t, i) => ({ tool:t.tool, name:toolName(t,t.name), total: t.total, share: t.share,
      color: seriesColor(t.color, i), requests: t.requests }));
    if (other > 0) {
      const grand = D.summary.total || 1;
      donutItems.push({ name: isEn()?'Other tools':'其他工具', total: other, share: (other * 100) / grand,
        color: INK() ? '#96a8a0' : '#94a3b8', requests: D.tools.slice(6).reduce((sum,it)=>sum+(it.requests||0),0) });
    }
    renderDonut($('#donutChart'), $('#donutLegend'), donutItems);

    renderHeatmap($('#heatmap'), D.heatmap, D.data_version);
    const heat=window.TLWorkbench.heatStats(D.heatmap?.days||[]);
    $('#heatSub').textContent = isEn()?`53 weeks · ${heat.active} active days · ${fmtExact(heat.tokens)} tokens`:
      `近 53 周 · 活跃 ${heat.active} 天 · 共 ${fmtExact(heat.tokens)} Token`;

    renderRank($('#toolRank'), D.tools.slice(0, 8).map((t, i) => ({
      name: t.name, total: t.total, share: t.share, color: seriesColor(t.color, i),
      sub: isEn() ? `${fmtExact(t.requests)} calls · ${t.sessions} sessions · ${money(t.cost, rate)}` : `${fmtExact(t.requests)} 次调用 · ${t.sessions} 会话 · ${money(t.cost, rate)}`,
      raw: t,
    })), {
      sub: (it) => it.sub ? `<span>${esc(it.sub)}</span>` : '',
      tip: (it) => `<div class="tt-title">${esc(it.name)}</div>
        <div class="tt-row"><span>Token 合计</span><b>${fmtExact(it.total)}</b></div>
        <div class="tt-row"><span>输入</span><b>${fmtExact(it.raw.input)}</b></div>
        <div class="tt-row"><span>输出</span><b>${fmtExact(it.raw.output)}</b></div>
        <div class="tt-row"><span>缓存读</span><b>${fmtExact(it.raw.cache_read)}</b></div>
        <div class="tt-row"><span>记录费用</span><b>${money(it.raw.cost, D.config.usd_to_cny)}</b></div>`,
    });

    renderRank($('#modelRank'), D.models.slice(0, 8).map((m, i) => ({
      name: m.model, total: m.total, share: m.share, color: palette()[(i + 3) % palette().length],
      sub: isEn() ? `${fmtExact(m.requests)} calls · ${(m.tool_list || []).length} tools` : `${fmtExact(m.requests)} 次 · ${(m.tool_list || []).length} 个工具`,
      raw: m,
    })), {
      sub: (it) => `<span>${esc(it.sub)}</span>`,
      tip: (it) => `<div class="tt-title">${esc(it.name)}</div>
        <div class="tt-row"><span>Token</span><b>${fmtExact(it.total)}</b></div>
        <div class="tt-row"><span>输出</span><b>${fmtExact(it.raw.output)}</b></div>
        <div class="tt-row"><span>记录费用</span><b>${money(it.raw.cost, D.config.usd_to_cny)}</b></div>
        <div class="tt-row"><span>来源工具</span><b>${esc((it.raw.tool_list || []).join(', '))}</b></div>`,
    });

    renderHours($('#hourChart'), D.hourly);

    renderRank($('#projectRank'), D.projects.slice(0, 8).map((p, i) => ({
      name: p.project, total: p.total, share: p.share, color: palette()[(i + 6) % palette().length],
      sub: isEn() ? `${(p.tool_list || []).length} tools · ${p.sessions} sessions · last ${dd(p.last_ts)}` : `${(p.tool_list || []).length} 个工具 · ${p.sessions} 个会话 · 最近 ${dd(p.last_ts)}`,
      raw: p,
    })), {
      sub: (it) => `<span>${esc(it.sub)}</span>`,
      tip: (it) => `<div class="tt-title">${esc(it.name)}</div>
        <div class="tt-row"><span>Token</span><b>${fmtExact(it.total)}</b></div>
        <div class="tt-row"><span>记录费用</span><b>${money(it.raw.cost, D.config.usd_to_cny)}</b></div>
        <div class="tt-row"><span>工具</span><b>${esc((it.raw.tool_list || []).join(', '))}</b></div>`,
    });
  }

  const MOTION_MEDIA = (() => {
    try { return matchMedia('(prefers-reduced-motion: reduce)'); } catch (_) { return null; }
  })();

  // A render starts all its visible metrics together. Rows outside the viewport
  // keep their final values; scrolling never starts a second wave of counters.
  const NUMBER_MOTION_SELECTORS = [
    '[data-countup]', '.countup-value', '.kpi .value', '.kpi .sub',
    '.tool-total', '.tool-meta b', '.tool-foot>span:not(.go)', '.dkpi .value',
    '.cmp-num', '.cmp-delta', '.cmp-name>span:last-child', '.rank-val', '.rank-sub',
    '.rank-row>div:last-child', '.turn-total', '.turn-meta', '.intraday-stat b',
    '.lg-total', '.lg-sub b', '.ic-value', '.ic-desc', '.cs-row b', '.src-kv b', '.src-kpi b',
    '.tbl td.num', '.manage-stats article>b', '.manage-stats article>small',
    '.manage-preview>p', '#budgetMeta .rowline b', '#budgetMeta .rowline>span:last-child',
    '#heatSub', '.legend .vv',
  ].join(',');
  const NUMBER_MOTION_DURATION = 240;
  function motionEnabled() {
    return !(MOTION_MEDIA && MOTION_MEDIA.matches) && readBoolPref('motion', false);
  }
  const numberMotionNodes = new WeakMap(), numberMotionTexts = new WeakMap();
  const activeNumberMotions = new Set(), numberMotionBatches = new WeakMap();
  const numberMotionFormats = new Map();
  let numberMotionFrame = 0;

  function numberMotionFormatter(decimals, grouped) {
    const locale = isEn() ? 'en-US' : 'zh-CN';
    const precision = Math.min(20, decimals), key = `${locale}:${precision}:${grouped}`;
    if (!numberMotionFormats.has(key)) {
      if (numberMotionFormats.size >= 64) numberMotionFormats.delete(numberMotionFormats.keys().next().value);
      numberMotionFormats.set(key, new Intl.NumberFormat(locale, {
        minimumFractionDigits:precision, maximumFractionDigits:precision, useGrouping:grouped,
      }));
    }
    return numberMotionFormats.get(key);
  }

  function numberScope(node) {
    return {view:node.closest('.view'), drawer:node.closest('.drawer'), panel:node.closest('.iq-panel')};
  }
  function numberScopeActive(node, scope = numberScope(node)) {
    return node.isConnected && (!scope.view || scope.view.classList.contains('active')) &&
      (!scope.drawer || scope.drawer.classList.contains('on')) &&
      (!scope.panel || scope.panel.classList.contains('active'));
  }
  function finishNumberMotion(motion, completed = true) {
    if (motion.status === 'running') motion.finish();
    motion.status = completed ? 'done' : 'cancelled';
    motion.node.dataset.numberMotion = motion.status;
    motion.signature = motion.node.textContent;
    activeNumberMotions.delete(motion);
  }
  function pruneNumberMotions() {
    for (const motion of activeNumberMotions) {
      if (!numberScopeActive(motion.node, motion.scope)) finishNumberMotion(motion, false);
    }
  }
  function registerNumberMotion(node, render, finish, parts, scope = numberScope(node), visible = true) {
    const previous = numberMotionNodes.get(node);
    if (previous && activeNumberMotions.has(previous)) finishNumberMotion(previous, false);
    const batchRoot = scope.panel || scope.drawer || scope.view || node;
    let batch = numberMotionBatches.get(batchRoot);
    if (!batch || (batch.start != null && performance.now() - batch.start >= NUMBER_MOTION_DURATION)) {
      batch = {start:null}; numberMotionBatches.set(batchRoot, batch);
    }
    const motion = {node, render, finish, parts, scope, batch, status:visible ? 'running' : 'done', signature:node.textContent};
    numberMotionNodes.set(node, motion);
    if (parts) parts.forEach((part) => numberMotionTexts.set(part.node, {motion, text:part.text}));
    node.dataset.numberMotion = motion.status;
    if (!visible || !numberScopeActive(node, scope)) { motion.status = 'done'; node.dataset.numberMotion = 'done'; return; }
    activeNumberMotions.add(motion);
    motion.render(0);
    scheduleNumberMotions();
  }
  function runNumberMotions(now) {
    numberMotionFrame = 0;
    if (uiHidden() || !motionEnabled()) { stopNumberMotions(); return; }
    for (const motion of activeNumberMotions) {
      if (!numberScopeActive(motion.node, motion.scope)) { finishNumberMotion(motion, false); continue; }
      if (motion.batch.start == null) motion.batch.start = now;
      const p = Math.min(1, (now - motion.batch.start) / NUMBER_MOTION_DURATION);
      if (p === 1) finishNumberMotion(motion);
      else motion.render(1 - Math.pow(1 - p, 3));
    }
    scheduleNumberMotions();
  }
  function scheduleNumberMotions() {
    if (!numberMotionFrame && activeNumberMotions.size) {
      numberMotionFrame = requestAnimationFrame(runNumberMotions);
    }
  }
  function stopNumberMotions() {
    if (numberMotionFrame) cancelAnimationFrame(numberMotionFrame);
    numberMotionFrame = 0;
    for (const motion of activeNumberMotions) finishNumberMotion(motion, false);
  }
  function syncNumberMotions() {
    if (uiHidden() || !motionEnabled()) stopNumberMotions();
    else pruneNumberMotions();
  }
  function numericTextParts(node) {
    const parts = [];
    function visit(parent) {
      for (const child of parent.childNodes || []) {
        if (child.nodeType === 1) {
          if (!child.matches('input,textarea,select,option,code,pre,time,[data-no-countup]')) visit(child);
          continue;
        }
        if (child.nodeType !== 3) continue;
        const text = child.nodeValue || '', owner = numberMotionTexts.get(child);
        if (owner && (activeNumberMotions.has(owner.motion) || (owner.motion.status === 'done' && owner.text === text))) continue;
        const protectedRanges = Array.from(text.matchAll(/\b\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?|\b\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}月(?:\d{1,2}日)?|\d{1,2}日/g),
          (match) => [match.index, match.index + match[0].length]);
        const segments = [];
        for (const match of text.matchAll(/[-+]?\d+(?:,\d{3})*(?:\.\d+)?/g)) {
          const start = match.index, end = start + match[0].length;
          // Model IDs, version strings, dates and times are labels, not metrics.
          if (protectedRanges.some(([a,b]) => start < b && end > a)) continue;
          if (/[A-Za-z0-9_]/.test(text[start - 1] || '')) continue;
          const tail = text.slice(end);
          if (/^[A-Za-z_]/.test(tail) && !/^(?:[KMB]|ms|s|tokens?)\b/.test(tail)) continue;
          const raw = match[0].replace(/,/g, ''), target = Number(raw);
          if (!Number.isFinite(target)) continue;
          const decimals = (raw.split('.')[1] || '').length;
          const formatter = numberMotionFormatter(decimals, match[0].includes(','));
          const plus = raw[0] === '+';
          segments.push({start, end, target, format:(value) => (plus ? '+' : '') + formatter.format(value === 0 ? 0 : value)});
        }
        if (!segments.length || !segments.some((segment) => segment.target !== 0)) continue;
        parts.push({node:child, text, segments});
      }
    }
    visit(node);
    return parts;
  }
  function animateKpiValue(node, target, format) {
    node.innerHTML = format(target);
    if (!motionEnabled() || uiHidden()) return;
    registerNumberMotion(node, (progress) => { node.innerHTML = format(target * progress); },
      () => { node.innerHTML = format(target); });
  }
  function animateNumericElements(root, replay = false) {
    if (!root || !root.querySelectorAll) return;
    pruneNumberMotions();
    if (!motionEnabled() || uiHidden()) { stopNumberMotions(); return; }
    const nodes = Array.from(root.querySelectorAll(NUMBER_MOTION_SELECTORS)).filter(node=>!node.closest('table'));
    if (root.matches && root.matches(NUMBER_MOTION_SELECTORS)) nodes.unshift(root);
    const prepared = [], clipRects = new Map(), groupRects = new Map(), claimed = new Set();
    const excludedGroups = new Set(), belowViewportTables = new Set();
    if (replay) {
      const scope = numberScope(root);
      numberMotionBatches.delete(scope.panel || scope.drawer || scope.view || root);
    }
    // Complete all geometry reads before changing any numeric text. This is a
    // single render-time visibility snapshot, never a scroll listener/observer.
    const viewport = {top:0, left:0, right:window.innerWidth || Infinity, bottom:window.innerHeight || Infinity};
    for (const node of nodes) {
      if(prepared.length>=16) break;
      if (node.closest('input,textarea,select,option,code,pre,time,[data-no-countup],thead')) continue;
      const scope = numberScope(node);
      if (!numberScopeActive(node, scope)) continue;
      const group = node.closest('tbody tr,.tool-card,.src-card,.kpi,.ic-card');
      if(group && excludedGroups.has(group))continue;
      const tbody = group?.parentElement?.tagName === 'TBODY' ? group.parentElement : null;
      if (tbody && belowViewportTables.has(tbody)) continue;
      const clip=node.closest('.table-wrap') || node.closest('.drawer-body') || node.closest('.scroll');
      if(clip && !clipRects.has(clip))clipRects.set(clip,clip.getBoundingClientRect());
      const bounds=clip ? clipRects.get(clip) : viewport;
      if(group && !groupRects.has(group))groupRects.set(group,group.getBoundingClientRect());
      const rect=group ? groupRects.get(group) : node.getBoundingClientRect();
      // Rows are vertically ordered. Measuring every offscreen row defeats
      // content-visibility and forces layout of the entire page of records.
      if (tbody && rect.top >= Math.min(viewport.bottom,bounds.bottom)) {
        belowViewportTables.add(tbody);continue;
      }
      const visible=rect.width>0 && rect.height>0 &&
        rect.bottom>Math.max(viewport.top,bounds.top) && rect.top<Math.min(viewport.bottom,bounds.bottom) &&
        rect.right>Math.max(viewport.left,bounds.left) && rect.left<Math.min(viewport.right,bounds.right);
      if(!visible){if(group)excludedGroups.add(group);continue;}
      const previous = numberMotionNodes.get(node);
      if (previous && (activeNumberMotions.has(previous) || (!replay && previous.status === 'done' && previous.signature === node.textContent))) continue;
      let render, finish, parts;
      if (previous && previous.signature === node.textContent &&
          (!previous.parts || previous.parts.every(part => part.node.isConnected && node.contains(part.node)))) {
        ({render, finish, parts} = previous);
        if (parts && parts.some(part => claimed.has(part.node))) continue;
      } else {
        parts = numericTextParts(node).filter(part => !claimed.has(part.node));
        if (!parts.length) continue;
        render = (progress) => parts.forEach((part) => {
          let value = '', from = 0;
          for (const segment of part.segments) {
            value += part.text.slice(from, segment.start) + segment.format(segment.target * progress);
            from = segment.end;
          }
          part.node.nodeValue = value + part.text.slice(from);
        });
        finish = () => parts.forEach((part) => { part.node.nodeValue = part.text; });
      }
      if (parts) parts.forEach(part => claimed.add(part.node));
      prepared.push({node, render, finish, parts, scope, visible});
    }
    // Overlapping selectors have already claimed their text during the read
    // phase, so each nested currency/token value gets only one writer.
    for (const item of prepared) {
      registerNumberMotion(item.node, item.render, item.finish, item.parts, item.scope, item.visible);
    }
  }
  // manage.js shares this short, single-rAF batch with the other views.
  window.TLMotion = { animate: animateNumericElements, replay:root => animateNumericElements(root, true), sync:syncNumberMotions };
  document.addEventListener('visibilitychange', syncNumberMotions);
  if (MOTION_MEDIA && MOTION_MEDIA.addEventListener) MOTION_MEDIA.addEventListener('change', syncNumberMotions);

  /* ======================================================================
     工具视图
     ====================================================================== */
  function renderTools() {
    const D = S.data, host = $('#toolsGrid');
    const cards = [];
    const rate = D.config.usd_to_cny;
    const trend = D.tool_trend || { tools: [], series: {} };
    const seriesDays = (D.daily || []).map((d) => d.day);

    D.tools.forEach((t, i) => {
      const card = el('button', 'tool-card');
      card.type='button';
      const vals = trend.series[t.tool]
        ? seriesDays.map((d) => (trend.series[t.tool] || {})[d] || 0) : [];
      // 卡片强调色统一走 seriesColor：非水墨主题保留厂商品牌色，
      // 水墨主题换成国画色，避免整页出现与纸墨冲突的霓虹色。
      const accent = INK() ? seriesColor(t.color, i) : t.color;
      card.innerHTML = `
        <div class="tool-head">
          <div class="tool-glyph">${window.TLSourceIcons?window.TLSourceIcons.html(t.tool,t.glyph):esc(t.glyph||'?')}</div>
          <div style="flex:1;min-width:0">
            <div class="tool-name">${esc(toolName(t, t.tool || t.name))}</div>
            <div class="tool-vendor">${esc(isEn() && t.vendor_en ? t.vendor_en : (t.vendor || ''))}${(() => {
              const cat = (isEn() && t.category_label_en) ? t.category_label_en : t.category_label;
              return cat ? (t.vendor?' · ':'') + cat : '';
            })()}</div>
          </div>
          ${sparkline(vals, accent)}
        </div>
        <div class="tool-total" title="${fmtExact(t.total)} tokens">${fmt(t.total)}<span class="unit">tokens</span></div>
        <div class="tool-cache-note">${isEn() ? 'Cache read' : '缓存读'} <b title="${fmtExact(t.cache_read)}">${fmt(t.cache_read)}</b><span>·</span>${isEn() ? 'Write' : '缓存写'} <b title="${fmtExact(t.cache_write)}">${fmt(t.cache_write)}</b></div>
        <div class="tool-meta">
          <div>${isEn() ? 'Input' : '输入'}<b>${fmt(t.input)}</b></div>
          <div>${isEn() ? 'Output' : '输出'}<b>${fmt(t.output)}</b></div>
          <div title="${esc(window.TLUsage.cacheTitle(t, isEn()))}">${isEn() ? 'Cache hit rate' : '缓存命中率'}<b class="metric-cache">${window.TLUsage.cacheLabel(t, isEn())}</b></div>
        </div>
        <div class="tool-meta" style="margin-top:9px">
          <div>${isEn() ? 'Calls' : '调用'}<b>${fmtExact(t.requests)}</b></div>
          <div>${isEn() ? 'Sessions' : '会话'}<b>${fmtExact(t.sessions)}</b></div>
          <div title="${esc(money(t.cost, rate))}">${isEn() ? 'Recorded cost' : '记录费用'}<b>${displayMoney(t.cost)}</b></div>
        </div>
        <div class="tool-foot">
          <span title="${isEn() ? 'Average tokens per call' : '平均每次调用的 Token 用量'}">${averageLabel(t)} / ${isEn() ? 'call' : '次'}</span>
          <span class="chip"><span class="sw" style="background:${t.color}"></span>${isEn() ? `${t.models} models` : `${t.models} 个模型`}</span>
          <span class="go" style="color:var(--accent);font-weight:600">${isEn() ? 'View records →' : '查看流水 →'}</span>
        </div>`;
      card.title = isEn() ? 'Click to view this tool’s records' : '点击查看该工具的调用流水';
      card.onclick = () => {
        navigateWithContext('records', {tool:t.tool,model:'',project:'',query:'',project_paths:''});
      };
      cards.push(card);
    });
    if (!cards.length) host.innerHTML = '<div class="empty">该时间范围内暂无工具用量</div>';
    else chunkMount(host, cards, undefined, () => animateNumericElements(host));
  }

  /* ======================================================================
     表格
     ====================================================================== */
  const tablePages = new Map();
  const displayMoney = value => {
    const currency = window.TLMoney?.currency() || (isEn() ? 'USD' : 'CNY');
    const displayed = Number(value) * (currency === 'CNY' ? Number(S.data?.config?.usd_to_cny || 7.2) : 1);
    return window.TLMoney?.format(value, {precision: displayed > 0 && displayed < 0.01 ? 6 : 2}) ?? money(value);
  };
  const averageLabel = row => {
    const value = window.TLUsage.averageTokens(row);
    return value == null ? '—' : fmtExact(Math.round(value));
  };
  function cacheCell(row, detail = true) {
    const ratio = window.TLUsage.cacheRatio(row);
    return `<span class="cache-metric${ratio === null ? ' is-unavailable' : ''}" title="${esc(window.TLUsage.cacheTitle(row, isEn()))}">
      <b>${window.TLUsage.cacheLabel(row, isEn())}</b>
      <span class="cache-track" aria-hidden="true"><i style="width:${ratio === null ? 0 : (ratio * 100).toFixed(2)}%"></i></span>
      ${detail ? `<small>${isEn() ? 'Read' : '缓存读'} ${fmtExact(row.cache_read || 0)}</small>` : ''}</span>`;
  }
  function identityPath(value, fallback) {
    const full = String(value || fallback || (isEn() ? 'Unassigned' : '未标注项目'));
    const clean = full.replace(/\\/g, '/').replace(/\/$/, '');
    const name = clean.split('/').filter(Boolean).pop() || full;
    return `<span class="data-identity" data-no-translate title="${esc(full)}"><b>${esc(name)}</b>${full !== name ? `<small>${esc(full)}</small>` : ''}</span>`;
  }
  function toolNames(values) {
    return (values || []).map(key => toolName(S.data?.tool_meta?.[key], key)).join(' · ');
  }
  function renderScopeMetrics(table, caption) {
    let host = document.getElementById(table.id + 'Metrics');
    if (!host) { host = el('div', 'scope-metrics'); host.id = table.id + 'Metrics'; table.parentElement.before(host); }
    const s = S.data?.summary || {};
    host.innerHTML = `<span class="scope-metrics-label">${caption}</span>
      <span>${isEn() ? 'Input tokens' : '全部输入'} <b title="${fmtExact(window.TLUsage.inputTotal(s) || 0)}">${fmt(window.TLUsage.inputTotal(s) || 0)}</b></span>
      <span title="${esc(window.TLUsage.cacheTitle(s, isEn()))}">${isEn() ? 'Cache hit rate' : '缓存命中率'} <b>${window.TLUsage.cacheLabel(s, isEn())}</b></span>
      <span>${isEn() ? 'Tokens / call' : '均次消耗'} <b>${averageLabel(s)}</b></span>`;
  }

  function tablePage(key) {
    const scope = S.range + ':' + ((S.data || {}).tool || '');
    let state = tablePages.get(key);
    if (!state) {
      state = {page: 1, size: 20, request: 0};
      tablePages.set(key, state);
    }
    if (state.scope !== scope) {
      state.scope = scope; state.page = 1; state.cacheKey = null;
    }
    return state;
  }

  function drawPager(host, {total, size, page, count, onPage, onSize}) {
    const pages = Math.max(1, Math.ceil(total / size));
    host.innerHTML = '';
    host.setAttribute('role', 'navigation');
    host.setAttribute('aria-label', isEn() ? 'Table pagination' : '表格分页');
    const first = total ? (page - 1) * size + 1 : 0;
    host.append(el('span', 'pager-info', isEn()
      ? `${fmtExact(first)}–${fmtExact(first ? first + count - 1 : 0)} of ${fmtExact(total)} records`
      : `第 ${fmtExact(first)}–${fmtExact(first ? first + count - 1 : 0)} 条 / 共 ${fmtExact(total)} 条`));
    const sizeLabel = el('label', 'pager-size', isEn() ? 'Rows' : '每页');
    const select = el('select', 'input sm');
    select.setAttribute('aria-label', isEn() ? 'Rows per page' : '每页条数');
    [...new Set([20, 50, 100, 200, size])].sort((a, b) => a - b).forEach(value => {
      const option = el('option', '', String(value));
      option.value = String(value); option.selected = value === size; select.append(option);
    });
    select.onchange = () => onSize(Number(select.value));
    sizeLabel.append(select); host.append(sizeLabel);
    const controls = el('div', 'pager-pages');
    const button = (label, target, disabled, current = false) => {
      const node = el('button', current ? 'btn btn-primary pager-page' : 'btn btn-ghost pager-page', label);
      node.type = 'button'; node.disabled = disabled;
      if (current) node.setAttribute('aria-current', 'page');
      node.onclick = () => onPage(target); return node;
    };
    controls.append(button(isEn() ? '‹ Previous' : '‹ 上一页', page - 1, page <= 1));
    const marks = pages <= 7 ? Array.from({length: pages}, (_, i) => i + 1)
      : [...new Set([1, pages, page - 1, page, page + 1])].filter(p => p >= 1 && p <= pages).sort((a, b) => a - b);
    let last = 0;
    for (const target of marks) {
      if (target - last > 1) controls.append(el('span', 'pager-gap', '…'));
      const node = button(String(target), target, false, target === page);
      node.title = isEn() ? `Go to page ${target}` : `跳到第 ${target} 页`;
      controls.append(node); last = target;
    }
    controls.append(button(isEn() ? 'Next ›' : '下一页 ›', page + 1, page >= pages));
    host.append(controls);
    if (pages > 1) {
      const jump = el('form', 'pager-jump');
      const input = el('input', 'input sm pager-jump-input');
      input.type = 'number'; input.min = '1'; input.max = String(pages); input.value = String(page);
      input.setAttribute('aria-label', isEn() ? 'Jump to page' : '跳转到页码');
      const label = el('label', '', isEn() ? 'Page ' : '跳至 '); label.append(input);
      jump.append(label, el('span', 'pager-summary', `/ ${pages}`));
      const submit = el('button', 'btn btn-ghost', isEn() ? 'Go' : '跳转'); submit.type = 'submit'; jump.append(submit);
      jump.onsubmit = event => {
        event.preventDefault();
        const value = Math.trunc(Number(input.value));
        if (Number.isFinite(value)) onPage(Math.min(pages, Math.max(1, value)));
      };
      host.append(jump);
    }
  }

  function mountTablePagers(table, state, total, count, render) {
    const wrap = table.parentElement;
    let top = document.getElementById(table.id + 'PagerTop');
    let bottom = document.getElementById(table.id + 'Pager');
    if (!top) { top = el('div', 'pager pager-top'); top.id = table.id + 'PagerTop'; wrap.before(top); }
    if (!bottom) { bottom = el('div', 'pager'); bottom.id = table.id + 'Pager'; wrap.after(bottom); }
    top.hidden = false;
    const go = value => {
      if (value === state.page) return;
      state.page = value; state.scroll = true; render();
    };
    const size = value => { state.size = value; state.page = 1; state.scroll = true; render(); };
    for (const host of [top, bottom]) {
      drawPager(host, {total, size: state.size, page: state.page, count, onPage: go, onSize: size});
    }
    bottom.hidden = total <= state.size;
    if (state.scroll) { top.scrollIntoView({block: 'start'}); state.scroll = false; }
    if (window.TLResponsive) window.TLResponsive.apply(table);
    animateNumericElements(table);
    if (table.id !== 'ledgerTable') restoreScroll();
    saveCurrentNavigation();
  }

  async function rankingPage(kind) {
    const state = tablePage(kind), epoch = S.epoch;
    const key = `${epoch}:${state.page}:${state.size}`;
    if (state.cacheKey === key) return state;
    const request = ++state.request;
    const table = $('#' + ({models: 'modelTable', projects: 'projectTable', sessions: 'sessionTable'}[kind]));
    table.setAttribute('aria-busy', 'true');
    const params = new URLSearchParams({kind, range: S.range, limit: state.size, offset: (state.page - 1) * state.size});
    if ((S.data || {}).tool) params.set('tool', S.data.tool);
    try {
      const response = await api('/api/rankings?' + params);
      if (request !== state.request || epoch !== S.epoch) return null;
      state.rows = response.rows; state.total = response.total;
      state.size = response.limit; state.page = Math.floor(response.offset / state.size) + 1;
      state.cacheKey = `${epoch}:${state.page}:${state.size}`;
      return state;
    } catch (error) {
      if (request === state.request && epoch === S.epoch) {
        delete S.rendered[kind];
        toast((isEn() ? 'List failed: ' : '列表加载失败：') + error.message, 'err');
        table.innerHTML = `<tbody><tr><td class="mut">${isEn() ? 'Unable to load this list. Open the page again to retry.' : '列表加载失败，请重新打开页面重试。'}</td></tr></tbody>`;
        for (const suffix of ['PagerTop', 'Pager']) {
          const pager = document.getElementById(table.id + suffix); if (pager) pager.hidden = true;
        }
      }
      return null;
    } finally {
      if (request === state.request) table.removeAttribute('aria-busy');
    }
  }

  async function renderModelTable() {
    const page = await rankingPage('models'); if (!page) return;
    const t = $('#modelTable'), shown = page.rows;
    t.classList.add('data-table', 'model-ranking');
    let html = `<colgroup><col style="width:23%"><col style="width:14%"><col style="width:13%"><col style="width:13%"><col style="width:10%"><col style="width:12%"><col style="width:15%"></colgroup>
      <thead><tr><th>${isEn() ? 'Model / tools' : '模型 / 工具'}</th>
        <th class="num">${isEn() ? 'Tokens / share' : '用量 / 占比'}</th>
        <th class="num">${isEn() ? 'Input / output' : '输入 / 输出'}</th>
        <th class="num" title="${esc(window.TLUsage.cacheTitle({input_total:1, cache_read:0}, isEn()))}">${isEn() ? 'Cache hit rate' : '缓存命中率'}</th>
        <th class="num">${isEn() ? 'Known cost' : '已计价费用'}</th>
        <th class="num">${isEn() ? 'Calls' : '调用'}<small>${isEn() ? 'Avg tokens / call' : '均次消耗'}</small></th>
        <th class="cell-actions">${isEn() ? 'Actions' : '操作'}</th></tr></thead><tbody>`;
    shown.forEach((m, i) => {
      html += `<tr>
        <td class="cell-identity" data-no-translate><span class="data-identity" title="${esc(m.model)}"><b>${esc(m.model)}</b><small>${esc(toolNames(m.tool_list))}</small></span></td>
        <td class="num"><strong>${fmtExact(m.total)}</strong><small class="share-caption">${Number(m.share || 0).toFixed(2)}% <i style="--share:${Math.min(100, m.share || 0)}%"></i></small></td>
        <td class="num"><span class="data-pair"><b>${fmtExact(m.input)}</b><small>${isEn() ? 'Out' : '输出'} ${fmtExact(m.output)}</small></span></td>
        <td class="num">${cacheCell(m)}</td>
        <td class="num" title="${esc(money(m.cost))}">${displayMoney(m.cost)}</td>
        <td class="num"><span class="data-pair"><b>${fmtExact(m.requests)}</b><small title="${isEn() ? 'Average tokens per call' : '平均每次调用的 Token 用量'}">${averageLabel(m)} / ${isEn() ? 'call' : '次'}</small></span></td>
        <td class="cell-actions">${contextRowActions('model', i)}</td></tr>`;
    });
    if (!shown.length) html += `<tr><td colspan="7" class="mut">${isEn() ? 'No models in this date range.' : '当前时间范围内没有模型用量。'}</td></tr>`;
    t.innerHTML = html + '</tbody>';
    renderScopeMetrics(t, isEn() ? 'Selected scope' : '当前范围');
    bindContextRowActions(t, shown, 'model');
    mountTablePagers(t, page, page.total, shown.length, renderModelTable);
  }

  function contextRowActions(kind,index) {
    return `<div class="row-context-actions"><button type="button" class="btn btn-ghost btn-xs" data-context-row="${index}" data-context-target="records">${isEn()?'Records':'查看明细'}</button>`+
      (featureEnabled('nav_assistant')?`<button type="button" class="btn btn-ghost btn-xs" data-context-row="${index}" data-context-target="assistant">${isEn()?'Analyze':'分析'}</button>`:'')+'</div>';
  }
  function bindContextRowActions(table, rows, kind) {
    table.onclick=event=>{
      const button=event.target.closest('[data-context-row]');if(!button)return;
      const row=rows[Number(button.dataset.contextRow)];if(!row)return;
      navigateWithContext(button.dataset.contextTarget,{model:kind==='model'?row.model:'',
        project:kind==='project'?(row.owner_id||row.project):'',tool:S.data?.tool || '',query:'',project_paths:'',from:'',to:''});
    };
  }

  /* ---------------- 计费明细 ----------------
     把「估算成本」一个数字展开成可核对的账单：单价（USD / 百万 token）
     × 用量 = 金额，四类计费项分别列出，再给一行小计。这样用户能自己
     验算，也能看出钱主要花在输入、输出还是缓存上。 */
  async function renderLedger() {
    const D = S.data, t = $('#ledgerTable');
    if (!t) return;
    t.classList.add('data-table', 'ledger-data-table');
    const page = tablePage('ledger'), epoch = S.epoch;
    let L = D.ledger;
    const total = Number(L?.total ?? L?.items?.length ?? 0);
    page.page = Math.min(page.page, Math.max(1, Math.ceil(total / page.size)));
    if (L?.paged) {
      const key = `${epoch}:${page.page}:${page.size}`;
      if (page.cacheKey !== key) {
        const request = ++page.request;
        t.setAttribute('aria-busy', 'true');
        const params = new URLSearchParams({range:S.range, limit:page.size, offset:(page.page - 1) * page.size});
        if (D.tool) params.set('tool', D.tool);
        try {
          const result = await api('/api/ledger?' + params);
          if (request !== page.request || epoch !== S.epoch) return;
          L = D.ledger = result;
          page.page = Math.floor(result.offset / result.limit) + 1;
          page.size = result.limit;
          page.cacheKey = `${epoch}:${page.page}:${page.size}`;
        } catch (error) {
          if (request === page.request && epoch === S.epoch) {
            // 计费明细失败时「按模型」整体算未完成：离开再回来要重新请求。
            delete S.rendered.models;
            page.cacheKey = null;
            toast((isEn() ? 'Ledger failed: ' : '计费明细加载失败：') + error.message, 'err');
            t.innerHTML = `<tbody><tr><td colspan="7" class="mut" style="text-align:center;padding:26px 12px">${isEn()
              ? 'Unable to load the billing ledger.'
              : '计费明细加载失败。'} <button type="button" class="btn btn-ghost btn-xs" data-ledger-retry>${isEn() ? 'Retry' : '重试'}</button></td></tr></tbody>`;
            t.onclick = (event) => {
              if (event.target.closest('[data-ledger-retry]')) renderLedger();
            };
            for (const suffix of ['PagerTop', 'Pager']) {
              const pager = document.getElementById(t.id + suffix); if (pager) pager.hidden = true;
            }
          }
          return;
        } finally {
          if (request === page.request) t.removeAttribute('aria-busy');
        }
      }
    }
    if (!L || !L.items || !L.items.length) {
      t.innerHTML = '<tbody><tr><td class="mut" style="text-align:center;padding:26px 12px">当前时间范围内没有可计费的调用记录</td></tr></tbody>';
      const n0 = $('#ledgerNote'); if (n0) n0.textContent = '';
      page.page = 1;
      mountTablePagers(t, page, 0, 0, renderLedger);
      return;
    }
    const cny = S.ledgerCur === 'cny';
    const rate = L.totals.rate || D.config.usd_to_cny || 7.2;
    // 单价用固定小数位，避免 0.075 被显示成 0.08 而无法核对
    const price = (v) => {
      if (v == null) return '—';
      const n = cny ? v * rate : v;
      if (!n) return cny ? '¥0' : '$0';
      const s = n >= 1 ? n.toFixed(2) : (n >= 0.01 ? n.toFixed(3) : n.toFixed(4));
      return (cny ? '¥' : '$') + s;
    };
    const amt = (v) => {
      if (v == null) return '—';
      const n = cny ? v * rate : v;
      if (!n) return cny ? '¥0.00' : '$0.00';
      if (n < 0.005) return (cny ? '¥' : '$') + n.toFixed(4);
      return (cny ? '¥' : '$') + n.toFixed(2);
    };
    // 每一行是可展开的：主行给模型与小计，子行拆四个计费项
    const tModel = isEn() ? 'Model' : '模型';
    const tCalls = isEn() ? 'Calls' : '调用';
    const tInput = isEn() ? 'Input' : '输入';
    const tOutput = isEn() ? 'Output' : '输出';
    const tRead = isEn() ? 'Cache read' : '缓存读';
    const tWrite = isEn() ? 'Cache write' : '缓存写';
    const tSub = isEn() ? 'Subtotal' : '小计';
    const fExpr = isEn() ? 'unit price × usage' : '单价 × 用量';
    let html = `<thead><tr>
      <th>${tModel}</th>
      <th class="num">${tCalls}</th>
      <th class="num" title="${tInput} ${isEn() ? 'unit price / usage' : '单价 / 用量'}">${tInput} <span class="lg-k">${fExpr}</span></th>
      <th class="num">${tOutput} <span class="lg-k">${fExpr}</span></th>
      <th class="num">${tRead} <span class="lg-k">${fExpr}</span></th>
      <th class="num">${tWrite} <span class="lg-k">${fExpr}</span></th>
      <th class="num">${tSub}</th>
    </tr></thead><tbody>`;
    const ledgerItems = L.paged ? L.items : L.items.slice((page.page - 1) * page.size, page.page * page.size);
    ledgerItems.forEach((it) => {
      const p = it.price, b = it.tokens_by, a = it.amount;
      // 未收录的模型在别处一律按 0 计入成本（estimate_cost 的行为）。
      // 账单上如果写成"$1.00 × 500,000 = $0.00"，算术就是错的，所以这里
      // 明确显示"未计价"，保证本页合计与总览的估算成本始终对得上。
      const known = it.priced, partial = !!it.partial_price, tiered = !!it.tiered_price;
      // 手动单价：价目表跟不上厂商调价 / 中转站价格不同，允许逐模型覆盖。
      // AI 助手核验过的参考价同样存在 price_versions 里，但它不是手工价，
      // 标签必须区分开，否则用户会以为自己填过这个价。
      const custom = it.custom_price;
      const sourced = custom && String(it.price_source || '').startsWith('assistant-');
      const warn = tiered ? `<span class="lg-custom" title="${isEn()?'Rates are weighted across request pricing tiers':'每次请求按上下文或时段匹配价格，表内为加权单价'}">${isEn()?'Tiered price':'分档价格'}</span>` : partial ? `<span class="lg-warn" title="${esc(it.price_source||'')}">${isEn()?'Partial price':'部分单价'}</span>` : known ? (custom
        ? `<span class="lg-custom" title="${esc(it.price_source || '')}">${sourced
            ? (isEn() ? 'Reference price' : '核验参考价')
            : (isEn() ? 'Custom' : '自定义价')}</span>`
        : '') : `<span class="lg-warn" title="${isEn()
          ? 'This model is not in the price list, so it is excluded from the estimated cost'
          : '价目表未收录该模型，未计入估算成本'}">${isEn() ? 'Not priced' : '未计价'}</span>`;
      const pv = (v) => (known || partial ? price(v) : '—');
      const av = (v) => (known || partial ? amt(v) : '—');
      html += `<tr class="lg-row">
        <td><button class="lg-edit" data-model="${esc(it.model)}" data-no-translate title="${isEn()
            ? 'Edit unit price for this model'
            : '编辑该模型的单价'}"><b>${esc(it.model)}</b></button>${warn}
          <div class="lg-total">${isEn() ? 'Total' : '合计'} ${fmtExact(it.tokens)} tokens</div><small class="ledger-cache" title="${esc(window.TLUsage.cacheTitle(b, isEn()))}">${isEn() ? 'Cache hit' : '缓存命中'} ${window.TLUsage.cacheLabel(b, isEn())}</small></td>
        <td class="num mut">${fmtExact(it.requests)}</td>
        <td class="num"><span class="lg-p">${pv(p.input)}</span><span class="lg-x">×</span>
          <span class="mut">${fmtExact(b.input)}</span><span class="lg-eq">=</span>
          <b>${av(a.input)}</b></td>
        <td class="num"><span class="lg-p">${pv(p.output)}</span><span class="lg-x">×</span>
          <span class="mut">${fmtExact(b.output)}</span><span class="lg-eq">=</span>
          <b>${av(a.output)}</b></td>
        <td class="num"><span class="lg-p">${pv(p.cache_read)}</span><span class="lg-x">×</span>
          <span class="mut">${fmtExact(b.cache_read)}</span><span class="lg-eq">=</span>
          <b>${av(a.cache_read)}</b></td>
        <td class="num"><span class="lg-p">${pv(p.cache_write)}</span><span class="lg-x">×</span>
          <span class="mut">${fmtExact(b.cache_write)}</span><span class="lg-eq">=</span>
          <b>${av(a.cache_write)}</b></td>
        <td class="num lg-sub"><b>${known||partial ? (cny ? '¥' + it.subtotal_cny.toFixed(2) : '$' + it.subtotal.toFixed(2)) : (isEn()?'Unknown':'未知')}</b>${!known&&partial?`<small>${isEn()?'Known rates only':'仅已知费项'}</small>`:''}</td>
      </tr>`;
    });
    // 合计覆盖完整计费数据，与当前选页无关。
    const T = L.totals;
    const R = L.reconciliation;
    html += `<tr class="lg-foot">
      <td><b>${isEn() ? 'Total' : '合计'}</b><div class="lg-total">${fmtExact(T.tokens)} tokens · ${fmtExact(T.requests)}${isEn() ? ' calls' : ' 次调用'}</div></td>
      <td class="num mut">${fmtExact(T.requests)}</td>
      <td class="num"><b>${amt(T.input)}</b></td>
      <td class="num"><b>${amt(T.output)}</b></td>
      <td class="num"><b>${amt(T.cache_read)}</b></td>
      <td class="num"><b>${amt(T.cache_write)}</b></td>
      <td class="num lg-sub"><b>${cny ? '¥' + T.cost_cny.toFixed(2) : '$' + T.cost.toFixed(2)}</b></td>
    </tr>`;
    // 对账行：明细是按价目表重算的，总览是账单里记录的实际花费，
    // 两者不等时必须说清楚差在哪，否则用户会以为算错了。
    if (R && Math.abs(R.delta) >= 0.01) {
      const it_ = cny ? '¥' + (R.itemized * rate).toFixed(2) : '$' + R.itemized.toFixed(2);
      const su = cny ? '¥' + (R.summary_cost * rate).toFixed(2) : '$' + R.summary_cost.toFixed(2);
      const dl = cny ? '¥' + (R.delta * rate).toFixed(2) : '$' + R.delta.toFixed(2);
      html += `<tr class="lg-recon"><td colspan="7">
        <i class="ico i-info"></i>${isEn()
          ? `This table uses the current price list: <b>${it_}</b>. The overview’s recorded cost
             keeps each record’s collected amount: <b>${su}</b>; difference <b>${dl}</b>.
             Actual bills, past price versions, subscriptions or reseller discounts can differ.
             See Cost management for cost types and unpriced usage.`
          : `本表按价目表逐项重算：<b>${it_}</b>；
             总览「记录费用」保留每条记录采集时的金额：<b>${su}</b>；差额 <b>${dl}</b>。
             实际账单、历史价格、订阅或中转折扣均可能产生差异；费用类型及未计价用量见成本管理。`}
      </td></tr>`;
    }
    html += '</tbody>';
    t.innerHTML = html;
    mountTablePagers(t, page, L.total ?? L.items.length, ledgerItems.length, renderLedger);
    const note = $('#ledgerNote');
    if (note) {
      const base = (isEn() && L.note_en) ? L.note_en : L.note;
      note.textContent = isEn()
        ? `${base} Exchange rate: 1 USD = ${rate.toFixed(2)} CNY.`
          + (T.unpriced ? ` ${T.unpriced} models are not in the price list (${fmtExact(T.unpriced_tokens)} tokens); their usage is not included in the amounts above.` : '')
        : `${base}　汇率 1 USD = ${rate.toFixed(2)} CNY。`
          + (T.unpriced ? `其中 ${T.unpriced} 个模型不在价目表内（共 ${fmtExact(T.unpriced_tokens)} tokens），其用量未列入上方金额。` : '');
    }
    const sub = $('#ledgerSub');
    if (sub) {
      sub.textContent = `${rangeLabel(S.data)} · ${isEn()
        ? `unit price is ${cny?'CNY':'USD'} per million tokens · current-price estimate`
        : `单价为「${cny?'人民币':'美元'} / 百万 token」 · 按现价估算`}`;
    }
    // 单价编辑入口：点模型名打开编辑框。事件挂在表上（一次绑定，
    // 行内容每次重渲染都会重建）。
    t.onclick = (e) => {
      const btn = e.target.closest('button.lg-edit');
      if (btn) openPriceEditor(btn.dataset.model);
    };
  }

  /* ---------------- 手动单价编辑 ----------------
     内置价目表会过时，中转站价格也和官牌不同。这里允许逐模型覆盖
     （输入 / 输出 / 缓存读 / 缓存写，单位 美元/百万 token），保存到
     data_dir/custom_prices.json，立即重算账单。 */
  async function openPriceEditor(model) {
    if ($('#priceEditorMask')) return;
    const en = isEn();
    const L = (S.data && S.data.ledger) || {};
    const item = (L.items || []).find((x) => x.model === model);
    // 分档/条件价模型在明细里的 price 是「按本区间用量加权」的结果，
    // 拿它当目录价回写会把均价变成新的固定价。有 base_price 时优先用它。
    const cur = (item && (item.base_price || item.price))
      || { input: '', output: '', cache_read: '', cache_write: '' };
    const isCustom = !!(item && item.custom_price);
    const tieredNote = item && item.tiered_price
      ? (item.pricing_segments || []).map((s) => {
          const lo = fmtExact(s.context_min), hi = s.context_max == null ? '∞' : fmtExact(s.context_max);
          const r = s.prices || [];
          const rp = (v) => (v == null ? '—' : '$' + v);
          return `<li>${lo} – ${hi} tokens：${rp(r[0])} / ${rp(r[1])} / ${rp(r[2])} / ${rp(r[3])}</li>`;
        }).join('') : '';
    const F = (label, key) => `
      <label class="field"><span>${label}</span>
        <input class="input sm" id="pe_${key}" type="number" step="0.000001" min="0"
          value="${cur[key] == null ? '' : cur[key]}" placeholder="—"></label>`;
    const mask = document.createElement('div');
    mask.className = 'modal-mask on';
    mask.id = 'priceEditorMask';
    mask.innerHTML = `
      <section class="modal" role="dialog" aria-modal="true" style="width:min(560px,calc(100vw - 32px))">
        <header>
          <div><p class="pl-kicker">PRICING</p>
            <h3>${en ? 'Edit unit price' : '编辑模型单价'}</h3></div>
          <button class="icon-btn" id="peClose"><i class="ico i-close"></i></button>
        </header>
        <p class="pl-config-intro">${en
          ? 'Prices are USD per million tokens. Saving creates a version effective today for newly collected calls. Historical costs are retained.'
          : '单价单位为「美元 / 百万 token」。保存后建立今日生效版本，用于后续新采集；历史金额保留。'}</p>
        <div style="display:flex;align-items:center;gap:9px;margin:4px 0 10px">
          <code style="font-size:12px;padding:4px 9px;background:var(--panel-3);border-radius:7px">${esc(model)}</code>
          ${isCustom ? `<span class="lg-custom" title="${esc(item.price_source || '')}">${String(item.price_source || '').startsWith('assistant-')
            ? (en ? 'Verified reference price active' : '当前为核验参考价')
            : (en ? 'Custom price active' : '当前为自定义价')}</span>` : ''}
          ${tieredNote ? `<span class="lg-custom" title="${en ? 'Rates are matched per request; the table shows usage-weighted rates' : '每次请求按上下文或时段匹配价格，表内为加权单价'}">${en ? 'Tiered price' : '分档价格'}</span>` : ''}
        </div>
        ${tieredNote ? `<div class="ledger-note" style="margin:0 0 10px">
          <b>${en ? 'Published rates for this model' : '该模型已发布的分档单价'}</b>
          <ul style="margin:6px 0 0;padding-left:18px">${tieredNote}</ul>
          <span>${en
            ? 'A fixed price saved here replaces every tier and applies to all new calls.'
            : '此处保存的是固定单价，会覆盖以上全部分档并适用于之后的所有调用。'}</span>
        </div>` : ''}
        <div class="settings-fields">
          ${F(en ? 'Input (uncached)' : '输入（未命中缓存）', 'input')}
          ${F(en ? 'Output' : '输出', 'output')}
          ${F(en ? 'Cache read' : '缓存读', 'cache_read')}
          ${F(en ? 'Cache write' : '缓存写', 'cache_write')}
        </div>
        <div class="pl-actions" style="margin-top:14px">
          <button class="btn btn-primary" id="peSave"><i class="ico i-check"></i>${en ? 'Save price version' : '保存价格版本'}</button>
          ${isCustom ? `<button class="btn btn-ghost btn-danger" id="peReset">${en ? 'Remove custom price' : '恢复内置价'}</button>` : ''}
          <button class="btn btn-ghost" id="peCancel">${en ? 'Cancel' : '取消'}</button>
        </div>
        <p class="ledger-note" style="margin-top:10px">${en
          ? 'Blank fields mean 0. Use the rates on your provider bill. Manage effective dates and compare estimates in Cost management.'
          : '留空按 0 计，请按供应商账单填写。在成本管理中可维护生效日期并比较估算结果。'}</p>
      </section>`;
    document.body.appendChild(mask);
    let saving = false;
    const close = () => { if (!saving) mask.remove(); };
    const lock = value => { saving = value; mask.querySelectorAll('button,input').forEach(node => node.disabled = value); };
    mask.onclick = (e) => { if (e.target === mask) close(); };
    $('#peClose').onclick = close;
    $('#peCancel').onclick = close;
    const num = (id) => {
      const v = $(id).value.trim();
      if (!v) return 0;
      const f = Number(v);
      if (!Number.isFinite(f) || f < 0) return NaN;
      return f;
    };
    $('#peSave').onclick = async () => {
      if (saving) return;
      const prices = [num('#pe_input'), num('#pe_output'), num('#pe_cache_read'), num('#pe_cache_write')];
      if (prices.some((v) => Number.isNaN(v))) {
        return toast(en ? 'Prices must be non-negative numbers' : '单价必须是非负数字', 'err');
      }
      lock(true);
      try {
        await api('/api/prices/set', { method: 'POST', body: { model, price: prices } });
        toast(en ? 'Price version saved; historical costs retained' : '价格版本已保存，历史金额保留', 'ok');
        mask.remove();
        clearDashboardCache();
        invalidateViews();
        await load(true, true);
      } catch (e2) {
        toast((e2 && e2.message) || (en ? 'Save failed' : '保存失败'), 'err', 5000);
      } finally { lock(false); }
    };
    const reset = $('#peReset');
    if (reset) reset.onclick = async () => {
      if (saving) return;
      lock(true);
      try {
        await api('/api/prices/remove', { method: 'POST', body: { model } });
        toast(en ? 'Custom price removed; using built-in table' : '已恢复内置价目表', 'ok');
        mask.remove();
        clearDashboardCache();
        invalidateViews();
        await load(true, true);
      } catch (e2) {
        toast((e2 && e2.message) || (en ? 'Operation failed' : '操作失败'), 'err', 5000);
      } finally { lock(false); }
    };
    $('#pe_input').focus();
  }

  async function renderProjectTable() {
    const page = await rankingPage('projects'); if (!page) return;
    const t = $('#projectTable'), shown = page.rows;
    t.classList.add('data-table', 'project-ranking');
    let html = `<colgroup><col style="width:23%"><col style="width:14%"><col style="width:13%"><col style="width:13%"><col style="width:10%"><col style="width:12%"><col style="width:15%"></colgroup>
      <thead><tr><th>${isEn() ? 'Project / directory' : '项目 / 目录'}</th>
        <th class="num">${isEn() ? 'Tokens / share' : '用量 / 占比'}</th>
        <th class="num">${isEn() ? 'Input / output' : '输入 / 输出'}</th>
        <th class="num">${isEn() ? 'Cache hit rate' : '缓存命中率'}</th>
        <th class="num" title="${isEn() ? 'Known costs only; unpriced records are excluded.' : '仅含已计价金额，未定价记录不计入。'}">${isEn() ? 'Known cost' : '已计价费用'}</th>
        <th class="num">${isEn() ? 'Sessions' : '会话'}<small>${isEn() ? 'Last active' : '最近活跃'}</small></th>
        <th class="cell-actions">${isEn() ? 'Actions' : '操作'}</th></tr></thead><tbody>`;
    shown.forEach((p, i) => {
      html += `<tr>
        <td class="cell-identity" data-no-translate>${p.owner_id?`<span class="data-identity" title="${esc(p.project)}"><b>${esc(p.project)}</b><small>${isEn()?"Assigned project":"已归属项目"}</small></span>`:identityPath(p.project)}<small class="identity-tools" title="${esc(toolNames(p.tool_list))}">${esc(toolNames(p.tool_list))}</small></td>
        <td class="num"><strong>${fmtExact(p.total)}</strong><small class="share-caption">${Number(p.share || 0).toFixed(2)}% <i style="--share:${Math.min(100, p.share || 0)}%"></i></small></td>
        <td class="num"><span class="data-pair"><b>${fmtExact(p.input)}</b><small>${isEn() ? 'Out' : '输出'} ${fmtExact(p.output)}</small></span></td>
        <td class="num">${cacheCell(p)}</td>
        <td class="num" title="${esc(money(p.cost))}">${displayMoney(p.cost)}</td>
        <td class="num"><span class="data-pair"><b>${fmtExact(p.sessions)} ${isEn() ? 'sessions' : '会话'}</b><small>${dd(p.last_ts)}</small></span></td>
        <td class="cell-actions">${contextRowActions('project', i)}</td></tr>`;
    });
    if (!shown.length) html += `<tr><td colspan="7" class="mut">${isEn() ? 'No projects in this date range.' : '当前时间范围内没有项目用量。'}</td></tr>`;
    t.innerHTML = html + '</tbody>';
    renderScopeMetrics(t, isEn() ? 'Selected scope' : '当前范围');
    bindContextRowActions(t, shown, 'project');
    mountTablePagers(t, page, page.total, shown.length, renderProjectTable);
  }

  async function renderSessionTable() {
    const page = await rankingPage('sessions'); if (!page) return;
    const D = S.data, t = $('#sessionTable');
    const meta = D.tool_meta || {};
    t.classList.add('sessions-table', 'data-table');
    let html=`<colgroup><col style="width:24%"><col style="width:23%"><col style="width:24%"><col style="width:18%"><col style="width:11%"></colgroup><thead><tr>
      <th>${isEn()?'Session / tool / models':'会话 / 工具 / 模型'}</th><th>${isEn()?'Project':'项目'}</th>
      <th>${isEn()?'Usage / cache':'用量 / 缓存'}</th><th title="${isEn() ? 'Known costs only; unpriced records are excluded.' : '仅含已计价金额，未定价记录不计入。'}">${isEn()?'Total / known cost':'合计 / 已计价费用'}</th>
      <th>${isEn()?'Date range':'起止日期'}</th></tr></thead><tbody>`;
    page.rows.forEach((s, i) => {
      const m = meta[s.tool] || {};
      const fields=[['input',isEn()?'Input':'输入'],['output',isEn()?'Output':'输出'],
        ['cache_read',isEn()?'Cache read':'缓存读'],['requests',isEn()?'Calls':'调用']];
      html+=`<tr class="clickable" tabindex="0" data-session-index="${i}" title="${isEn()?'Open session details':'查看会话详情'}">
        <td class="session-identity" data-no-translate><code>${esc(s.session || '—')}</code><span class="chip"><span class="sw" style="background:${m.color || ROLE.total()}"></span>${esc(toolName(m,s.tool))}</span>
          <div class="session-models" data-no-countup>${esc((s.model_list || '').split(',').filter(Boolean).join(' · '))}</div></td>
        <td class="session-project">${identityPath(s.project)}</td>
        <td class="session-usage"><div>${fields.map(([key,label])=>`<span class="session-metric"><span>${label}</span><b data-countup>${fmtExact(s[key])}</b></span>`).join('')}</div><span class="inline-cache" title="${esc(window.TLUsage.cacheTitle(s, isEn()))}">${isEn() ? 'Cache hit' : '缓存命中'} <b>${window.TLUsage.cacheLabel(s, isEn())}</b><small>${averageLabel(s)} / ${isEn() ? 'call' : '次'}</small></span></td>
        <td class="session-totals"><strong data-countup>${fmtExact(s.total)}</strong><span title="${esc(money(s.cost))}" data-countup>${displayMoney(s.cost)}</span></td>
        <td class="session-window" data-no-countup><time>${esc(s.start_day)}</time><span>→</span><time>${esc(s.end_day)}</time></td></tr>`;
    });
    if (!page.rows.length) html += `<tr><td colspan="5" class="mut">${isEn() ? 'No sessions in this date range.' : '当前时间范围内没有会话用量。'}</td></tr>`;
    t.innerHTML = html + '</tbody>';
    renderScopeMetrics(t, isEn() ? 'Selected scope' : '当前范围');
    const open=(event)=>{const row=event.target.closest('tr[data-session-index]');const s=row && page.rows[Number(row.dataset.sessionIndex)];if(s)openSession(s.session,s.tool,s.project);};
    t.onclick=open;t.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();open(event);}};
    mountTablePagers(t, page, page.total, page.rows.length, renderSessionTable);
  }

  async function renderRecords() {
    const request = ++S.recRequest;
    const epoch = S.epoch;
    if (S.recordsAbort) S.recordsAbort.abort();
    const controller = new AbortController();
    S.recordsAbort = controller;
    const q = new URLSearchParams({ range: S.range, limit: String(recPage()),
      offset: String(S.recOffset), order: S.recOrder });
    q.set('cost_basis',currentContext().cost_basis);
    if (S.recTool) q.set('tool', S.recTool);
    if (S.recProject) q.set('project', S.recProject);
    if (S.recProjectPaths) q.set('project_paths', S.recProjectPaths);
    if (S.recModel) q.set('model', S.recModel);
    if (S.query) q.set('q', S.query);
    // 明细页的时间筛选：只在与当前 range 不冲突时发出去（后端也会兜底校验）
    const from = (S.recFrom || '').trim(), to = (S.recTo || '').trim();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const qkey = q.toString();
    let r = S.recCache[qkey];
    if (!r) {
      try { r = await api('/api/records?' + qkey, {signal: controller.signal}); }
      catch (error) {
        if (error.name !== 'AbortError' && request === S.recRequest) toast((isEn() ? 'Records failed: ' : '明细加载失败：') + error.message, 'err');
        return;
      } finally { if (S.recordsAbort === controller) S.recordsAbort = null; }
      if (request !== S.recRequest || epoch !== S.epoch || S.view !== 'records') return;
      // 只缓存「当前页」；逐出最旧一页而不是整表清空，翻页往返不反复回源
      const cacheKeys = Object.keys(S.recCache);
      if (cacheKeys.length >= 6) delete S.recCache[cacheKeys[0]];
      S.recCache[qkey] = r;
    }
    if (request !== S.recRequest || epoch !== S.epoch || S.view !== 'records') return;
    const renderStarted = performance.now();
    const t = $('#recordTable');
    const meta = (S.data && S.data.tool_meta) || {};
    const C = S.recColumns;
    const labels = {time:isEn()?'Time':'时间',tool:isEn()?'Tool / model':'工具 / 模型',
      project:isEn()?'Project / source':'项目 / 来源',usage:isEn()?'Usage breakdown':'用量拆分',
      totals:isEn()?'Tokens / cost':'合计 / 费用'};
    const hasUsage = C.input || C.output || C.cache_read || C.cache_write;
    const groups = [['time',11],['tool',21],...(C.project || C.source ? [['project',24]] : []),
      ...(hasUsage ? [['usage',28]] : []),...(C.total || C.cost ? [['totals',16]] : [])];
    const weight = groups.reduce((sum,group)=>sum+group[1],0);
    t.style.removeProperty('min-width');
    t.classList.add('records-table', 'data-table');
    let html = `<colgroup>${groups.map(([,width])=>`<col style="width:${width/weight*100}%">`).join('')}</colgroup>` +
      `<thead><tr>${groups.map(([key])=>`<th scope="col">${labels[key]}</th>`).join('')}</tr></thead><tbody>`;
    r.rows.forEach((x, i) => {
      const m = meta[x.tool] || {};
      const usage = [['input',isEn()?'Input':'输入'],['output',isEn()?'Output':'输出'],
        ['cache_read',isEn()?'Cache read':'缓存读'],['cache_write',isEn()?'Cache write':'缓存写']]
        .filter(([key])=>C[key]).map(([key,label])=>`<span class="rec-usage-item"><span>${label}</span><b data-countup>${fmtExact(x[key])}</b></span>`);
      if (C.output && x.reasoning) usage.push(`<span class="rec-usage-item"><span>${isEn()?'Reasoning':'推理'}</span><b data-countup>${fmtExact(x.reasoning)}</b></span>`);
      if (hasUsage) usage.push(`<span class="rec-usage-item rec-cache-rate" title="${esc(window.TLUsage.cacheTitle(x, isEn()))}"><span>${isEn() ? 'Cache hit' : '缓存命中'}</span><b>${window.TLUsage.cacheLabel(x, isEn())}</b></span>`);
      const costKind=({actual:isEn()?'Actual':'实付',estimated:isEn()?'Estimated':'估算',free:isEn()?'Free':'免费',unknown:isEn()?'Unpriced':'未定价'})[x.cost_kind] || '';
      html += `<tr ${x.session ? 'class="clickable" tabindex="0"' : ''} data-record-index="${i}" title="${x.session?(isEn()?'Open session details':'查看会话详情'):''}">
        <td data-label="${labels.time}" class="rec-time">${dtime(x.ts)}</td>
        <td data-label="${labels.tool}" class="rec-identity"><span class="chip"><span class="sw" style="background:${m.color || ROLE.total()}"></span>${esc(toolName(m, x.tool))}</span>${C.model?`<span class="rec-model" data-no-translate data-no-countup>${esc(x.model || '—')}</span>`:''}</td>
        ${C.project || C.source ? `<td data-label="${labels.project}" class="rec-project">${C.project ? identityPath(x.project) : ''}${C.source?`<small class="rec-source" data-no-translate title="${esc(x.src || '')}">${esc((x.src || '').split(/[\\/]/).pop())}</small>`:''}</td>`:''}
        ${hasUsage ? `<td data-label="${labels.usage}" class="rec-usage"><div>${usage.join('')}</div></td>`:''}
        ${C.total || C.cost ? `<td data-label="${labels.totals}" class="rec-totals">${C.total?`<strong data-countup>${fmtExact(x.total)}</strong>`:''}${C.cost?`<span class="rec-cost" title="${esc([x.cost_source,x.price_version].filter(Boolean).join(' · '))}"><b title="${esc(money(x.cost || 0))}" data-countup>${x.cost_source==='currency-unconfirmed'?(isEn()?'Check currency':'币种待确认'):x.cost_kind==='unknown'?(isEn()?'Unpriced':'未定价'):displayMoney(x.cost || 0)}</b><small>${esc(costKind)}</small></span>`:''}</td>`:''}
      </tr>`;
    });
    if (!r.rows.length) {
      html += `<tr><td colspan="${groups.length}" class="mut" style="text-align:center;padding:26px 12px">
        ${isEn()
          ? ((S.query || from || to)
              ? 'No records match the current filters. Widen the date range or clear the search.'
              : 'No records yet')
          : ((S.query || from || to)
              ? '当前筛选条件下没有记录，可放宽时间或清空搜索词'
              : '还没有调用记录')}</td></tr>`;
    }
    t.innerHTML = html + '</tbody>';
    animateNumericElements(t);
    // 计数封顶时如实说明，避免用户以为"总共就这么点"
    const scope = (from || to)
      ? `${from || '最早'} ~ ${to || '最新'}`
      : '';
    const base = S.query ? (isEn() ? `Matching “${S.query}”` : `匹配「${S.query}」`) : '';
    $('#recSub').innerHTML = [
      esc(scope), esc(base),
      `<span data-countup>${isEn() ? `${fmtExact(r.total)}${r.total_capped ? '+' : ''} records` : `共 ${fmtExact(r.total)}${r.total_capped ? '+' : ''} 条记录`}</span>`,
    ].filter(Boolean).join(' · ');
    animateNumericElements($('#recSub'));
    const openRecord = (event) => {
      const row=event.target.closest('tr[data-record-index]');
      const x=row && r.rows[Number(row.dataset.recordIndex)];
      if(x && x.session) openSession(x.session,x.tool,x.project);
    };
    t.onclick=openRecord;
    t.onkeydown=(event)=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openRecord(event);}};

    const size = Math.max(1, Number(r.limit) || recPage());
    S.recOffset = Math.max(0, Number(r.offset) || 0);
    S.recPageSize = size;
    const pages = Math.max(1, Math.ceil(r.total / size));
    const cur = Math.floor(S.recOffset / size) + 1;
    const go = page => {
      const target = Math.min(Math.max(1, page), pages);
      if (target === cur) return;
      S.recOffset = (target - 1) * size;
      S.recScroll = true; renderRecords();
    };
    const resize = value => {
      S.recPageSize = value; S.recOffset = 0;
      S.recScroll = true; renderRecords();
    };
    for (const host of [$('#pagerTop'), $('#pager')]) {
      drawPager(host, {total: r.total, size, page: cur, count: r.rows.length, onPage: go, onSize: resize});
    }
    $('#pager').hidden = r.total <= size;
    if (S.recScroll) { $('#pagerTop').scrollIntoView({block: 'start'}); S.recScroll = false; }
    S.rendered['records'] = S.epoch;             // 渲染完成，登记进缓存
    renderNavigationContext();restoreScroll();saveCurrentNavigation();
    if (window.__TL_PERF__) window.__TL_PERF__.recordRender('records:dom', performance.now() - renderStarted);
  }

  // 明细页的「按日期精修」：在右上角主导航（今天/7天/30天…）之上，
  // 再收窄到具体某几天。只管 from/to 两个输入与提示文案，
  // 主时间范围的切换由全局 rangeSeg 负责（见 switchView / applyRange）。
  function applyRecDays(from, to, rerender = true) {
    S.recFrom = from || '';
    S.recTo = to || '';
    const f = $('#recFrom'), t = $('#recTo'), clear = $('#recDayClear');
    if (f) f.value = S.recFrom;
    if (t) t.value = S.recTo;
    if (clear) clear.disabled = !S.recFrom && !S.recTo;
    const hint = $('#recDayHint');
    if (hint) {
      hint.textContent = S.recFrom || S.recTo
        ? (isEn()
            ? `Narrowed to ${S.recFrom || 'earliest'} ~ ${S.recTo || 'latest'}`
            : `将时间范围收窄到 ${S.recFrom || '最早'} ~ ${S.recTo || '最新'}`)
        : (isEn()
            ? 'No extra filter; follows the time range at the top'
            : '未额外筛选，跟随右上角时间范围');
    }
    if (!rerender) return;
    S.recOffset = 0;
    S.recCache = {};
    S.recRequest++;
    renderNavigationContext();if (S.view === 'records') renderRecords();
  }

  function readRecordPresets() {
    try { const x = JSON.parse(localStorage.getItem('tl.rec.presets') || '[]'); return Array.isArray(x) ? x : []; }
    catch (_) { return []; }
  }
  function renderRecordPresets() {
    const select = $('#recPresetSelect'); if (!select) return;
    const presets = readRecordPresets();
    const selected=select.value;
    select.innerHTML = `<option value="">${isEn()?'Saved filters':'筛选方案'}</option>` + presets.map((p, i) =>
      `<option value="${i}">${esc(p.name)}</option>`).join('');
    select.value=selected;$('#recEditPreset').disabled=select.value==='';
  }
  function saveRecordPreset() {
    const presets = readRecordPresets();
    const label = [S.recProject,S.recModel,S.recTool || (isEn()?'All tools':'全部工具'),S.range,S.query].filter(Boolean).join(' · ');
    openPresetEditor(label, name=>{
      presets.unshift({name,range:S.range,tool:S.recTool,model:S.recModel,project:S.recProject,project_paths:S.recProjectPaths,
        order:S.recOrder,query:S.query,from:S.recFrom,to:S.recTo,cost_basis:currentContext().cost_basis});
      writeRecordPresets(presets);$('#recPresetSelect').value='0';$('#recEditPreset').disabled=false;
    });
  }
  function writeRecordPresets(presets) {
    try { localStorage.setItem('tl.rec.presets',JSON.stringify(presets.slice(0,20))); }
    catch (_) {toast(isEn()?'Unable to save filters locally.':'无法在本机保存筛选方案。','err');return;}
    renderRecordPresets();toast(isEn()?'Saved filters updated':'筛选方案已更新','ok',1800);
  }
  function openPresetEditor(name, save, remove) {
    const mask=el('div','preset-editor');mask.setAttribute('role','dialog');mask.setAttribute('aria-modal','true');
    mask.innerHTML=`<div class="card"><h3>${isEn()?'Name this filter':'筛选方案名称'}</h3><label class="field"><span>${isEn()?'Name':'名称'}</span><input class="input" id="presetName" maxlength="120" value="${esc(name)}"></label><footer>${remove?`<button type="button" class="btn btn-ghost" data-preset-remove>${isEn()?'Delete':'删除'}</button>`:''}<button type="button" class="btn btn-ghost" data-preset-cancel>${isEn()?'Cancel':'取消'}</button><button type="button" class="btn btn-primary" data-preset-save>${isEn()?'Save':'保存'}</button></footer></div>`;
    const previous=document.activeElement;document.body.append(mask);
    const close=()=>{mask.remove();previous?.focus?.({preventScroll:true});};
    const input=$('#presetName',mask);input.focus();input.select();
    $('[data-preset-cancel]',mask).onclick=close;
    $('[data-preset-save]',mask).onclick=()=>{const text=input.value.trim();if(!text){input.focus();return;}save(text);close();};
    if(remove)$('[data-preset-remove]',mask).onclick=()=>{remove();close();};
    mask.onclick=event=>{if(event.target===mask)close();};
    mask.onkeydown=event=>{if(event.key==='Escape')close();else if(event.key==='Enter')$('[data-preset-save]',mask).click();
      else if(event.key==='Tab'){const nodes=$$('input,button',mask),first=nodes[0],last=nodes[nodes.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}};
  }
  function editRecordPreset() {
    const index=Number($('#recPresetSelect').value),presets=readRecordPresets(),preset=presets[index];if(!preset)return;
    openPresetEditor(preset.name,name=>{preset.name=name;writeRecordPresets(presets);$('#recPresetSelect').value=String(index);},()=>{presets.splice(index,1);writeRecordPresets(presets);$('#recPresetSelect').value='';$('#recEditPreset').disabled=true;});
  }
  function applyRecordPreset(index) {
    const p = readRecordPresets()[Number(index)]; if (!p) return;
    saveCurrentNavigation();
    S.recTool = p.tool || ''; S.recOrder = p.order || 'ts'; S.query = p.query || '';
    S.recModel=p.model || '';S.recProject=p.project || '';S.recProjectPaths=p.project_paths || '';
    S.analysisContext={cost_basis:p.cost_basis || 'total_cost'};
    S.range = p.range || S.range; S.recFrom = p.from || ''; S.recTo = p.to || '';
    localStorage.setItem('tl.range', S.range);
    syncRangeButtons();
    if ($('#recTool')) $('#recTool').value = S.recTool;
    if ($('#recOrder')) $('#recOrder').value = S.recOrder;
    if ($('#searchInput')) $('#searchInput').value = S.query;
    applyRecDays(S.recFrom, S.recTo, false);
    S.recOffset = 0; S.recCache = {}; S.recRequest++;
    delete S.rendered.records;
    if (S.view !== 'records') switchView('records');
    renderNavigationContext();load();
  }
  function syncRecordColumns() {
    $$('#recColumnsPop input[data-rec-col]').forEach((input) => { input.checked = S.recColumns[input.dataset.recCol] !== false; });
  }
  function toggleRecordColumns() {
    const pop = $('#recColumnsPop'); if (!pop) return;
    pop.hidden = !pop.hidden;
    if (!pop.hidden) syncRecordColumns();
  }

  function isoDay(offsetDays) {
    const d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /* ======================================================================
     数据源视图
     ====================================================================== */
  const STATUS = {
    ok: ['已采集', 'b-ok'], partial: ['部分采集', 'b-partial'],
    detected: ['已安装 · 未落盘', 'b-detected'], missing: ['未安装', 'b-missing'],
    error: ['异常', 'b-error'],
  };
  // 状态徽标的英文文案；中文仍走上面的表，保持单一事实来源。
  const STATUS_EN = {
    ok: 'Collected', partial: 'Partial', detected: 'Installed · no data',
    missing: 'Not installed', error: 'Error',
  };
  // 数据源卡片上来自后端的文案（名字 / 厂商 / 说明）在英文界面要用英文版。
  //
  // note 是复合串："<适配器说明> · <扫描状态>"，整串不在词条表里，所以按
  // " · " 拆开逐段翻译：
  //   1) 先查 i18n 词条表（各条适配器说明与扫描状态都在其中，单一事实来源）；
  //   2) 再退回后端下发的 detail_en；
  //   3) 都不命中就保留原文——宁可留一句中文，也不要显示空白。
  function srcNote(s) {
    const raw = String(s.note || s.detail || '');
    if (!isEn()) return raw;
    const dict = window.TL_I18N;
    return raw.split(' · ').map((seg) => {
      const t = seg.trim();
      const hit = (dict && dict.translate) ? dict.translate(t) : null;
      if (hit) return hit;
      if (s.detail_en && t === String(s.detail || '').trim()) return s.detail_en;
      return t;
    }).join(' · ');
  }
  function srcName(s) {
    return (isEn() && s.name_en) ? s.name_en : (s.name || s.id || '');
  }
  function srcVendor(s) {
    return (isEn() && s.vendor_en) ? s.vendor_en : (s.vendor || '');
  }
  // 工具显示名：tool_meta 里的 name 对国产工具是中文（如「通义灵码」），
  // 英文界面取后端下发的 name_en。
  function toolName(m, fallback) {
    if (!m) return fallback || '';
    return (isEn() && m.name_en) ? m.name_en : (m.name || fallback || '');
  }
  function renderSourceScanSummary() {
    const box = $('#srcScanSummary');
    if (!box) return;
    const s = S.scanState || {};
    const en = isEn();
    const errors = Array.isArray(s.errors) ? s.errors.filter(Boolean) : [];
    const target = s.target ? String(s.target) : '';
    if (s.running) {
      box.className = 'src-scan-summary is-busy';
      box.innerHTML = `<i class="ico i-refresh"></i><span>${en ? 'Scanning' : '正在扫描'}${target ? ` · ${esc(target)}` : ''}：${esc(s.current || (en ? 'preparing…' : '准备中…'))}</span><b>${Number(s.percent || 0).toFixed(0)}%</b>`;
      return;
    }
    if (errors.length) {
      box.className = 'src-scan-summary is-error';
      box.innerHTML = `<i class="ico i-warning"></i><span>${en ? 'Last scan reported' : '最近扫描发现'} <b>${errors.length}</b> ${en ? 'issue(s)' : '条问题'}${target ? ` · ${esc(target)}` : ''}：${esc(errors[0])}</span><small>${en ? 'See each source card for details.' : '卡片中已列出对应来源的具体原因。'}</small>`;
      return;
    }
    if (s.phase === 'done') {
      box.className = 'src-scan-summary is-ok';
      box.innerHTML = `<i class="ico i-check"></i><span>${en ? 'Last scan completed' : '最近扫描已完成'}${target ? ` · ${esc(target)}` : ''}：${fmtExact(s.records || 0)} ${en ? 'new records' : '条新记录'}</span><small>${s.finished ? dtime(Math.round(s.finished)) : ''}</small>`;
      return;
    }
    box.className = 'src-scan-summary';
    box.innerHTML = `<i class="ico i-info"></i><span>${en ? 'Rescan one source from its card to refresh only that source.' : '可在每个来源卡片上单独重扫，只刷新该来源。'}</span>`;
  }
  function renderSources() {
    if(window.TLLSources)window.TLLSources.render(document.querySelector('section[data-view="sources"]'));
    const D = S.data;
    const src = D.sources || [];
    const ok = src.filter((s) => s.status === 'ok').length;
    const part = src.filter((s) => s.status === 'partial').length;
    const det = src.filter((s) => s.status === 'detected').length;
    const err = src.filter((s) => s.status === 'error').length;
    const sum = $('#srcSummary');
    sum.innerHTML = `
      ${srcKpi(isEn() ? 'Collected' : '采集成功', ok, ROLE.ok())}
      ${srcKpi(isEn() ? 'Partially collected' : '部分采集', part, ROLE.warn())}
      ${srcKpi(isEn() ? 'Detected only' : '已检测无用量', det, INK() ? '#4a7a8c' : '#60a5fa')}
      ${srcKpi(isEn() ? 'Scan errors' : '扫描异常', err, '#fb7185')}
      ${srcKpi(isEn() ? 'Not installed' : '未安装', src.filter((s) => s.status === 'missing').length, INK() ? '#7d939c' : '#94a3b8')}`;
    renderSourceScanSummary();

    const host = $('#srcGrid'); const cards = [];
    src.filter(s=>s.status!=='missing').forEach((s) => {
      const [label, cls] = STATUS[s.status] || ['未知', 'b-missing'];
      const statusText = isEn() ? (STATUS_EN[s.status] || 'Unknown') : label;
      const grain=({exact:isEn()?'Event data':'逐条记录',aggregate:isEn()?'Aggregate':'汇总记录',
        heuristic:isEn()?'Approximate':'启发式识别',detection:isEn()?'Detection only':'仅检测'})[s.quality];
      const card = el('div', 'src-card');
      const side = s.side || {};
      let sideHtml = '';
      const en = isEn();
      if (s.id === 'cursor' && side.composers != null) {
        sideHtml = `<div class="src-kv"><span>${en ? 'Composer sessions' : 'Composer 会话'}</span><b>${fmtExact(side.composers)}</b></div>
          <div class="src-kv"><span>${en ? 'Tab completions accepted' : 'Tab 补全采纳行数'}</span><b>${fmtExact(side.tabAcceptedLines)}</b></div>
          <div class="src-kv"><span>${en ? 'Chat edits applied' : 'Chat 应用行数'}</span><b>${fmtExact(side.composerAcceptedLines)}</b></div>`;
      } else if (s.id === 'trae' && side.dbs != null) {
        sideHtml = `<div class="src-kv"><span>${en ? 'Encrypted session stores' : '加密会话库'}</span><b>${fmtExact(side.dbs)}${en ? "" : " 个"}</b></div>
          <div class="src-kv"><span>${en ? 'Disk usage' : '占用空间'}</span><b>${(side.size / 1048576).toFixed(1)} MB</b></div>`;
      } else if (s.id === 'ollama' && side.models != null) {
        sideHtml = `<div class="src-kv"><span>${en ? 'Local models' : '本地模型'}</span><b>${fmtExact(side.models)}${en ? "" : " 个"}</b></div>`;
      } else if (s.id === 'windsurf' && side.logs != null) {
        sideHtml = `<div class="src-kv"><span>${en ? 'Cache files' : '缓存文件'}</span><b>${fmtExact(side.logs)}</b></div>`;
      } else if (s.id === 'deepseek-harness' && side.sessions != null) {
        sideHtml = `<div class="src-kv"><span>${en ? 'Session projections' : '会话投影缓存'}</span><b>${fmtExact(side.sessions)}${en ? "" : " 个"}</b></div>
          <div class="src-kv"><span>${en ? 'zstd event streams' : 'zstd 事件流'}</span><b>${fmtExact(side.event_logs || 0)}${en ? "" : " 个"}</b></div>`;
      }
      card.innerHTML = `
        <div class="sc-glow" style="--gc:${s.color}"></div>
        <div class="src-head">
          <div class="tool-glyph" style="width:34px;height:34px;flex:0 0 34px;font-size:15px;
            background:transparent">${window.TLSourceIcons?window.TLSourceIcons.html(s.id,s.glyph):esc(s.glyph||'?')}</div>
          <div style="flex:1;min-width:0">
            <div class="tool-name">${esc(srcName(s))}</div>
            <div class="tool-vendor">${esc(srcVendor(s))}</div>
          </div>
          <span class="badge ${cls}">${statusText}</span>
        </div>
        <div class="src-body">
          ${grain?`<div class="src-kv"><span>${en?'Source detail':'数据粒度'}</span><b>${grain}</b></div>`:''}
          ${s.tokens ? `<div class="src-kv"><span>${en ? 'Tokens collected' : '采集到 Token'}</span><b>${fmtExact(s.tokens)}</b></div>` : ''}
          <div class="src-kv"><span>${en ? 'Records' : '记录条数'}</span><b>${fmtExact(s.records)}</b></div>
          <div class="src-kv"><span>${en ? 'Data files' : '数据文件'}</span><b>${fmtExact(s.files)}</b></div>
          <div class="src-kv"><span>${en ? 'Disk usage' : '占用空间'}</span><b>${(s.size / 1048576).toFixed(1)} MB</b></div>
          <div class="src-kv"><span>${en ? 'Last activity' : '最近活动'}</span><b>${s.last_activity ? dd(s.last_activity) : '—'}</b></div>
          <div class="src-kv"><span>${en ? 'Last scan' : '最近扫描'}</span><b>${s.last_scan_at ? dtime(s.last_scan_at) : '—'}</b></div>
          <div class="src-kv"><span>${en ? 'Included in totals' : '是否计入合计'}</span><b class="src-health-${s.included ? 'yes' : 'no'}">${s.included ? (en ? 'Yes' : '已计入') : (en ? 'No' : '未计入')}</b></div>
          ${s.included ? `<div class="src-kv"><span>${en ? 'Cost basis' : '成本口径'}</span><b>${s.estimated ? (en ? 'Estimated' : '公开价估算') : (en ? 'Reported' : '来源实报')}</b></div>` : ''}
          ${sideHtml}
        </div>
        ${s.error ? `<div class="src-error"><i class="ico i-radar"></i>
          <div class="src-error-body">
            <span>${esc(s.error)}</span>
            <em>${s.last_scan_at ? (en ? `Previous snapshot kept (${dtime(s.last_scan_at)})` : `已保留上次快照（${dtime(s.last_scan_at)}）`) : (en ? 'No previous snapshot yet' : '尚无历史快照')}</em>
            <div class="src-error-actions">
              <button class="btn btn-ghost btn-xs" type="button" data-source-reveal="${esc(s.id)}"><i class="ico i-list"></i>${en ? 'Open data folder' : '打开数据目录'}</button>
              <button class="btn btn-ghost btn-xs" type="button" data-source-diag="1"><i class="ico i-info"></i>${en ? 'Export diagnostics' : '导出诊断'}</button>
            </div>
          </div></div>` : ''}
        ${srcNote(s) ? `<div class="src-note">${esc(srcNote(s))}</div>` : ''}
        <div class="src-actions"><button class="btn btn-ghost btn-xs src-rescan" type="button" data-source-scan="${esc(s.id)}" ${S.scanRunning ? 'disabled' : ''}><i class="ico i-refresh"></i>${en ? 'Rescan source' : '重扫此来源'}</button></div>`;
      cards.push(card);
    });
    /* 未安装的来源：收敛成紧凑列表，避免刷屏。
       卡片要在 chunkMount 清空容器前建好，并等最后一批来源卡片挂载完再追加，
       否则汇总卡会插到卡片网格中间。 */
    const missing = src.filter((x) => x.status === 'missing');
    let missingBox = null;
    if (missing.length) {
      missingBox = el('div', 'src-card src-missing');
      missingBox.innerHTML = `
        <div class="src-head">
          <div class="tool-glyph" style="width:30px;height:30px;flex:0 0 30px;font-size:13px;
            background:linear-gradient(140deg,#64748b,#475569)">—</div>
          <div style="flex:1;min-width:0">
            <div class="tool-name">${isEn()
              ? `${missing.length} sources not installed on this device`
              : `本机未安装的 ${missing.length} 个数据源`}</div>
            <div class="tool-vendor">${isEn()
              ? 'Install them and rescan to include them automatically'
              : '装上后重新扫描即可自动纳入统计'}</div>
          </div>
        </div>
        <div class="miss-chips">
          ${missing.map((x) => `<span class="chip"><span class="src-mini-icon">${window.TLSourceIcons?window.TLSourceIcons.html(x.id,x.glyph):''}</span>${esc(srcName(x))}</span>`).join('')}
        </div>`;
    }
    chunkMount(host, cards, undefined, () => {
      if (missingBox) host.appendChild(missingBox);
      animateNumericElements(host);
    });

    /* 重要提示：哪些来源没有计入合计 */
    const excluded = src.filter((x) => x.status!=='missing' && (x.included === false || x.included == null));
    const anchor = $('#srcSummary');
    $$('.notice', anchor.parentNode).forEach((n) => n.remove());
    if (excluded.length) {
      const names = excluded.map(srcName).join(isEn() ? ', ' : '、');
      const n = el('div', 'notice', isEn()
        ? `<i class="ico i-radar"></i><span>Usage from the following sources cannot be read locally and is
           <b>excluded from the total</b>: ${esc(names)}. Refer to each vendor's dashboard for their
           actual consumption.</span>`
        : `<i class="ico i-radar"></i><span>以下来源的用量无法从本地取得，<b>未计入合计</b>：
           ${esc(names)}。它们的实际消耗请以厂商后台为准。</span>`);
      anchor.parentNode.insertBefore(n, anchor.nextSibling);
    }
  }
  // 数据源概览的小卡片；英文里没有量词，直接不给 unit 节点。
  const srcKpi = (label, val, c) => `
    <div class="kpi" style="padding:13px 16px">
      <div class="glow" style="background:${c}"></div>
      <div class="label">${label}</div>
      <div class="value" style="font-size:24px">${val}${isEn() ? '' : '<span class="unit">个</span>'}</div>
    </div>`;

  /* ======================================================================
     设置
     ====================================================================== */
  const sourceDefaults = {'claude-code':'.claude',codex:'.codex','gemini-cli':'.gemini','qwen-code':'.qwen',
    openclaw:'.openclaw',hermes:'.hermes',pi:'.pi/agent'};
  function sourceHomes() { return cfgValue(S.data?.config || S.boot?.config, 'source_homes', {}) || {}; }
  function renderSourceHome() {
    const id=$('#homeSelect').value, path=$('#homePath'), en=isEn(), home='~/'+sourceDefaults[id];
    $('#homeLabel').textContent=en?'Tool data folder':'工具数据目录';
    $('#homeSave').textContent=en?'Save':'保存';
    $('#homeReset').textContent=en?'Reset':'恢复默认';
    $('#homeReset').disabled=!sourceHomes()[id];
    path.value=sourceHomes()[id] || '';
    path.placeholder=home;
    path.setAttribute('aria-label', en?'Absolute tool folder':'工具目录的绝对路径');
    $('#homeNote').textContent=en?'Use an absolute data folder, e.g. '+home+'. A successful scan of the new folder replaces this tool’s old index.':
      '填写对应 '+home+' 的完整目录路径。下次扫描校验成功后，该工具的索引切换到新目录。';
  }
  async function saveSourceHome(reset) {
    const id=$('#homeSelect').value, homes={...sourceHomes()}, path=$('#homePath').value.trim();
    if (reset) delete homes[id];
    else if(path) homes[id]=path;
    else return $('#homePath').focus();
    $('#homeSave').disabled=$('#homeReset').disabled=true;
    try {
      const result=await api('/api/config',{method:'POST',body:{source_homes:homes}});
      rememberCfg('source_homes',result.config.source_homes);
      clearDashboardCache(); renderSourceHome();
      toast(isEn()?'Saved for the next scan.':'已保存，下次扫描生效','ok');
    } catch(e) {toast(isEn()?'Use an absolute folder without wildcards.':'请填写不含通配符的完整目录路径','err');}
    finally {$('#homeSave').disabled=false;$('#homeReset').disabled=!sourceHomes()[$('#homeSelect').value];}
  }

  function renderSettings() {
    const c = (S.data && S.data.config) || S.boot.config || {};
    $('#budgetPeriodSelect').value = cfgValue(c, 'budget_period', 'month');
    $('#aiWarmupToggle').checked = !!cfgValue(c, 'ai_warmup_enabled', false);
    $('#aiHedgeToggle').checked = !!cfgValue(c, 'ai_hedge_enabled', false);
    $('#quickToggle').checked = !!cfgValue(c, 'codex_quick', false);
    $('#scanOnStartToggle').checked = cfgValue(c, 'scan_on_start', true) !== false;
    $('#rateInput').value = cfgValue(c, 'usd_to_cny', 7.2) || 7.2;
    $('#workerInput').value = cfgValue(c, 'workers', 4) || 4;
    $('#maxMbInput').value = cfgValue(c, 'max_file_mb', 400) || 400;
    $('#budgetTokensInput').value = cfgValue(c, 'budget_tokens', 0) || 0;
    $('#budgetCostInput').value = cfgValue(c, 'budget_cost', 0) || 0;
    $('#autoScanInput').value = cfgValue(c, 'auto_scan_minutes', 0) || 0;
    // 控件统一走 cfgValue()：本次会话刚改过的值优先，避免被服务端旧响应回滚。
    if ($('#themeSelect')) $('#themeSelect').value = S.themePreference || cfgValue(c, 'theme', 'dark');
    $('#fontSelect').value = cfgValue(c, 'font', 'system');
    $('#densitySelect').value = cfgValue(c, 'density', 'compact');
    $('#languageSelect').value = cfgValue(c, 'language', 'zh-CN');
    if($('#displayCurrencySelect'))$('#displayCurrencySelect').value=cfgValue(c,'display_currency','auto');
    // 新增项：容错处理，旧配置文件里没有这些键时给合理默认
    if ($('#bigLibToggle')) $('#bigLibToggle').checked = cfgValue(c, 'big_lib_mode', true) !== false;
    if ($('#recPageInput')) $('#recPageInput').value = cfgValue(c, 'records_page', 100);
    if ($('#listCapInput')) $('#listCapInput').value = cfgValue(c, 'list_cap', 40);
    // 后端 warn_ratio 是 0~1 的比例，界面上按百分比填更好懂，这里做一次换算
    if ($('#warnRatioInput')) {
      const wr0 = cfgValue(c, 'warn_ratio', 0.8);
      const wr = wr0 == null ? 0.8 : Number(wr0);
      $('#warnRatioInput').value = Math.round((wr <= 1 ? wr * 100 : wr));
    }
    if ($('#defaultRangeSelect')) $('#defaultRangeSelect').value = cfgValue(c, 'default_range', '30d');
    if ($('#accentSelect')) $('#accentSelect').value = cfgValue(c, 'accent', 'theme');
    if ($('#radiusSelect')) $('#radiusSelect').value = cfgValue(c, 'radius', 'theme');
    $$('[data-nav-feature]').forEach(input => input.checked = cfgValue(c,input.dataset.navFeature,true)!==false);
    // 纯前端偏好存在 localStorage，不在后端配置里（极光开关已随动画一起移除）
    if ($('#motionToggle')) $('#motionToggle').checked = readBoolPref('motion', false);
    if ($('#fpsToggle')) $('#fpsToggle').checked = readBoolPref('fps', false);
    renderSourceHome();
    const list = $('#rootsList'); list.innerHTML = '';
    const rootsNow = cfgValue(c, 'api_log_roots', []) || [];
    rootsNow.forEach((r, i) => {
      const li = el('li', '', `<span>${esc(r)}</span>`);
      const b = el('button', '', '×');
      b.title = '移除';
      b.onclick = async () => {
        const roots = rootsNow.slice(); roots.splice(i, 1);
        await api('/api/config', { method: 'POST', body: { api_log_roots: roots } });
        rememberCfg('api_log_roots', roots);
        toast('已移除目录，下次扫描生效', 'ok');
        clearDashboardCache();
        await load(true, true);
      };
      li.appendChild(b); list.appendChild(li);
    });
    if (!rootsNow.length) {
      list.innerHTML = '<li style="justify-content:center;color:var(--muted)">尚未添加自定义目录</li>';
    }
  }

  /* 数据源适配器个数：不要在文案里写死数字，否则每加一个适配器都会漏改。
     以 bootstrap 下发的 tool_meta 为准，拿不到时回退到数据源视图里实际渲染的卡片数。 */
  function adapterCount() {
    const fromBoot = (S.boot && S.boot.tool_meta) || null;
    if (fromBoot && fromBoot.length) return fromBoot.length;
    const meta = (S.data && S.data.tool_meta) || null;
    if (meta) {
      const n = Array.isArray(meta) ? meta.length : Object.keys(meta).length;
      if (n) return n;
    }
    const cards = $$('#sourcesGrid .source-card, #sourceList .source-card').length;
    return cards || '若干';
  }

  /* 统计口径说明。这是给客户看的长文，必须两种语言都有完整版本——
     让客户在英文界面下读到一篇中文说明是很掉价的。 */
  function methodologyHTML() {
    if (isEn()) {
      return `
    <h4>1. How the token total is calculated</h4>
    <p>Each record uses <code>input + output + cache read + cache write + reasoning</code>.
    Cache-hit tokens are cheaper, but they do occupy the model's context window, so they are
    counted in the total and broken out separately to show where the cost comes from.</p>
    <p><b>Input cache hit rate</b> is <code>cache read ÷ (uncached input + cache read + cache write)</code>.
    Counts are added across the selected scope before dividing; output and reasoning are excluded from the denominator.
    No input data displays as <code>N/A</code>; input with no cache reads is <code>0%</code>.
    This is the share of collected input tokens read from cache, not a request hit rate or cost-saving rate.
    <b>Average tokens per call</b> is total tokens divided by model calls; no calls displays as unavailable.</p>
    <h4>2. Where the data comes from</h4>
    <p>Usage statistics are read from local files on this machine; <b>usage data is not uploaded</b>.
    Optional AI features send the content you choose to your configured API when you run them.
    It ships with ${adapterCount()} data-source adapters:</p>
    <ul>
      <li><span class="tag tag-green">Exact</span> Claude Code, Codex CLI, Gemini CLI, DeepSeek
        Harness, OpenCode / Mimocode, WorkBuddy, ZCode, Kimi Code CLI, Cline / Roo / Kilo, Continue,
        Copilot, LM Studio,
        Aider — the logs carry token counts directly, so records are parsed one by one.</li>
      <li><span class="tag tag-blue">Field detection</span> Tongyi Lingma, CodeBuddy Extension,
        JetBrains AI, Zed, Jan, Chatbox, Kiro, Qoder, Cody, Tabnine, Warp — these products iterate
        quickly with no fixed schema, so records are extracted with a rule requiring a prompt-like
        field and a completion-like field to appear together. Nothing is reported when that fails.</li>
      <li><span class="tag tag-blue">API logs</span> Automatically scans the default directories of
        gateways such as LiteLLM / one-api / new-api / gpt-load. You can also add any directory
        containing OpenAI / Anthropic-compatible usage logs in Settings.</li>
      <li><span class="tag tag-red">Detection only</span> Cursor, Trae and Windsurf meter usage in
        their own clouds (Trae's session store is also encrypted), so only installation state and
        side metrics are reported. They are <b>excluded from the total</b> rather than guessed.</li>
    </ul>
    <h4>3. Cost is an estimate</h4>
    <p>Converted using published price lists (USD per million tokens) and provided for reference
    only. Subscriptions (such as Cursor Pro or Codex plans), free tiers and reseller discounts are
    not reflected here; refer to the provider console for the actual bill. The exchange rate is
    configurable in Settings.</p>
    <h4>4. Incremental indexing and automation</h4>
    <p>The first scan walks all historical logs (Codex rollout files can reach hundreds of MB).
    After that, files are compared by <code>path + size + modification time</code> and only changed
    parts are re-parsed, so subsequent scans usually finish within seconds. You can enable an
    automatic incremental scan interval in Settings, or rescan manually at any time.</p>
    <h4>5. Measurement notes</h4>
    <p>Vendors define the same token differently (whether cache is listed separately, whether
    reasoning tokens count as output). This app normalises using the raw fields returned by each
    vendor's API. For example, Codex's <code>cached_input_tokens</code> is a subset of
    <code>input_tokens</code> and has been de-duplicated, and Claude / OpenAI reasoning tokens are
    already included in <code>output_tokens</code> and are not counted twice.</p>
    <h4>6. Keyboard shortcuts</h4>
    <p><code>1</code>–<code>9</code> switch views, <code>/</code> searches, <code>R</code> runs an
    incremental rescan, <code>Shift+R</code> forces a full rescan, <code>T</code> toggles the theme,
    <code>E</code> exports, <code>Esc</code> closes overlays, and <code>?</code> opens shortcut help.</p>`;
    }
    return `
    <h4>一、token 总量怎么算</h4>
    <p>每条记录取 <code>输入 + 输出 + 缓存读 + 缓存写 + 推理</code>。缓存命中的 token 虽然便宜，但确实占用了模型的
    上下文窗口，所以计入总量、并单独拆分展示，便于判断"贵在哪"。</p>
    <p><b>输入缓存命中率</b>取 <code>缓存读 ÷（未缓存输入 + 缓存读 + 缓存写）</code>。
    先汇总当前范围的用量再相除，输出与推理不进入分母。没有输入数据时显示 <code>—</code>；有输入但没有缓存读取时为 <code>0%</code>。
    该值是已采集输入 Token 的缓存读取占比，不代表请求命中率或省费比例。
    <b>均次消耗</b>取总 Token 除以模型调用次数；没有调用时显示不可用。</p>
    <h4>二、数据从哪来</h4>
    <p>用量统计读取本机磁盘上的日志，<b>统计数据不上传</b>。使用 AI 助手时，统计摘要和问题会发送给所选服务。主动核价时可能访问公开报价页并通过 Bing 搜索模型名。共内置 ${adapterCount()} 个数据源适配器：</p>
    <ul>
      <li><span class="tag tag-green">精确</span> Claude Code、Codex CLI、Gemini CLI、DeepSeek Harness、
        OpenCode / Mimocode、WorkBuddy、ZCode、Kimi Code CLI、Cline / Roo / Kilo、Continue、Copilot、
        LM Studio、Aider
        —— 日志里直接带 token 数，逐条解析。</li>
      <li><span class="tag tag-blue">字段探测</span> 通义灵码、CodeBuddy 插件、JetBrains AI、Zed、Jan、Chatbox、
        Kiro、Qoder、Cody、Tabnine、Warp —— 这些产品版本迭代快、结构不固定，统一用「prompt 类字段 + completion 类字段
        同时出现」的规则抽取，取不到就不报。</li>
      <li><span class="tag tag-blue">API 日志</span> 自动扫描 LiteLLM / one-api / new-api / gpt-load 等网关的默认目录，
        也可在设置里添加任意包含 OpenAI / Anthropic 兼容 usage 的目录。</li>
      <li><span class="tag tag-red">仅检测</span> Cursor、Trae、Windsurf 的用量由厂商云端计量（Trae 的会话库还是加密格式），
        因此只上报安装状态与侧写指标，<b>不计入合计</b>，以免捏造数字。</li>
    </ul>
    <h4>三、成本是估算</h4>
    <p>按公开价目表（美元 / 百万 token）折算，仅供参考。订阅制（如 Cursor Pro、Codex 套餐）、免费额度、
    第三方中转折扣都不会体现在这里，真实账单请以厂商后台为准。汇率可在设置中调整。</p>
    <h4>四、增量索引与自动化</h4>
    <p>首次扫描需要遍历全部历史日志（Codex 的 rollout 文件可达数百 MB），之后按
    <code>路径 + 大小 + 修改时间</code> 判断文件是否变化，只重解析变动部分，二次扫描通常在数秒内完成。
    设置里可开启「自动增量扫描间隔」，也可随时手动重扫。</p>
    <h4>五、口径提醒</h4>
    <p>不同厂商对同一个 token 的定义并不一致（缓存是否单列、推理 token 是否计入输出）。本程序已按各厂商
    API 返回的原始字段做归一化，例如 Codex 的 <code>cached_input_tokens</code> 是
    <code>input_tokens</code> 的子集，已做去重；Claude / OpenAI 的推理 token 已含在 <code>output_tokens</code> 内，
    不再二次累加。</p>
    <h4>六、快捷键</h4>
    <p><code>1</code>~<code>9</code> 切换视图，<code>/</code> 搜索，<code>R</code> 增量重扫，
    <code>Shift+R</code> 强制全量重扫，<code>T</code> 切换主题，<code>E</code> 导出，<code>Esc</code> 关闭弹层，
    <code>?</code> 打开快捷键帮助。</p>`;
  }

  /* ======================================================================
     洞察视图
     ====================================================================== */
  function renderInsights() {
    const D = S.data; if (!D) return;
    const rate = D.config.usd_to_cny;
    const host = $('#insightCards');
    const cards = [];
    // 洞察文案由后端生成（带插值），所以后端同时给中英两份，
    // 这里按当前语言取；缺英文时回退中文，不会出现空卡片。
    const en = S.language === 'en-US';
    const pick = (o, k) => (en && o[k + '_en'] ? o[k + '_en'] : o[k]);
    (D.insights || []).forEach((it) => {
      const card = el('div', 'insight-card');
      let value=pick(it,'value'),desc=pick(it,'desc');
      if(it.amount_usd!=null){
        const amount=displayMoney(it.amount_usd);
        if(it.key==='cache'){
          value=amount;
          desc=en?'Estimated difference at reference input rates.':'按参考输入价估算的缓存读取价差。';
        }else if(it.key==='session'){
          value=amount;
          desc=`${it.action?.tool||''} · ${fmtExact(it.calls)} ${en?'calls':'次调用'} · ${fmtExact(it.tokens)} Token`;
        }else if(it.key==='model'){
          desc=`${it.share}% Token · ${fmtExact(it.calls)} ${en?'calls':'次调用'} · ${en?'Known cost':'已计价'} ${amount}`;
        }
      }
      card.innerHTML = `
        <div class="ic-head">
          <div class="ic-dot" style="background:linear-gradient(140deg,${it.tone},${it.tone}aa)">${esc(it.glyph)}</div>
          <div class="ic-title">${esc(pick(it, 'title'))}</div>
        </div>
        <div class="ic-value" ${['model','up','down','peak'].includes(it.key) ? 'data-no-countup' : ''} style="color:${it.tone}">${esc(value)}</div>
        <div class="ic-desc" ${it.key === 'session' ? 'data-no-countup' : ''}>${esc(desc)}</div>`;
      if (it.action && it.action.type === 'session') {
        card.style.cursor = 'pointer';
        card.tabIndex=0;card.setAttribute('role','button');
        card.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();card.click();}};
        card.title = en ? 'Click to view this session' : '点击查看这次会话的明细';
        card.onclick = () => openSession(it.action.session, it.action.tool, it.action.project);
      }
      cards.push(card);
    });
    if (!cards.length) {
      host.innerHTML = `<div class="empty">${en
        ? 'No data to summarize in this range'
        : '当前时间范围内还没有可提炼的数据'}</div>`;
    } else {
      chunkMount(host, cards, undefined, () => animateNumericElements(host));
    }

    /* 周期对比 */
    const C = D.compare || {};
    const enC = S.language === 'en-US';
    $('#cmpSub').textContent = C.has_prev
      ? `${C.period[0]} ~ ${C.period[1]}${enC ? '  vs  ' : '　对比　'}${C.prev_period[0]} ~ ${C.prev_period[1]}`
      : (enC ? 'All time (no previous period to compare)' : '全部时间（无法对比上一周期）');
    const box = $('#compareBox');
    box.innerHTML = '';
    if (!C.has_prev) {
      box.innerHTML = `<div class="empty">${enC
        ? 'Choose a period such as last 7 / 30 / 90 days to compare with the previous one'
        : '选择「近 7 / 30 / 90 天」等周期后即可与上一个等长周期对比'}</div>`;
    } else {
      const head = el('div', 'cmp-row cmp-head',
        `<div>${enC ? 'Source' : '来源'}</div><div class="cmp-num">${enC ? 'Current' : '本期'}</div>` +
        `<div class="cmp-num">${enC ? 'Previous' : '上期'}</div><div class="cmp-delta">${enC ? 'Change' : '变化'}</div>`);
      box.appendChild(head);
      const mk = (name, color, cur, prev, delta) => {
        const row = el('div', 'cmp-row');
        const cls = delta == null ? 'cmp-flat' : (delta > 0 ? 'cmp-up' : (delta < 0 ? 'cmp-down' : 'cmp-flat'));
        row.innerHTML = `
          <div class="cmp-name"><span class="sw" style="width:8px;height:8px;border-radius:3px;
            background:${color};display:inline-block"></span>${esc(name)}</div>
          <div class="cmp-num">${fmtExact(cur)}</div>
          <div class="cmp-num mut" style="color:var(--muted)">${fmtExact(prev)}</div>
          <div class="cmp-delta ${cls}">${delta == null ? (enC ? 'New' : '新增') : pct(delta)}</div>`;
        return row;
      };
      box.appendChild(mk(enC ? 'Total' : '总计', ROLE.total(), C.current.total, C.current.total_prev, C.current.total_delta));
      box.appendChild(mk(enC ? 'Input' : '输入', ROLE.input(), C.current.input, C.current.input_prev, C.current.input_delta));
      box.appendChild(mk(enC ? 'Output' : '输出', ROLE.output(), C.current.output, C.current.output_prev, C.current.output_delta));
      box.appendChild(mk(enC ? 'Cache read' : '缓存读', ROLE.cRead(), C.current.cache_read, C.current.cache_read_prev, C.current.cache_read_delta));
      (C.tools || []).slice(0, 8).forEach((t) => {
        const meta = (D.tool_meta || {})[t.tool] || {};
        const c = meta.color || palette()[0];
        const row = el('div', 'cmp-row');
        const cls = t.delta == null ? 'cmp-flat' : (t.delta > 0 ? 'cmp-up' : (t.delta < 0 ? 'cmp-down' : 'cmp-flat'));
        row.innerHTML = `
          <div class="cmp-name"><span style="width:8px;height:8px;border-radius:3px;
            background:${c};display:inline-block"></span>${esc(toolName(meta, t.tool))}
            <span style="color:var(--muted);font-size:10.5px">${fmtExact(t.requests)}${enC ? ' calls' : ' 次'}</span></div>
          <div class="cmp-num">${fmtExact(t.current)}</div>
          <div class="cmp-num" style="color:var(--muted)">${fmtExact(t.previous)}</div>
          <div class="cmp-delta ${cls}">${t.delta == null ? (enC ? 'New' : '新增') : pct(t.delta)}</div>`;
        box.appendChild(row);
      });
    }

    /* 预算 */
    renderBudget(D.budget, rate);

    /* 用量高峰：按「日期 × 工具」找最集中的组合 */
    const peakHost = $('#peakList');
    peakHost.innerHTML = '';
    const daily = (D.daily || []).slice().sort((a, b) => b.total - a.total).slice(0, 5);
    if (!daily.length) peakHost.innerHTML = '<div class="empty">暂无数据</div>';
    const maxD = Math.max(1, ...daily.map((d) => d.total));
    daily.forEach((d, i) => {
      const row = el('div', 'rank-row');
      row.innerHTML = `
        <div class="rank-badge" style="background:linear-gradient(140deg,${ROLE.total()},${ROLE.output()})">${i + 1}</div>
        <div class="rank-main">
          <div class="rank-top"><span class="rank-name">${esc(d.day)}</span>
            <span class="rank-val">${fmt(d.total)}</span></div>
          <div class="rank-track"><div class="rank-fill" style="width:${Math.max(2, d.total / maxD * 100)}%;
            animation-delay:${i * 45}ms;background:linear-gradient(90deg,${ROLE.total()},${ROLE.input()})"></div></div>
          <div class="rank-sub"><span>${fmtExact(d.requests)}${isEn() ? " calls" : " 次调用"}</span><span>${money(d.cost, rate)}</span></div>
        </div>
        <div style="font-family:var(--mono);font-size:11px;color:var(--muted)">${(d.total * 100 / (D.summary.total || 1)).toFixed(1)}%</div>`;
      peakHost.appendChild(row);
    });

    /* 缓存效率 */
    const s = D.summary;
    const hit = (window.TLUsage.cacheRatio(s) || 0) * 100;
    const cacheSave = (D.insights || []).find((x) => x.key === 'cache');
    $('#cacheStat').innerHTML = `
      <div class="cs-row" title="${esc(window.TLUsage.cacheTitle(s, isEn()))}"><span>${isEn() ? 'Input cache hit rate' : '输入缓存命中率'}</span><b>${window.TLUsage.cacheLabel(s, isEn())}</b></div>
      <div class="cs-bar"><i style="width:${Math.min(100, hit).toFixed(1)}%"></i></div>
      <div class="cs-row"><span>缓存读 Token</span><b>${fmt(s.cache_read)}</b></div>
      <div class="cs-row"><span>未缓存输入</span><b>${fmt(s.input)}</b></div>
      <div class="cs-row"><span>${isEn() ? 'Cache write' : '缓存写入'}</span><b>${fmt(s.cache_write)}</b></div>
      <div class="cs-row"><span>估算节省</span><b style="color:var(--ok)">${cacheSave ? displayMoney(cacheSave.amount_usd) : '—'}</b></div>
      <div class="cs-row"><span>整体记录费用</span><b>${money(s.cost, rate)}</b></div>`;
  }

  function renderPeriodReview() {
    const host=$('#periodReview'), data=S.data, s=data.summary, en=isEn();
    const t=(zh,english)=>en?english:zh;
    const peak=(data.daily||[]).filter(d=>d.requests||d.total)
      .reduce((best,row)=>!best||row.cost>best.cost?row:best,null);
    const session=(data.insights||[]).find(item=>item.key==='session');
    const actions=[];
    function item(label,value,detail,action) {
      actions.push(action);
      return `<button type="button" class="review-item" title="${esc(detail)}">
        <span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(detail)}</small><i aria-hidden="true">↗</i>
      </button>`;
    }
    const tiles=[];
    if(peak?.cost>0) tiles.push(item(t('费用峰值日','Peak cost day'),displayMoney(peak.cost),
      peak.day+' · '+fmtExact(peak.requests)+t(' 次调用',' calls'),
      ()=>navigateWithContext('records',{from:peak.day,to:peak.day,query:'',model:'',tool:'',project:'',project_paths:''})));
    if(session?.amount_usd>0&&session.action?.session) {
      const a=session.action;
      const project=String(a.project||'').split(/[\\/]/).filter(Boolean).pop()||a.tool;
      tiles.push(item(t('最高费用会话','Costliest session'),displayMoney(session.amount_usd),
        project+' · '+a.tool,()=>openSession(a.session,a.tool,a.project)));
    }
    const budget=data.budget;
    if(!budget?.limit&&featureEnabled('nav_manage')&&s.cost>0&&S.range!=='all'){
      tiles.push(item(t('成本异常','Cost changes'),t('查看增长原因','Review increases'),
        t('按模型、项目或工具分析','By model, project or tool'),()=>navigateWithContext('manage',{tab:'anomalies',cost_basis:'total_cost'})));
    } else if(budget?.limit){
      const unit=budget.metric==='cost'?displayMoney:fmt;
      tiles.push(item(budget.period==='week'?t('本周预算','Weekly budget'):t('本月预算','Monthly budget'),
        (budget.ratio*100).toFixed(1)+'%',unit(budget.used)+' / '+unit(budget.limit),
        ()=>featureEnabled('nav_insights')?switchView('insights'):window.TLWorkbench.showPrefs('budget')));
    } else if(s.unknown_records&&featureEnabled('nav_manage')){
      tiles.push(item(t('待核对','To review'),fmtExact(s.unknown_records)+t(' 条未定价',' unpriced'),
        t('查看未定价模型','Review unpriced models'),()=>{switchView('manage');window.TLManage?.selectTab('quality');}));
    } else if(featureEnabled('nav_assistant')){
      tiles.push(item(t('AI 助手','AI Assistant'),t('分析本期用量','Review usage'),
        t('先看本地摘要，无需连接模型','Local summary available offline'),()=>{
          navigateWithContext('assistant',{range:S.range,cost_basis:'total_cost'});
          window.TLAssistant?.showTab('chat');
        }));
    }
    host.hidden=!tiles.length||!s.records;
    host.innerHTML=tiles.join('');
    host.querySelectorAll('button').forEach((button,i)=>button.onclick=actions[i]);
  }

  function renderBudget(b, rate) {
    const host = $('#budgetChart');
    if (!b || b.metric === 'none' || !b.limit) {
      host.innerHTML=`<div class="empty budget-empty">
        <i class="ico i-wallet"></i><b>${isEn()?'No budget set':'尚未设置预算'}</b>
        <button class="btn btn-ghost" type="button">${isEn()?'Set a budget':'设置预算'} →</button></div>`;
      host.querySelector('button').onclick=()=>window.TLWorkbench.showPrefs('budget');
      $('#budgetSub').textContent = isEn() ? 'Track token or cost limits' : '按自然周或自然月跟踪用量与费用';
      $('#budgetMeta').innerHTML = '';
      return;
    }
    const isCost = b.metric === 'cost';
    const showed = Math.min(1, b.ratio);
    const size = 176, r = 66, sw = 16, cx = size / 2, cy = size / 2;
    const C = 2 * Math.PI * r;
    const col = b.over ? ROLE.danger() : (b.ratio >= b.warn_ratio ? ROLE.warn() : ROLE.ok());
    const svgEl = svg('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size });
    svgEl.appendChild(svg('circle', { cx, cy, r, fill: 'none', stroke: 'currentColor',
      'stroke-opacity': .08, 'stroke-width': sw }));
    const arc = svg('circle', {
      cx, cy, r, fill: 'none', stroke: col, 'stroke-width': sw, 'stroke-linecap': 'round',
      'stroke-dasharray': `${showed * C} ${C}`, transform: `rotate(-90 ${cx} ${cy})`,
    });
    arc.style.animation = 'none';
    svgEl.appendChild(arc);
    const t1 = svg('text', { x: cx, y: cy - 2, 'text-anchor': 'middle', 'font-size': 24,
      'font-weight': 650, fill: 'currentColor', 'font-family': 'var(--mono)' });
    t1.textContent = (b.ratio * 100).toFixed(1) + '%';
    t1.setAttribute('data-countup', '');
    const t2 = svg('text', { x: cx, y: cy + 18, 'text-anchor': 'middle', 'font-size': 10.5,
      fill: 'currentColor', 'fill-opacity': .5 });
    t2.textContent = isCost ? (isEn() ? 'Cost budget' : '成本预算')
                            : (isEn() ? 'Token budget' : 'Token 预算');
    svgEl.append(t1, t2);
    host.innerHTML = '';
    host.appendChild(svgEl);
    $('#budgetSub').textContent = b.over
      ? (isEn() ? 'Over budget' : '已超出预算')
      : (b.ratio >= b.warn_ratio
          ? (isEn() ? 'Approaching limit' : '接近上限')
          : (isEn() ? 'Within budget' : '在预算内'));
    $('#budgetMeta').innerHTML = `<p class="mut">${esc(b.start || '')} — ${esc(b.end || '')}</p>` +
      [b.tokens, b.cost].filter((m) => m && m.limit).map((m) => {
        const cost = m.metric === 'cost', format = cost ? money : fmtExact;
        return `<div class="rowline"><span>${cost ? window.TLMoney?.currency() || 'USD' : 'Token'}</span><b>${format(m.used)} / ${format(m.limit)} · ${(m.ratio * 100).toFixed(1)}%</b></div><div class="rowline mut"><span>${isEn() ? 'Projected at period end' : '预计账期结束'}</span><span>${format(m.forecast)}</span></div>`;
      }).join('');
  }

  function checkBudget(b) {
    if (b && b.tokens && b.cost) {
      [b.tokens, b.cost].forEach((metric) => checkBudget({...metric, start:b.start, end:b.end}));
      return;
    }
    if (!b || b.metric === 'none' || !b.limit) return;
    if (!b.over && b.ratio < (b.warn_ratio || 0.8)) return;
    const key = ['tl.budget', b.start, b.metric, b.limit, b.over ? 'over' : 'warn'].join(':');
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
    const isCost = b.metric === 'cost';
    const used = isCost ? money(b.used) : b.used.toLocaleString(isEn() ? 'en-US' : 'zh-CN') + ' tokens';
    const lim = isCost ? money(b.limit) : b.limit.toLocaleString(isEn() ? 'en-US' : 'zh-CN');
    if (b.over) toast(`已超出本期预算：${used} / ${lim}`, 'err', 6500);
    else toast(`本期预算已用 ${(b.ratio * 100).toFixed(0)}%（${used} / ${lim}）`, 'warn', 5200);
  }

  /* ======================================================================
     会话详情抽屉
     ====================================================================== */
  async function openSession(session, tool, project, scope = null) {
    if (!session) return;
    const request = ++S.sessionRequest;
    const mask = $('#drawerMask'), dr = $('#drawer');
    if(!S.drawerOpen)S.drawerOrigin=document.activeElement;
    S.drawerOpen=true;dr.inert=false;
    $('#app').inert=true;
    mask.classList.add('on'); dr.classList.add('on');
    $('#drawerClose').focus({preventScroll:true});$('#drawerBody').scrollTop=0;
    $('#drawerTitle').setAttribute('data-no-translate', '');
    $('#drawerSub').setAttribute('data-no-translate', '');
    $('#drawerTitle').textContent = isEn() ? 'Session details' : '会话详情';
    $('#drawerSub').textContent = session;
    $('#drawerBody').innerHTML = '<div class="spin" style="margin-top:40px"></div>';
    try {
      const q = new URLSearchParams({ session, limit: '300', range: scope?.range || S.range });
      q.set('cost_basis', scope?.cost_basis || currentContext().cost_basis);
      if (tool) q.set('tool', tool);
      if (project != null) q.set('project', project);
      if (scope) {
        for (const key of ['model','from','to','q','project_paths']) if (scope[key]) q.set(key, scope[key]);
      } else if (S.view === 'records') {
        for (const [key, value] of Object.entries({from:S.recFrom,to:S.recTo,model:S.recModel,q:S.query})) {
          if (value) q.set(key, value);
        }
      }
      const d = await api('/api/session?' + q.toString());
      // 慢响应可能属于上一次点击（或抽屉已关闭），直接丢弃。
      if (request !== S.sessionRequest) return;
      d.cost_basis = q.get('cost_basis');
      renderSessionDrawer(d);
    } catch (e) {
      if (request !== S.sessionRequest) return;
      $('#drawerBody').innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
    }
  }

  function closeDrawer() {
    S.sessionRequest++;
    S.drawerOpen = false;
    $('#drawerMask').classList.remove('on');
    $('#drawer').classList.remove('on');$('#drawer').inert=true;
    $('#app').inert=false;S.drawerOrigin?.focus?.({preventScroll:true});S.drawerOrigin=null;
    syncNumberMotions();
  }

  function renderSessionDrawer(d) {
    const meta = (S.data && S.data.tool_meta || {})[d.tool] || {};
    const rate = (S.data && S.data.config.usd_to_cny) || 7.2;
    const body = $('#drawerBody');
    $('#drawerTitle').textContent = d.project || (isEn() ? 'Session details' : '会话详情');
    $('#drawerSub').innerHTML = `${esc(toolName(meta, d.tool))} · <span data-countup>${isEn() ? `${d.records} records` : `${d.records} 条记录`}</span>`;
    const maxDay = Math.max(1, ...(d.daily || []).map((x) => x.total));
    const maxTurn = Math.max(1, ...(d.turns || []).map((x) => x.total));
    body.innerHTML = `
      <div class="kpis" style="grid-template-columns:repeat(2,1fr);gap:9px">
        ${dkpi(isEn() ? 'Total tokens' : 'Token 合计', fmt(d.total), fmtExact(d.total))}
        ${dkpi(isEn() ? 'Model calls' : '调用次数', fmtExact(d.requests), '')}
        ${dkpi(isEn() ? 'Input / output' : '输入 / 输出', fmt(d.input) + ' / ' + fmt(d.output), '')}
        ${dkpi(isEn() ? 'Cache hit rate' : '缓存命中率', window.TLUsage.cacheLabel(d, isEn()), isEn() ? 'Cache read / all input' : '缓存读 / 全部输入')}
        ${dkpi(isEn() ? 'Tokens / call' : '均次消耗', averageLabel(d), isEn() ? 'Tokens per model call' : '每次模型调用的 Token 用量')}
        ${dkpi(({total_cost:isEn()?'Saved cost':'采集时保存金额',historical_cost:isEn()?'Prices at call date':'调用日价格估算',repriced_cost:isEn()?'Current prices':'现价估算'})[d.cost_basis] || (isEn()?'Known cost':'已计价费用'), displayMoney(d.cost), window.TLMoney?.coverage(d) || '')}
      </div>
      <h4 class="dsec">${isEn() ? 'Date range' : '时间范围'}</h4>
      <div class="prose" style="font-size:12px">${dtime(d.first_ts)} → ${dtime(d.last_ts)}
        <span data-countup style="color:var(--muted)">${isEn() ? `(${d.daily.length} active days)` : `（${d.daily.length} 个活跃日）`}</span></div>

      <h4 class="dsec">${isEn() ? 'Daily usage' : '每日用量'}</h4>
      <div class="dbar">${(d.daily || []).map((x) => `
        <div class="dbar-col" title="${x.day}${isEn() ? ': ' : '：'}${fmtExact(x.total)} tokens / ${x.requests}${isEn() ? ' calls' : ' 次'}">
          <i style="height:${Math.max(3, x.total / maxDay * 100)}%"></i>
          <span>${x.day.slice(5)}</span>
        </div>`).join('')}</div>

      <h4 class="dsec">${isEn() ? 'Model breakdown' : '模型构成'}</h4>
      <div class="table-wrap"><table class="tbl">
        <thead><tr><th>${isEn() ? 'Model' : '模型'}</th><th class="num">Token</th>
        <th class="num">${isEn() ? 'Calls' : '调用'}</th><th class="num">${isEn() ? 'Cost' : '成本'}</th>
        <th style="width:96px">${isEn() ? 'Share' : '占比'}</th></tr></thead>
        <tbody>${(d.models || []).map((m) => `
          <tr><td data-no-translate>${esc(m.model)}</td><td class="num">${fmtExact(m.total)}</td>
          <td class="num mut">${fmtExact(m.requests)}</td><td class="num" title="${esc(money(m.cost, rate))}">${displayMoney(m.cost)}</td>
          <td><div class="bar-mini"><i style="width:${m.total / Math.max(1, d.total) * 100}%;
            background:linear-gradient(90deg,${ROLE.total()},${ROLE.output()})"></i></div></td></tr>`).join('')}
        </tbody></table></div>

      <h4 class="dsec">${isEn() ? 'Turn-level detail' : '逐轮明细'}<span style="color:var(--muted);font-weight:400">${isEn() ? ' (oldest first)' : '（按时间升序）'}</span></h4>
      <div class="turns">${(d.turns || []).map((t) => `
        <div class="turn">
          <div class="turn-top">
            <span class="turn-time">${dtime(t.ts)}</span>
            <span class="turn-model" data-no-translate>${esc(t.model || '—')}</span>
            <span class="turn-total">${fmtExact(t.total)}</span>
          </div>
          <div class="turn-bar"><i style="width:${Math.max(2, t.total / maxTurn * 100)}%"></i></div>
          <div class="turn-meta">${isEn() ? 'Input' : '输入'} ${fmtExact(t.input)} · ${isEn() ? 'Output' : '输出'} ${fmtExact(t.output)} ·
            ${isEn() ? 'Cache read' : '缓存读'} ${fmtExact(t.cache_read)} · <span title="${esc(window.TLUsage.cacheTitle(t, isEn()))}">${isEn() ? 'Cache hit' : '命中'} ${window.TLUsage.cacheLabel(t, isEn())}</span> · ${t.cost_kind==='unknown'?(isEn()?'Unpriced':'未定价'):displayMoney(t.cost || 0)}</div>
        </div>`).join('')}</div>`;
    if(window.TLResponsive)window.TLResponsive.apply($('#drawer'));
    animateNumericElements($('#drawer'));
  }
  const dkpi = (label, value, sub) => `
    <div class="kpi" style="padding:12px 14px">
      <div class="label">${label}</div>
      <div class="value" style="font-size:19px">${value}</div>
      ${sub ? `<div class="sub" style="font-family:var(--mono)">${sub}</div>` : ''}
    </div>`;

  // 明细每页条数：默认 100，可在设置里调整；保持 API 与界面的上限一致。
  // 用函数读取而不是常量，这样用户在设置页改完立刻生效、不用刷新。
  const REC_PAGE_DEFAULT = 100;
  const REC_PAGE_MIN = 50;
  const REC_PAGE_MAX = 2000;
  function recPage() {
    const c = (S.data && S.data.config) || (S.boot && S.boot.config) || {};
    const n = parseInt(c.records_page, 10);
    const configured = Number.isFinite(n) ? Math.min(REC_PAGE_MAX, Math.max(REC_PAGE_MIN, n)) : REC_PAGE_DEFAULT;
    if (S.recConfiguredSize !== configured) {
      S.recConfiguredSize = configured; S.recPageSize = null;
    }
    return S.recPageSize || configured;
  }
  // 各列表/排行最多渲染多少行（设置里的「列表最多展示」）
  function listCap(dflt = 40) {
    const c = (S.data && S.data.config) || (S.boot && S.boot.config) || {};
    const n = parseInt(c.list_cap, 10);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(500, Math.max(10, n));
  }

  function openAbout() {
    // 关于弹窗是静态 HTML，里面混着版本号等动态值，所以在这里
    // 按当前语言把可变文案写一遍，而不是靠翻译层逐节点替换。
    const en = isEn();
    const set = (sel, zh, english) => { const n = $(sel); if (n) n.textContent = en ? english : zh; };
    set('#aboutTitle', '关于', 'About');
    set('#aboutRuntimeLabel', '运行方式', 'Runtime');
    set('#aboutRuntimeValue', 'Tauri 桌面 · 本地统计', 'Tauri desktop · local analytics');
    set('#aboutScopeLabel', '数据范围', 'Data scope');
    set('#aboutProjectLabel', '项目主页', 'Project home');
    set('#aboutScopeValue', '本机日志与导入数据', 'Local logs and imported data');
    $('#aboutVersionValue').textContent = 'v'+(S.boot?.version || '1.5.0');
    set('#aboutVersionLabel', '版本', 'Version');
    set('#aboutAuthorLabel', '作者', 'Author');
    set('#aboutCopy', 'TokenLens 汇总本机和导入的 AI 用量，支持费用核对、分页明细、用量分析与周期报告。'
      + '用量统计在本机完成；使用 AI 功能时，输入会发送到你选择的服务。',
      'TokenLens combines local and imported AI usage, with cost review, paged records and concurrent AI tools. '
      + 'Usage analytics stay local. AI features send your input to the service you choose.');
    $('#aboutMask').classList.add('on');
    $('#aboutClose').focus();
  }

  function closeAbout() {
    $('#aboutMask').classList.remove('on');
  }

  function openMethodology() {
    $('#methodMask').classList.add('on');
    $('#methodClose').focus();
  }

  function closeMethodology() {
    $('#methodMask').classList.remove('on');
  }

  /* ---- 本地历史（只存提示词与结果，不含任何密钥） ---- */
  const PL_HIST = 'tl.pl.hist';
  function readPromptHistory() {
    try {
      const all = JSON.parse(localStorage.getItem(PL_HIST) || '[]');
      return Array.isArray(all) ? all : [];
    } catch (_) { return []; }
  }
  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(okMsg || '已复制', 'ok');
      return true;
    } catch (e) {
      const ta = el('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
      ta.remove();
      toast(ok ? (okMsg || '已复制') : '复制失败，请手动选中复制', ok ? 'ok' : 'err');
      return ok;
    }
  }


  function doSearch(v) {
    saveCurrentNavigation();
    S.query = (v || '').trim();
    $('#searchBox').classList.toggle('has-value', !!S.query);
    S.recCache = {};
    S.recOffset = 0;delete S.rendered.records;
    if (S.query && S.view !== 'records') switchView('records',{scroll:0});
    else if (S.view === 'records') renderRecords();
    renderNavigationContext();
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme-pref')
      || (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
    const i = THEME_CYCLE.indexOf(cur);
    applyTheme(THEME_CYCLE[(i < 0 ? 0 : i + 1) % THEME_CYCLE.length]);
  }

  function exportQuery(fmt) {
    const q = new URLSearchParams({fmt, range: S.range});
    if (S.view === 'records') {
      for (const [name, value] of Object.entries({tool:S.recTool, project:S.recProject,
        model:S.recModel, project_paths:S.recProjectPaths, from:S.recFrom, to:S.recTo, order:S.recOrder,cost_basis:currentContext().cost_basis})) {
        if (value) q.set(name, value);
      }
    }
    if (S.query && S.view==='records') q.set('q', S.query);
    return q;
  }

  async function copySummary() {
    if (S.view === 'records') {
      const q = exportQuery('md');
      q.set('lang', S.language || 'zh-CN');
      const response = await fetch('/api/export?' + q.toString(), {headers: {'X-TokenLens': '1'}});
      if (!response.ok) throw new Error(isEn() ? 'Export failed' : '导出失败');
      return copyText(await response.text(), isEn() ? 'Filtered summary copied' : '筛选汇总已复制');
    }
    const D = S.data; if (!D) return;
    const s = D.summary;
    const en = isEn();
    const loc = en ? 'en-US' : 'zh-CN';
    const n = (v) => (+v || 0).toLocaleString(loc);
    // 导出的文本要跟着界面语言走：英文用户拿到一份中英混排的汇总没有意义。
    const lines = en ? [
      `TokenLens · ${rangeLabel(D)}`,
      `Total tokens: ${n(s.total)}`,
      `Input ${n(s.input)} / Output ${n(s.output)} / Cache read ${n(s.cache_read)}`,
      `${n(s.requests)} calls · ${s.sessions} sessions · ${window.TLUsage.cacheLabel(s, true)} input cache hit`,
      `Recorded cost ${money(s.cost, D.config.usd_to_cny)} · saved charges and estimates`,
      s.unknown_records==null?'Cost completeness is shown in Cost management':window.TLMoney?.coverage(s),
      '',
      'Breakdown by source:',
      ...D.tools.map((t) => `  ${t.name}: ${n(t.total)} tokens (${t.share}%)`),
    ] : [
      `tokenlens · ${D.range_label}`,
      `总 Token：${n(s.total)}`,
      `输入 ${n(s.input)} / 输出 ${n(s.output)} / 缓存读 ${n(s.cache_read)}`,
      `调用 ${n(s.requests)} 次 · ${s.sessions} 个会话 · 输入缓存命中 ${window.TLUsage.cacheLabel(s, false)}`,
      `记录费用 ${money(s.cost, D.config.usd_to_cny)} · 实付 + 已记录估算`,
      s.unknown_records==null?'费用完整性见成本管理':window.TLMoney?.coverage(s),
      '',
      '来源明细：',
      ...D.tools.map((t) => `  ${t.name}：${n(t.total)} tokens（${t.share}%）`),
    ];
    copyText(lines.join('\n'), en ? 'Summary copied to clipboard' : '汇总已复制到剪贴板');
  }

  /* 卡片悬停高光已改为纯 CSS（见 app.css 的 .card:hover::before）。
     原先的「指针跟随聚光」要在 document 上监听 pointermove、每次 closest() 再写 CSS 变量，
     滚动/移动鼠标时会不断触发样式失效，收益远小于开销，故移除。 */

  /* 按钮涟漪 */
  /* 骨架屏 */
  function showSkeleton() {
    $('#kpis').innerHTML = `<div class="skeleton sk-kpis"></div>`;
  }

  /* 首次加载失败：骨架屏必须换成可操作的错误态，否则首页会永远空白。 */
  function showLoadError(message) {
    if (S.data) return;
    const host = $('#kpis');
    if (!host) return;
    host.innerHTML = `<div class="card" style="grid-column:1/-1;padding:22px 18px;text-align:center">
      <div class="mut">${isEn() ? 'Could not load dashboard data.' : '数据加载失败，暂时无法显示总览。'}</div>
      ${message ? `<div class="mut" style="font-size:12px;margin-top:4px">${esc(message)}</div>` : ''}
      <button type="button" class="btn btn-primary btn-xs" style="margin-top:12px" data-retry-load>${isEn() ? 'Retry' : '重试'}</button>
    </div>`;
    const retry = $('[data-retry-load]', host);
    if (retry) retry.onclick = () => { showSkeleton(); load(false, true); };
  }

  /* 键盘快捷键 */
  function initKeys() {
    const isTyping = t => t && (t.matches('input,textarea,select') || t.isContentEditable);
    document.addEventListener('keydown', (e) => {
      if(e.defaultPrevented || e.isComposing || document.querySelector('dialog[open],.preset-editor'))return;
      if (e.key === 'Escape') {
        if(!$('#rangePop').hidden){$('#rangePop').hidden=true;$('#rangeCustomBtn').focus();return;}
        if (S.drawerOpen) return closeDrawer();
        if ($('#aboutMask').classList.contains('on')) return closeAbout();
        if ($('#methodMask').classList.contains('on')) return closeMethodology();
        $('#helpMask').classList.remove('on');
        $('#exportMenu').classList.remove('on');
        $('#exportBtn').classList.remove('open');
        if (document.activeElement && isTyping(document.activeElement)) document.activeElement.blur();
        return;
      }
      if (isTyping(e.target) || S.drawerOpen || document.querySelector('.modal-mask.on')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/' ) {
        e.preventDefault();
        if(!$('#searchBox').getClientRects().length)switchView('records');
        $('#searchInput').focus(); return;
      }
      if (e.key === '?') { $('#keysBtn').click(); return; }
      if (e.key >= '1' && e.key <= '9') {
        const v = VIEW_KEYS[parseInt(e.key, 10) - 1];
        if (v) switchView(v);
        return;
      }
      if (e.key === '0') {
        const v = VIEW_KEYS[9];
        if (v) switchView(v);
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'r') { e.shiftKey ? startScan(true) : startScan(false); }
      else if (k === 't') toggleTheme();
      else if (k === 'e' && $('#exportBtn').getClientRects().length) $('#exportBtn').click();
      else if (k === 's') startScan(false);
      else if (k === 'g') switchView('overview');
    });
  }

  /* 自动增量扫描 */
  let autoWatchGeneration = 0, observedScanFinish = 0;
  function scheduleAutoScan(minutes) {
    // The service owns scan scheduling. A visible page only watches the small
    // status response so automatic scans can refresh this dashboard too.
    const generation = ++autoWatchGeneration;
    clearTimeout(S.autoTimer); S.autoTimer = null;
    if (!(Number(minutes) > 0) || uiHidden()) return;
    const watch = async () => {
      if (generation !== autoWatchGeneration || uiHidden()) return;
      try {
        if (!S.scanAbort) {
          const status = await api('/api/scan/status');
          if (generation !== autoWatchGeneration || uiHidden()) return;
          if (status.running) pollScan();
          else if (status.finished > observedScanFinish) {
            applyScanState({...status, fresh:false}, true);
            clearDashboardCache(); await load(true, true);
          }
        }
      } catch (_) { /* The next visible check retries a temporarily unavailable service. */ }
      if (generation === autoWatchGeneration && !uiHidden()) S.autoTimer = setTimeout(watch, 15000);
    };
    S.autoTimer = setTimeout(watch, 15000);
  }
  document.addEventListener('visibilitychange', () => {
    scheduleAutoScan(((S.data || {}).config || (S.boot || {}).config || {}).auto_scan_minutes);
  }, {passive:true});


  const TITLES = {
    overview: ['总览', 'AI 编程工具与助手的用量和费用'],
    insights: ['洞察', '用量变化、高峰时段与预算进度'],
    tools: ['按工具', '每个工具各自的用量与趋势'],
    models: ['按模型', '各模型的用量、费用和单价'],
    projects: ['按项目', '按工作目录查看用量和费用'],
    sessions: ['按会话', '单次会话的消耗排行（点击行可下钻）'],
    sources: ['数据源', '本地日志、采集状态与用量导入'],
    manage: ['成本管理', '项目预算、数据质量、价格版本与账单核对'],
    assistant: ['AI 助手', '本地用量速览、报告与模型定价'],
    records: ['明细流水', '逐条调用记录，可搜索与导出'],
    settings: ['设置', '界面偏好、扫描自动化、预算与自定义数据源'],
  };
  const VIEW_KEYS = $$('#nav a[data-view]').map(a=>a.dataset.view);

  const NAV_FEATURES = {insights:'nav_insights',tools:'nav_tools',models:'nav_models',
    projects:'nav_projects',sessions:'nav_sessions',sources:'nav_sources',
    manage:'nav_manage',assistant:'nav_assistant'};
  function featureEnabled(key) {
    const c = (S.data && S.data.config) || (S.boot && S.boot.config) || {};
    return cfgValue(c, key, true) !== false;
  }

  function applyFeatureToggles() {
    for (const [view, key] of Object.entries(NAV_FEATURES)) {
      const nav = $(`.nav a[data-view="${view}"]`);
      if (nav) nav.hidden = !featureEnabled(key);
    }
    $('#seeTools').hidden=!featureEnabled('nav_tools');
    $$('.nav-label').forEach(label=>{
      let link=label.nextElementSibling;
      while(link?.matches('a[hidden]'))link=link.nextElementSibling;
      label.hidden=!link?.matches('a');
    });
    $$('[data-nav-feature]').forEach(input => input.checked = featureEnabled(input.dataset.navFeature));
    if (NAV_FEATURES[S.view] && !featureEnabled(NAV_FEATURES[S.view])) switchView('overview', {replace:true});
  }

  // History entries contain only small UI state, never tables or database rows.
  // Cached DOM is reused on return; only changed filters schedule a new query.
  let historySequence = 0, restoringHistory = false, pendingScroll = null;
  const navigationEntries = new Map(), viewPositions = new Map();
  function captureNavigation() {
    return {view:S.view,range:S.range,metric:S.metric,scroll:$('#scroll').scrollTop,
      recTool:S.recTool,recModel:S.recModel,recProject:S.recProject,recProjectPaths:S.recProjectPaths,
      query:S.query,recFrom:S.recFrom,recTo:S.recTo,recOrder:S.recOrder,recOffset:S.recOffset,
      recPageSize:S.recPageSize,ledgerCur:S.ledgerCur,analysisContext:S.analysisContext,
      returnId:S.returnId,pages:Array.from(tablePages, ([key,value])=>[key,{page:value.page,size:value.size,scope:value.scope}]),
      assistant:window.TLAssistant?.getContext?.(),manage:window.TLManage?.getNavigationState?.()};
  }
  function storeHistoryEntry(value, id) {
    navigationEntries.set(id,value);
    if (navigationEntries.size > 60) navigationEntries.delete(navigationEntries.keys().next().value);
  }
  function saveCurrentNavigation() {
    if (restoringHistory || !uiReady) return;
    const value=captureNavigation(), id=history.state?.tlId || ++historySequence;
    viewPositions.set(S.view,value.scroll); storeHistoryEntry(value,id);
    history.replaceState({tlId:id,tl:value},'', '#' + S.view);
    return id;
  }
  function writeNavigation(replace = false) {
    if (restoringHistory) return;
    const value=captureNavigation(), id=replace && history.state?.tlId ? history.state.tlId : ++historySequence;
    storeHistoryEntry(value,id);
    history[replace ? 'replaceState':'pushState']({tlId:id,tl:value},'', '#' + S.view);
  }
  function currentContext() {
    const scoped = S.view==='records' ? {tool:S.recTool,model:S.recModel,project:S.recProject,
      project_paths:S.recProjectPaths,query:S.query,from:S.recFrom,to:S.recTo} : S.view==='assistant'
      ? (window.TLAssistant?.getContext?.() || S.analysisContext || {}) : S.view==='manage'
      ? {cost_basis:window.TLManage?.getNavigationState?.().basis || 'total_cost'} : {};
    return {...scoped,query:scoped.query || scoped.q || '',range:S.range,cost_basis:scoped.cost_basis || (S.view==='records'?S.analysisContext?.cost_basis:null) || 'total_cost'};
  }
  function renderNavigationContext() {
    let host=$('#navigationContext');
    if (!host) {host=el('div','navigation-context');host.id='navigationContext';host.dataset.noTranslate='';$('#scroll').before(host);}
    const analytics=['overview','insights','tools','models','projects','sessions','records','manage','assistant'];
    const show=['records','manage','assistant'].includes(S.view) || !!S.returnId;host.hidden=!show;if(!show)return;
    const context=currentContext(), D=S.data;
    const labels={today:isEn()?'Today':'今天','7d':isEn()?'Last 7 days':'最近 7 天','30d':isEn()?'Last 30 days':'最近 30 天',
      '90d':isEn()?'Last 90 days':'最近 90 天','365d':isEn()?'Last year':'最近一年',all:isEn()?'All time':'全部时间'};
    const chips=[D?.range===S.range ? rangeLabel(D) : labels[S.range] || S.range];
    for (const [key,label] of [['tool',isEn()?'Tool':'工具'],['model',isEn()?'Model':'模型'],['project',isEn()?'Project':'项目'],['query',isEn()?'Search':'搜索']]) {
      if(context[key]){
        const title=key==='project'?(window.TLManage?.projectName?.(context[key]) ||
          tablePages.get('projects')?.rows?.find(r=>r.owner_id===context[key])?.project):null;
        chips.push(label+(isEn()?': ':'：')+(title||context[key]));
      }
    }
    if(context.project_paths) {try {chips.push((isEn()?'Projects: ':'项目：')+JSON.parse(context.project_paths).join(' · '));}catch(_) {}}
    if((context.from || context.to) && S.range!==context.from+'~'+context.to)chips.push(context.from===context.to?context.from:`${context.from || '…'} ~ ${context.to || '…'}`);
    const currency=window.TLMoney?.currency?.() || (cfgValue(D?.config || {},'display_currency',isEn()?'usd':'cny')==='usd'?'USD':'CNY');
    const basis=({total_cost:isEn()?'Saved cost':'采集时保存金额',historical_cost:isEn()?'Prices at call date':'调用日价格估算',repriced_cost:isEn()?'Current prices':'现价估算'})[context.cost_basis];
    if(analytics.includes(S.view))chips.push(`${currency} · ${basis || ''}`);
    const parent=S.returnId && navigationEntries.get(S.returnId);
    // The assistant's scope bar already exposes the period. Preserve all drill-down context.
    if(S.view==='assistant'&&!parent&&chips.length===2&&context.cost_basis==='total_cost'){
      host.hidden=true;return;
    }
    host.innerHTML=(parent?`<button type="button" class="btn btn-ghost btn-xs context-return" id="contextReturn">← ${isEn()?'Return to ':'返回'}${esc((LANG[S.language]?.title[parent.view] || TITLES[parent.view] || [''])[0])}</button>`:'')+
      `<div class="context-chips">${chips.filter(Boolean).map(chip=>`<span class="context-chip" title="${esc(chip)}">${esc(chip)}</span>`).join('')}</div>`+
      (S.view==='records' && featureEnabled('nav_assistant')?`<button type="button" class="btn btn-ghost btn-xs" id="contextAnalyze">${isEn()?'Analyze these records':'分析这些流水'}</button>`:'');
    if(S.view==='records' && (S.query||S.recTool||S.recModel||S.recProject||S.recProjectPaths||S.recFrom||S.recTo)){
      const clear=el('button','text-link',isEn()?'Clear filters':'清除筛选');
      clear.id='clearFilters';clear.type='button';
      clear.onclick=()=>{
        saveCurrentNavigation();S.query=S.recTool=S.recModel=S.recProject=S.recProjectPaths=S.recFrom=S.recTo='';
        S.recOffset=0;syncRecordControls();renderNavigationContext();writeNavigation();renderRecords();
      };
      $('.context-chips',host).appendChild(clear);
    }
    if($('#contextReturn'))$('#contextReturn').onclick=()=>restoreNavigation(parent,true);
    if($('#contextAnalyze'))$('#contextAnalyze').onclick=()=>navigateWithContext('assistant',currentContext());
  }
  function restoreScroll() {
    if (!pendingScroll || pendingScroll.view!==S.view) return;
    const value=pendingScroll;pendingScroll=null;
    requestAnimationFrame(()=>{if(S.view===value.view)$('#scroll').scrollTop=value.scroll;});
  }
  function restoreNavigation(value, replace = false) {
    if(!value)return;restoringHistory=true;
    const rangeChanged=S.range!==value.range;
    if(S.metric!==value.metric)delete S.rendered.overview;
    const recordsChanged=['recTool','recModel','recProject','recProjectPaths','query','recFrom','recTo','recOrder','recOffset','recPageSize'].some(key=>S[key]!==value[key]);
    const pageChanged=(value.pages || []).some(([key,next])=>tablePages.get(key)?.page!==next.page || tablePages.get(key)?.size!==next.size);
    for(const key of ['range','metric','recTool','recModel','recProject','recProjectPaths','query','recFrom','recTo','recOrder','recOffset','recPageSize','ledgerCur','analysisContext','returnId']) {
      if(key in value)S[key]=value[key];
    }
    for(const [key,next] of value.pages || []) {const state=tablePages.get(key) || {request:0};
      if(state.page!==next.page || state.size!==next.size || state.scope!==next.scope)state.cacheKey=null;
      Object.assign(state,next);tablePages.set(key,state);}
    if(recordsChanged)delete S.rendered.records;
    if(pageChanged)for(const key of ['models','projects','sessions'])delete S.rendered[key];
    localStorage.setItem('tl.range',S.range);syncRangeButtons();syncRecordControls();
    window.TLAssistant?.setContext?.(value.assistant || value.analysisContext || {range:S.range});
    window.TLManage?.restoreNavigationState?.(value.manage);
    pendingScroll={view:value.view,scroll:value.scroll || 0};
    switchView(value.view,{history:false,scroll:value.scroll || 0,waitForRange:rangeChanged});restoringHistory=false;
    if(replace)writeNavigation(true);
    if(rangeChanged)load();else if(S.rendered[S.view]===S.epoch)restoreScroll();
  }
  function syncRecordControls() {
    $('#searchInput').value=S.query;$('#searchBox').classList.toggle('has-value',!!S.query);
    $('#recTool').value=S.recTool;$('#recOrder').value=S.recOrder;applyRecDays(S.recFrom,S.recTo,false);
  }
  function navigateWithContext(view, filter = {}) {
    if(NAV_FEATURES[view] && !featureEnabled(NAV_FEATURES[view])) {
      toast(isEn()?'Enable this page in Settings → Feature switches.':'请在设置 → 功能开关中启用此页面。','info');return;
    }
    const origin=saveCurrentNavigation(), next={...currentContext(),...filter,range:filter.range || S.range};
    const rangeChanged=next.range!==S.range;
    S.range=next.range;localStorage.setItem('tl.range',S.range);S.returnId=origin || null;
    S.analysisContext=next;syncRangeButtons();
    if(view==='records') {
      S.recProject=next.project || '';S.recModel=next.model || '';S.recTool=next.tool || '';
      S.recProjectPaths=Array.isArray(next.project_paths)?JSON.stringify(next.project_paths):next.project_paths || '';
      if(S.recProjectPaths)S.recProject='';S.query=next.query || next.q || '';S.recFrom=next.date || next.from || '';S.recTo=next.date || next.to || '';
      S.recOffset=0;delete S.rendered.records;syncRecordControls();
    }
    if(view==='assistant'){window.TLAssistant?.setContext?.({...next,q:next.q || next.query || ''});window.TLAssistant?.showTab?.('chat');}
    if(view==='manage'){
      window.TLManage?.setContext?.(next);
      if(next.tab&&S.rendered.manage===S.epoch)window.TLManage?.selectTab(next.tab,true);
    }
    switchView(view,{originSaved:true,waitForRange:rangeChanged});if(rangeChanged)load();
  }
  window.TLNavigation={context:currentContext,navigate:navigateWithContext,refreshContext:renderNavigationContext,checkpoint:saveCurrentNavigation};

  function switchView(v, options = {}) {
    if (!TITLES[v]) v = 'overview';
    if(NAV_FEATURES[v] && !featureEnabled(NAV_FEATURES[v]))v='overview';
    const changed=v!==S.view;
    const previousContext=currentContext();
    if(uiReady && options.history!==false && !options.originSaved)saveCurrentNavigation();
    if(changed && options.history!==false && !options.originSaved)S.returnId=null;
    hideTip();
    $('#rangePop').hidden=true;
    if(changed&&v!=='records'&&S.query){
      // Search is scoped to the records page. Keep its value there for the return trip.
      $('#searchInput').value='';$('#searchBox').classList.remove('has-value');
    }else if(v==='records'){
      $('#searchInput').value=S.query;$('#searchBox').classList.toggle('has-value',!!S.query);
    }
    const scroll=options.scroll ?? (options.originSaved ? 0 : changed ? viewPositions.get(v) || 0 : $('#scroll').scrollTop);
    $('#scroll').scrollTop = 0;
    S.view = v; localStorage.setItem('tl.view', v);
    if (v !== 'records' && S.recordsAbort) { S.recordsAbort.abort(); S.recordsAbort = null; S.recRequest++; }
    document.documentElement.classList.remove('nav-open');
    if ($('#navToggle')) $('#navToggle').setAttribute('aria-expanded', 'false');
    if(options.history!==false)writeNavigation(options.replace || !changed || !history.state?.tlId);
    $$('.nav a').forEach((a) => { a.classList.toggle('active', a.dataset.view === v); a.setAttribute('aria-current', a.dataset.view === v ? 'page' : 'false'); });
    const cur = $('.view.active'), next = $('.view[data-view="'+v+'"]');
    if (cur !== next) { cur?.classList.remove('active'); next?.classList.add('active'); }
    pruneNumberMotions();
    // Cached views are shown immediately; only the requested cold view renders.
    const titlePack = (LANG[S.language] && LANG[S.language].title[v]) || (LANG['zh-CN'].title[v]) || TITLES[v] || ['', ''];
    const [t, sub] = titlePack;
    const kicker = $('#viewKicker');
    if (kicker) kicker.textContent = v === 'assistant' ? 'AI WORKSPACE' : '';
    $('#viewTitle').textContent = t;
    $('#viewTitle').title = sub;
    $('#viewSub').textContent = sub;
    // 明细页同样需要右上角的时间导航（今天 / 7 天 / 30 天…）：
    // 它和总览共用同一套 rangeSeg，切换时走同一条缓存与动画路径。
    // 设置和数据源页隐藏时间范围。
    const noRange = new Set(['settings', 'sources']);
    const rangeSeg = $('#rangeSeg');
    if (rangeSeg) rangeSeg.classList.toggle('context-hidden', noRange.has(v));
    // 切到明细时把 rangeSeg 的选中态同步为当前范围（可能带着自定义日期）
    if (v === 'records' && rangeSeg) syncRangeButtons();
    // 明细也走同一套缓存（renderRecords 成功后会登记）
    if (v === 'settings' && window.TLAISettings) window.TLAISettings.render(S.language);
    if (v === 'assistant' && window.TLAssistant) {
      const scoped=options.originSaved?currentContext():previousContext;
      window.TLAssistant.setContext?.({...scoped,q:scoped.q || scoped.query || '',range:S.range});
      if (!S.data || S.rendered[v] === S.epoch) window.TLAssistant.render(S.language);
    }
    if (!S.data) {
      if (v === 'records') renderRecords();
      else if (v === 'settings') renderSettings();
      else if (v === 'sources') window.TLLSources?.render(next);
    }
    if (S.data && S.rendered[v] !== S.epoch && !options.waitForRange) scheduleViewRender(v);
    pendingScroll={view:v,scroll};renderNavigationContext();
    if(S.rendered[v]===S.epoch || v==='assistant')restoreScroll();
  }

  let viewRenderFrame = 0;
  function scheduleViewRender(view) {
    if (viewRenderFrame) cancelAnimationFrame(viewRenderFrame);
    viewRenderFrame = requestAnimationFrame(() => {
      viewRenderFrame = 0;
      if (view !== S.view || !S.data) return;
      renderView(view);
      if (view !== 'records') S.rendered[view] = S.epoch;
      if (!['records','models','projects','sessions','manage'].includes(view)) restoreScroll();
    });
  }

  /**
   * 分帧挂载：把一批节点分多次插入，每帧只占用 budget 毫秒。
   * 用于卡片数量多的视图（数据源图鉴 30 张），避免冷渲染时单帧塞太多导致掉帧。
   */
  function chunkMount(host, nodes, budget, onDone) {
    host.innerHTML = '';
    const ticket = (host._mountTicket || 0) + 1;
    host._mountTicket = ticket;
    let i = 0;
    const total = nodes.length;
    // 空批次也要回调：调用方可能靠 onDone 追加固定尾部节点（如"未安装"汇总卡）。
    if (!total) { if (onDone) onDone(); return; }
    const step = () => {
      if (!host.isConnected || host._mountTicket !== ticket) return;
      const t0 = performance.now();
      const frag = document.createDocumentFragment();
      // 至少插一个，避免极端情况下卡住
      frag.appendChild(nodes[i++]);
      while (i < total && performance.now() - t0 < (budget || 6)) {
        frag.appendChild(nodes[i++]);
      }
      host.appendChild(frag);
      if (i < total) requestAnimationFrame(step);
      else if (onDone) onDone();
    };
    step();
  }

  /** 数据或配置变了：所有已渲染的视图都要作废。 */
  function invalidateViews() {
    S.epoch++;
    S.rendered = {};
    S.recCache = {};
    S.recRequest++;
    if (S.recordsAbort) { S.recordsAbort.abort(); S.recordsAbort = null; }
  }

  function renderView(v, chartsOnly) {
    if (!S.data) return;
    const started = performance.now();
    if (v === 'overview') { chartsOnly ? renderCharts() : renderOverview(); }
    else if (v === 'insights') renderInsights();
    else if (v === 'tools') renderTools();
    else if (v === 'models') {
      renderModelTable();
      requestAnimationFrame(() => {if(S.view==='models')renderLedger();});
    }
    else if (v === 'projects') renderProjectTable();
    else if (v === 'sessions') renderSessionTable();
    else if (v === 'sources') renderSources();
    else if (v === 'settings') renderSettings();
    else if (v === 'records') renderRecords();
    else if (v === 'manage' && window.TLManage) Promise.resolve(window.TLManage.render(S.range, isEn())).then(()=>{if(S.view===v)restoreScroll();});
    else if (v === 'assistant' && window.TLAssistant) window.TLAssistant.render(S.language);
    const activeView = document.querySelector('.view.active');
    // Async tables initialize labels and counters after their rows arrive.
    // Rewalking cached tables here forces layout before replacement.
    if (activeView && !['models','projects','sessions','records','manage','assistant'].includes(v)) {
      if (window.TLResponsive) window.TLResponsive.apply(activeView);
      animateNumericElements(activeView);
    }
    // Dynamic translations are applied only to changed subtrees by i18n's
    // observer. Do not walk every hidden page after rendering one view.
    if (window.__TL_PERF__) window.__TL_PERF__.recordRender(v, performance.now() - started);
  }

  async function api(path, opt = {}) {
    const o = { method: opt.method || 'GET', headers: { 'X-TokenLens': '1' } };
    if (opt.body) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opt.body); }
    if (opt.signal) o.signal = opt.signal;
    const r = await fetch(path, o);
    if (!r.ok) {
      let body = null;
      try { body = await r.json(); } catch (_) { /* 非 JSON 响应 */ }
      const msg = (body && (body.error || body.title || body.message)) || ('HTTP ' + r.status);
      const err = new Error(msg);
      err.status = r.status;
      err.body = body;
      throw err;
    }
    return r.json();
  }

  /* 流式接口：服务端把模型的思维链/正文增量以 SSE 推回来，边收边渲染。
     流中途的失败不抛异常——先让已经收到的内容留在界面上，再由调用方
     决定怎么提示，避免「等到最后才报错、前面全白看」。 */
  async function apiStream(path, body, onEvent, signal) {
    let taskId = null;
    const cancelTask = () => { if (taskId) api('/api/tasks/cancel', {method:'POST', body:{task_id:taskId}}).catch(() => {}); };
    if (signal) signal.addEventListener('abort', cancelTask, {once:true});
    let reader, complete = false;
    try {
      const r = await fetch(path, {
        method: 'POST',
        headers: { 'X-TokenLens': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
        signal,
      });
      if (!r.ok || !r.body) {
        let b = null;
        try { b = await r.json(); } catch (_) { /* 非 JSON */ }
        const err = new Error((b && (b.error || b.title || b.message)) || ('HTTP ' + r.status));
        err.body = b;
        throw err;
      }
      reader = r.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) { complete = true; break; }
        buf += decoder.decode(value, { stream: true });
        if (buf.length > 2 * 1024 * 1024) throw new Error(isEn() ? 'AI response frame is too large.' : 'AI 响应过大，请缩小分析范围。');
        let cut;
        while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
          const frame = buf.slice(0, cut);
          buf = buf.slice(cut + (buf[cut] === '\r' ? 4 : 2));
          for (const line of frame.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            let obj;
            try { obj = JSON.parse(payload); } catch (_) { continue; }
            if (obj.type === 'task') { taskId = obj.task_id; if (signal?.aborted) cancelTask(); }
            if (onEvent) onEvent(obj);
          }
        }
      }
    } finally {
      signal?.removeEventListener('abort', cancelTask);
      if (reader) {
        if (!complete) { cancelTask(); await reader.cancel().catch(() => {}); }
        reader.releaseLock();
      }
    }
  }

  function updateScanSummary(data) {
    const count=data?.span?.n;
    const label=count ? fmtExact(count)+(isEn()?' records':' 条记录') : (isEn()?'Ready':'就绪');
    const date=dd(data?.last_scan);
    const node=$('#scanText');
    node.textContent=label;
    node.title=date ? label+' · '+date : label;
  }

  function applyDashboard(data) {
    if(S.data && S.data.data_version!==data.data_version)window.TLAssistant?.invalidate();
    S.data = data;
    invalidateViews();
    applyFeatureToggles();
    // 这里的 render 会紧随数据替换执行；主题变化不再额外排一帧重绘整页。
    applyTheme(S.forceTheme || S.themePreference || S.data.config.theme || 'dark', false, false);
    configureMoney();
    if(S.view==='assistant')window.TLAssistant?.setContext?.({...currentContext(),range:S.range});
    renderNavigationContext();
    scheduleViewRender(S.view);
    populateToolFilter();
    checkBudget(S.data.budget);
    if (!S.scanRunning) updateScanSummary(data);
    // Renderers register every metric after each view update. Viewport observers
    // and the shared queue bound simultaneous work across dense tables.
  }

  // Keep range feedback on the selected control. No synchronous layout or
  // animation restart on each chart, table, or card.
  async function load(silent, force = false) {
    const range = S.range;
    if (S.dashboardAbort) S.dashboardAbort.abort();
    const request = ++S.dashboardRequest;
    const cached = force ? null : S.dashboardCache.get(range);
    if (cached) {
      S.dashboardAbort=null;setDashboardBusy(false);
      applyDashboard(cached);
      return;
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    S.dashboardAbort = controller;
    setDashboardBusy(true);
    // Only show an early read on a cold large library. Older responses never
    // update the page after a range change or a full dashboard response.
    if(!S.data&&S.view==='overview'&&S.boot?.span?.n>=10000){
      api('/api/summary?brief=1&range='+encodeURIComponent(range),{signal:controller?.signal}).then(part=>{
        if(S.dashboardAbort!==controller||S.data||request!==S.dashboardRequest||S.range!==range||!part.summary.records)return;
        configureMoney();
        renderKpis({summary:part.summary,config:S.boot.config},true);
        $('#overviewStatus').textContent=isEn()?'Loading trends and details…':'正在加载趋势和明细…';
      }).catch(()=>{}); // The full dashboard below owns the retry path.
    }
    try {
      const data = await api('/api/dashboard?range=' + encodeURIComponent(range),
        controller ? { signal: controller.signal } : {});
      // 只允许最后一次点击的请求更新界面，快速连点范围时旧响应直接丢弃。
      if (request !== S.dashboardRequest || range !== S.range) return;
      cacheDashboard(range, data);
      applyDashboard(data);
    } catch (e) {
      if (e.name !== 'AbortError' && request === S.dashboardRequest) {
        if (!silent) toast('数据加载失败：' + e.message, 'err');
        if(S.view==='records')renderRecords();
        if(S.view==='manage'&&S.data)window.TLManage?.render(S.range,isEn());
        // 没有旧数据可展示时，骨架屏必须变成错误卡片 + 重试入口。
        if (!S.data) { $('#overviewStatus').textContent='';showLoadError(e.message); }
      }
    } finally {
      if (request === S.dashboardRequest) {
        S.dashboardAbort = null;
        setDashboardBusy(false);
      }
    }
  }

  function populateToolFilter() {
    const sel = $('#recTool');
    sel.innerHTML = '<option value="">全部工具</option>';
    ((S.data && S.data.tools) || []).forEach((t) => {
      const o = el('option', '', esc(t.name));
      o.value = t.tool;
      sel.appendChild(o);
    });
    if(S.recTool && !Array.from(sel.options).some(o=>o.value===S.recTool)){
      // Keep an active filter visible even if a new period has no rows for it.
      sel.add(new Option(S.recTool,S.recTool));
    }
    sel.value = S.recTool;
  }

  /* ---------------- 主题 ---------------- */
  // 主题刻意保持"少而精"：6 套 + 跟随系统。深色/浅色分开只是为了给"跟随系统"
  // 挑一个合适的兜底，同时决定 color-scheme 与图表重绘。
  const THEMES_DARK = ['dark', 'ocean', 'neon'];
  const THEMES_LIGHT = ['light', 'mint', 'solar', 'ink'];
  const THEMES = THEMES_DARK.concat(THEMES_LIGHT);
  // 侧栏「切换亮色」按钮在这几套之间轮换（跟着系统走时也能一键换掉）
  const THEME_CYCLE = ['dark', 'light', 'ocean', 'ink', 'neon', 'mint', 'solar'];
  // 主题名的双语文案：设置页下拉、切换提示与侧栏按钮共用一份，避免三处不一致。
  const THEME_NAMES = {
    dark: { 'zh-CN': '深空', 'en-US': 'Deep space' },
    ocean: { 'zh-CN': '海蓝', 'en-US': 'Ocean' },
    neon: { 'zh-CN': '霓虹', 'en-US': 'Neon' },
    light: { 'zh-CN': '亮色', 'en-US': 'Light' },
    mint: { 'zh-CN': '薄荷', 'en-US': 'Mint' },
    solar: { 'zh-CN': '日光', 'en-US': 'Daylight' },
    ink: { 'zh-CN': '水墨', 'en-US': 'Ink wash' },
    auto: { 'zh-CN': '跟随系统', 'en-US': 'System' },
  };
  function resolveTheme(t) {
    if (t === 'auto') {
      try {
        return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
      } catch (e) { return 'dark'; }
    }
    return THEMES.includes(t) ? t : 'dark';
  }

  function applyTheme(theme, persist = true, rerender = true) {
    const requested = (THEMES.includes(theme) || theme === 'auto') ? theme : 'dark';
    const eff = resolveTheme(requested);
    const changed = document.documentElement.getAttribute('data-theme') !== eff;
    S.themePreference = requested;
    document.documentElement.setAttribute('data-theme', eff);
    document.documentElement.setAttribute('data-theme-pref', requested);
    // 让浏览器把原生控件（下拉弹层、日期选择器、滚动条）也切成对应的明暗。
    // 这不只是美观问题：深色主题下如果原生弹层按浅色绘制，选项文字会看不清。
    const isLight = THEMES_LIGHT.includes(eff);
    document.documentElement.style.colorScheme = isLight ? 'light' : 'dark';
    // 按钮上写清楚"点一下会变成什么"，比永远显示「跟随系统」有用。
    const t = $('#themeLabel');
    if (t) {
      const i = THEME_CYCLE.indexOf(requested);
      const next = THEME_CYCLE[(i < 0 ? 0 : i + 1) % THEME_CYCLE.length];
      const name = (THEME_NAMES[next] || {})[S.language] || next;
      t.textContent = (S.language === 'en-US' ? 'Switch to ' : '切换为') + name;
    }
    $('#themeSelect').value=requested;
    window.TLWorkbench.rail();
    if (persist) persistPreference('theme', requested, applyTheme);
    // 只有配色真的变了才需要重绘图表；否则每次 load() 都会白白重建一批 SVG
    if (changed && rerender && uiReady) {
      S.rendered = {};
      if (S.data) scheduleViewRender(S.view);
    }
  }

  // 强调色 / 圆角：用 CSS 变量覆盖，不必为每种组合再写一套主题。
  const ACCENTS = {
    indigo: ['#7c8cf8', '#a855f7', '#22d3ee'],
    violet: ['#a78bfa', '#e879f9', '#818cf8'],
    cyan: ['#22d3ee', '#38bdf8', '#2dd4bf'],
    emerald: ['#34d399', '#10b981', '#22d3ee'],
    amber: ['#fbbf24', '#fb923c', '#f472b6'],
    rose: ['#fb7185', '#f472b6', '#a78bfa'],
  };
  const RADII = { sharp: ['8px', '5px'], soft: ['14px', '10px'], round: ['22px', '15px'] };
  function applyAccent(key, persist = true) {
    const k = ACCENTS[key] ? key : 'theme';
    const root = document.documentElement;
    root.dataset.accent = k;
    if (k === 'theme') {
      ['--accent', '--accent-2', '--accent-3'].forEach((v) => root.style.removeProperty(v));
    } else {
      const [a, b, c] = ACCENTS[k];
      root.style.setProperty('--accent', a);
      root.style.setProperty('--accent-2', b);
      root.style.setProperty('--accent-3', c);
    }
    if (persist) persistPreference('accent', k, applyAccent);
  }
  function applyRadius(key, persist = true) {
    const k = RADII[key] ? key : 'theme';
    const root = document.documentElement;
    if (k === 'theme') {
      root.style.removeProperty('--radius');
      root.style.removeProperty('--radius-sm');
    } else {
      const [r, rs] = RADII[k];
      root.style.setProperty('--radius', r);
      root.style.setProperty('--radius-sm', rs);
    }
    if (persist) persistPreference('radius', k, applyRadius);
  }
  // 纯前端偏好（不动后端）：极光背景、数字动画、FPS 表
  function applyBoolPref(name, on) {
    document.documentElement.classList.toggle('no-' + name, !on);
    try { localStorage.setItem('tl.pref.' + name, on ? '1' : '0'); } catch (_) { /* 隐私模式 */ }
    if (name === 'fps' && fpsMeterSync) fpsMeterSync();
    if (name === 'motion' && window.TLMotion) window.TLMotion.sync();
  }
  function readBoolPref(name, dflt) {
    try {
      const v = localStorage.getItem('tl.pref.' + name);
      return v === null ? dflt : v === '1';
    } catch (_) { return dflt; }
  }

  function initFpsPreference() {
    const liveFps = readBoolPref('fps', false);
    applyBoolPref('fps', liveFps);
  }

  const FONT_PRESETS = {
    system: 'var(--default-font)',
    sans: '"Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    humanist: '"Trebuchet MS", "PingFang SC", "Microsoft YaHei", sans-serif',
    serif: 'Georgia, "Songti SC", "SimSun", serif',
    mono: '"Cascadia Code", "SFMono-Regular", Consolas, monospace',
    classic: '"Noto Sans CJK SC", "Source Han Sans SC", "SimSun", sans-serif',
    rounded: '"Nunito", "Quicksand", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
  };
  function applyFont(font, persist = true) {
    const key = FONT_PRESETS[font] ? font : 'system';
    document.documentElement.dataset.font = key;
    document.documentElement.style.setProperty('--font', FONT_PRESETS[key]);
    if (persist) persistPreference('font', key, applyFont);
  }
  function applyDensity(density, persist = true) {
    const key = ['compact', 'comfortable', 'spacious'].includes(density) ? density : 'compact';
    document.documentElement.dataset.density = key;
    if (persist) persistPreference('density', key, applyDensity);
  }

  const LANG = {
    'zh-CN': {
      nav: {assistant:S.language==='en-US'?'AI Assistant':'AI 助手',overview:'总览',insights:'洞察',tools:'按工具',models:'按模型',projects:'按项目',sessions:'按会话',sources:'数据源',records:'明细流水',settings:'设置'},
      title: {assistant:TITLES.assistant,overview:['总览','AI 编程工具与助手的用量和费用'],insights:['洞察','用量变化、高峰时段与预算进度'],tools:['按工具','每个工具各自的用量与趋势'],models:['按模型','各模型的用量、费用和单价'],projects:['按项目','按工作目录查看用量和费用'],sessions:['按会话','单次会话的消耗排行'],sources:['数据源','本地日志、采集状态与用量导入'],records:['明细流水','逐条调用记录，可搜索与导出'],settings:['设置','界面偏好、扫描自动化、预算与自定义数据源']},
    },
    'en-US': {
      nav: {assistant:S.language==='en-US'?'AI Assistant':'AI 助手',overview:'Overview',insights:'Insights',tools:'By Tool',models:'By Model',projects:'By Project',sessions:'Sessions',sources:'Sources',records:'Records',settings:'Settings'},
      title: {assistant:TITLES.assistant,overview:['Overview','Usage and cost across AI tools'],insights:['Insights','Automated findings and period comparison'],tools:['By Tool','Usage and trends by tool'],models:['By Model','Usage and cost by model'],projects:['By Project','Usage by project directory'],sessions:['Sessions','Highest-consumption sessions'],sources:['Sources','Local data locations and collection status'],records:['Records','Individual calls, search and export'],settings:['Settings','Interface, scanning, budget and data sources']},
    },
  };
  function applyLanguage(language, persist = true) {
    LANG['zh-CN'].nav.assistant='AI 助手';LANG['en-US'].nav.assistant='AI Assistant';
    LANG['zh-CN'].title.assistant=TITLES.assistant;
    LANG['en-US'].title.assistant=['AI Assistant','Analysis grounded in recorded usage data'];
    LANG['zh-CN'].nav.manage = '成本管理';
    LANG['en-US'].nav.manage = 'Costs';
    LANG['zh-CN'].title.manage = ['成本管理', '项目预算、数据质量、价格版本与账单核对'];
    LANG['en-US'].title.manage = ['Cost management', 'Project budgets, data quality, price versions and reconciliation'];
    const key = language === 'en-US' ? 'en-US' : 'zh-CN';
    S.language = key;
    configureMoney();
    // 语言与主题都以**后端配置**为准（config.json），localStorage 只做会话内
    // 的即时记录。之前 localStorage 的旧值会在下一次启动时抢先于 config.json
    // 生效——用户在设置里明明选了简体中文，界面却还是英文，就是这个原因。
    localStorage.setItem('tl.language', key);
    document.documentElement.lang = key;
    document.documentElement.dataset.language = key;
    const dict = LANG[key];
    const en = key === 'en-US';
    const setText = (selector, zh, english) => { const n = $(selector); if (n) n.textContent = en ? english : zh; };
    const setButton = (selector, zh, english) => {
      const n = $(selector); if (!n) return;
      const value = en ? english : zh;
      const nodes = Array.from(n.childNodes).filter((x) => x.nodeType === 3);
      if (nodes.length) nodes[nodes.length - 1].nodeValue = value;
      else n.appendChild(document.createTextNode(value));
    };
    $$('.nav a').forEach((a) => { const s = $('span', a); if (s && dict.nav[a.dataset.view]) s.textContent = dict.nav[a.dataset.view]; });
    const title = dict.title[S.view] || dict.title.overview;
    $('#viewTitle').textContent = title[0]; $('#viewTitle').title=title[1]; $('#viewSub').textContent = title[1];
    $('#languageSelect').value = key;
    setText('#scanText', '就绪', 'Ready');
    setButton('#rescanBtn', '重新扫描', 'Rescan');
    setButton('#cancelScanBtn', '取消扫描', 'Cancel scan');
    setButton('#aboutBtn', '关于', 'About');
    setButton('#diagnosticsBtn', '导出诊断', 'Diagnostics');
    setText('#backupTitle', '备份与恢复', 'Backup and restore');
    setText('#backupNote', '备份用量、项目、价格版本、对账和提示词历史。密钥不进入备份；恢复保留本机设置。', 'Back up usage, projects, price versions, reconciliations and prompt history. Keys are excluded; local settings are retained on restore.');
    setText('#backupFileLabel', '选择备份 ZIP（最多32MiB）', 'Backup ZIP (max 32MiB)');
    setButton('#backupExportBtn', '下载本地备份', 'Download backup');
    setButton('#backupRestoreBtn', '恢复已预览备份', 'Restore previewed backup');
    
    if(window.TLAssistant)window.TLAssistant.language(key);
    if(window.TLAISettings)window.TLAISettings.language(key);
    setButton('#methodBtn', '统计口径', 'Methodology');
    // 用稳定的 id 选择器，不再依赖 :nth-child——新增卡片会让序号错位，
    // 避免设置项标题错位。
    const cardHeads = [
      ['#cardAppearance', '外观', 'Appearance', '主题、字体与信息密度', 'Theme, font and density'],
      ['#cardScan', '扫描与性能', 'Scanning and performance', '默认采用增量索引，优先保持界面响应', 'Incremental indexing keeps the interface responsive'],
      ['#cardBudget', '预算提醒', 'Budget alerts', '0 表示不设置上限', '0 means no limit'],
      ['#cardFeatures', '功能开关', 'Feature toggles', '立即保存，仅隐藏导航入口；采集、统计和已保存的数据不受影响', 'Saved immediately. Hidden entries do not change collection, totals or saved data.'],
      ['#cardAssistantOptions','连接策略','Connection policy','额外请求可能产生费用，建议按需开启','Extra requests may incur additional charges'],
      ['#cardRoots', '自定义日志目录', 'Custom log directories', '添加 OpenAI / Anthropic 兼容 usage 日志', 'Add OpenAI / Anthropic-compatible usage logs'],
    ];
    cardHeads.forEach(([sel, zh, eng, zhSub, enSub]) => {
      setText(sel + ' .card-head h3', zh, eng);
      setText(sel + ' .card-head p', zhSub, enSub);
    });
    const fieldLabels = [
      ['#themeSelect','界面主题','Theme'],['#fontSelect','界面字体','Font'],['#densitySelect','界面密度','Density'],['#rateInput','美元兑人民币汇率','USD/CNY rate'],['#languageSelect','界面语言','Language'],
      ['#displayCurrencySelect','金额显示币种','Display currency'],
      ['#accentSelect','主题强调色','Accent color'],['#radiusSelect','圆角','Corner radius'],
      ['#autoScanInput','自动扫描（分钟）','Auto scan (minutes)'],['#workerInput','解析线程','Parser workers'],['#maxMbInput','单文件上限（MB）','File limit (MB)'],
      ['#recPageInput','明细每页条数','Rows per page'],['#listCapInput','列表最多展示','Max list rows'],
      ['#budgetTokensInput','Token 预算（本周期）','Token budget (period)'],['#budgetCostInput','成本预算（USD）','Cost budget (USD)'],
      ['#warnRatioInput','预警阈值（百分比）','Alert threshold (%)'],['#defaultRangeSelect','默认时间范围','Default time range'],
      ['#rootInput','自定义日志目录','Custom log directory'],
    ];
    fieldLabels.forEach(([id, zh, english]) => { const input = $(id); const label = input && input.closest('.field') && $('span', input.closest('.field')); if (label) label.textContent = en ? english : zh; });
    const optionLabels = {
      '#themeSelect': Object.fromEntries(Object.entries(THEME_NAMES)
        .map(([k, v]) => [k, [v['zh-CN'], v['en-US']]])),
      '#fontSelect': {system:['微软雅黑 + Consolas','YaHei + Consolas'],sans:['系统无衬线','System sans'],humanist:['人文无衬线','Humanist sans'],serif:['中文衬线','Chinese serif'],mono:['等宽字体','Monospace'],classic:['经典宋黑','Classic Chinese'],rounded:['圆润无衬线','Rounded sans']},
      '#densitySelect': {compact:['紧凑','Compact'],comfortable:['舒适','Comfortable'],spacious:['宽松','Spacious']},
      '#accentSelect': {theme:['跟随主题','Follow theme'],indigo:['靛蓝','Indigo'],violet:['紫罗兰','Violet'],cyan:['青碧','Cyan'],emerald:['翡翠','Emerald'],amber:['琥珀','Amber'],rose:['玫瑰','Rose']},
      '#radiusSelect': {theme:['跟随主题','Follow theme'],sharp:['硬朗','Sharp'],soft:['柔和','Soft'],round:['圆润','Round']},
      '#defaultRangeSelect': {today:['今天','Today'],'7d':['7 天','7 days'],'30d':['30 天','30 days'],'90d':['90 天','90 days'],'365d':['一年','1 year'],all:['全部','All time']},
      '#languageSelect': {'zh-CN':['简体中文','Simplified Chinese'],'en-US':['English','English']},
      '#displayCurrencySelect': {auto:['跟随语言','Follow language'],cny:['人民币 CNY','Chinese yuan CNY'],usd:['美元 USD','US dollar USD']},
    };
    Object.entries(optionLabels).forEach(([selector, labels]) => { const select = $(selector); if (!select) return; Array.from(select.options).forEach((o) => { if (labels[o.value]) o.textContent = labels[o.value][en ? 1 : 0]; }); });
    // optgroup 的分组标题同样要跟着走
    const themesSel = $('#themeSelect');
    if (themesSel) Array.from(themesSel.querySelectorAll('optgroup')).forEach((g, i) => {
      g.label = i === 0 ? (en ? 'Dark' : '深色') : (en ? 'Light' : '浅色');
    });
    const themeBtn = $('#themeBtn'); if (themeBtn) Array.from(themeBtn.childNodes).filter((n) => n.nodeType === 3).forEach((n) => n.remove());
    // 侧栏主题按钮上的文案由 applyTheme 统一计算（"切换为 X"），
    // 换语言时重算一次即可，不要在这里写死。
    applyTheme(S.themePreference || 'dark', false, false);
    const switches = [
      ['#motionToggle','数字滚动动画','Animated counters','切换时间范围时数值平滑过渡','Smoothly animate values when the time range changes'],
      ['#fpsToggle','显示帧率表','Show FPS meter','右上角的实时 FPS 指示','Live frame-rate indicator in the top-right corner'],
      ['#scanOnStartToggle','启动时自动扫描','Scan on startup','打开应用后在后台执行一次增量扫描','Run one incremental scan in the background when the app starts'],
      ['#quickToggle','Codex 极速模式','Codex fast mode','只读汇总表，跳过逐轮明细','Read summary tables and skip turn-level details'],
      ['#bigLibToggle','大库模式','Large-library mode','记录量很大时自动限制明细扫描规模，优先保证界面流畅','Limit detail queries on very large libraries to keep the interface responsive'],
      ['#aiWarmupToggle','预热模型连接','Warm up model connection','可能增加一次付费请求；默认关闭，用量计入自身 AI 消费','May add a billed request. Off by default; counted in App AI usage.'],
      ['#aiHedgeToggle','慢响应时补发请求','Retry slow responses concurrently','可能重复计费；默认关闭，每次补发均单独记录','May incur duplicate charges. Off by default; each attempt is recorded.'],
    ];
    switches.forEach(([id,zh,english,zhSmall,enSmall]) => { const input=$(id); const row=input && input.closest('.switch-row'); if(row){ const b=$('b',row), s=$('small',row); if(b)b.textContent=en?english:zh; if(s)s.textContent=en?enSmall:zhSmall; }});
    setText('.settings-actions>span','危险操作不会删除原始日志。','Destructive actions do not delete original logs.');
    setText('label:has(#budgetPeriodSelect)>span', '预算账期', 'Budget period');
    $$('#budgetPeriodSelect option').forEach(o => { o.textContent = o.value === 'month' ? (en ? 'Calendar month' : '自然月') : (en ? 'Calendar week (Monday)' : '自然周（周一开始）'); });
    setText('#settingsSaveStatus','自动保存','Auto-save');
    setText('.settings-disclosure:has(#cardAssistantOptions)>summary','高级 AI 选项','Advanced AI options');
    setText('.settings-disclosure:has(#cardFeatures)>summary','导航与功能','Navigation & features');
    setText('.settings-disclosure:has(#cardBackup)>summary','备份与迁移','Backup & migration');
    setButton('#forceScanBtn', '强制全量重扫', 'Full rescan'); setButton('#resetBtn', '清空索引', 'Clear index'); 
    // 上面这些是"手写的双语"（选择器明确、文案固定）。剩下的界面文案统一交给
    // i18n.js 在渲染后处理，两者互补：这里的覆盖左侧导航与固定按钮，那里的
    // 覆盖所有随数据变化的内容（表格表头、KPI 标签、空状态、提示语）。
    syncRangeButtons();
    window.TLWorkbench.language();
    if (window.TL_I18N) window.TL_I18N.setLang(key);
    // 必须让已渲染的视图失效并重画一次。原因：数字的写法（13.3亿 vs 1.33B）、
    // 表头、以及后端下发的 *_en 文案，都是在 render 时按当前语言定下来的；
    // 只靠 i18n 的文本替换改不了"已经拼进字符串里的量词与单位"。
    // 不重画的话，切换语言后总览的大数字仍然是「13.3亿」。
    invalidateViews();
    if (S.data && uiReady) scheduleViewRender(S.view);
    if(S.data && !S.scanRunning)updateScanSummary(S.data);
    if (persist) persistPreference('language', key, applyLanguage);
    renderNavigationContext();renderRecordPresets();
  }

  function watchSystemTheme() {
    try {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      const h = () => {
        if ((document.documentElement.getAttribute('data-theme-pref') || 'dark') === 'auto') {
          applyTheme('auto', false);
        }
      };
      mq.addEventListener ? mq.addEventListener('change', h) : mq.addListener(h);
    } catch (e) { /* 忽略 */ }
  }

  /* ---------------- 扫描进度 ----------------
     改推模式：以前是 pollScan 递归 setTimeout 拉 /api/scan/status（正常
     620ms、出错 1500ms），三万八千个文件扫 15.7 秒，等于把一条连续曲线采样
     成二十几个点，进度条看着是跳的。现在服务端每 200ms 推一帧，只有一条
     长连接；写入方式与助手流一致（chunked + data: 帧）。 */

  /* 把一帧扫描状态画到界面上。final 表示这是终态帧（done/error/…）。
     只有终态才收尾：扫描线程可能还没把 running 置位，抢先收尾会把界面刷成
     「就绪」；另外服务端会对「接上流时上一轮就已经扫完」的终态帧标
     fresh=false —— 那种情况不该再弹一次「扫描完成」、也不该白刷一遍仪表盘。 */
  let lastScanPaint = 0;
  function applyScanState(s, final) {
    const state = $('#scanState'), txt = $('#scanText');
    const wrap = $('#progressWrap'), bar = $('#progressBar');
    const cancel = $('#cancelScanBtn');
    S.scanState = s || {};
    txt.removeAttribute('title');
    if (s.finished) observedScanFinish = Math.max(observedScanFinish, s.finished);
    S.scanRunning = !!s.running;
    const now = performance.now();
    if (s.running && !final && now - lastScanPaint < 200) return false;
    lastScanPaint = now;
    if (S.view === 'overview') renderOverviewStatus();
    if (S.view === 'sources') renderSourceScanSummary();
    if (s.running) {
      state.classList.add('busy');
      const scope = s.target ? ` · ${s.target}` : '';
      txt.textContent = `扫描中 ${s.percent}%${scope} · ${s.current || ''}`.slice(0, 72);
      wrap.classList.add('on');
      if (cancel) cancel.hidden = false;
      bar.style.width = s.percent + '%';
      return false;
    }
    state.classList.remove('busy');
    wrap.classList.remove('on');
    if (cancel) cancel.hidden = true;
    if (!final) return false;
    const fresh = s.fresh !== false;      // 缺省按新事件处理（兼容老服务端）
    if (s.phase === 'done') {
      const em = s.errors && s.errors.length ? `（${s.errors.length} 条提示）` : '';
      txt.textContent = `${s.total} 个文件 · 新解析 ${s.parsed_files} · ${Math.round(s.elapsed)}s ${em}`;
      if (fresh) toast(`扫描完成：解析 ${s.parsed_files} 个文件，共 ${fmtExact(s.records)} 条新记录`, 'ok');
      return fresh;
    }
    if (s.phase === 'error') {
      txt.textContent = '扫描出错';
      if (fresh) toast('扫描出错：' + ((s.errors || [])[0] || '未知'), 'err', 6000);
      return fresh;
    }
    if (s.phase === 'cancelled') { txt.textContent = '扫描已取消'; return fresh; }
    txt.textContent = '就绪';
    return false;                          // idle：没有收尾动作
  }

  function stopScanStream() {
    if (S.scanAbort) { try { S.scanAbort.abort(); } catch (_) { /* ignore */ } S.scanAbort = null; }
  }

  async function pollScan() {
    stopScanStream();
    const ac = new AbortController();
    S.scanAbort = ac;
    let finished = false, doneState = null;
    try {
      const r = await fetch('/api/scan/stream', { signal: ac.signal, headers: { 'X-TokenLens': '1' } });
      if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
      const reader = r.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let cut;
        while ((cut = buf.search(/\r?\n\r?\n/)) >= 0) {
          const frame = buf.slice(0, cut);
          buf = buf.slice(cut + (buf[cut] === '\r' ? 4 : 2));
          for (const line of frame.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            let obj;
            try { obj = JSON.parse(payload); } catch (_) { continue; }
            const isFinal = obj.type === 'done' || obj.type === 'result';
            if (applyScanState(obj, isFinal) && isFinal) { finished = true; doneState = obj; }
          }
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;      // 我们自己关的流
      // 流断了（服务重启、或对端是没有这条接口的老版本）：先退回一次普通
      // 状态查询。扫完了就直接收尾，没扫完才安排重连——避免一直空转重试。
      try {
        const s = await api('/api/scan/status');
        if (applyScanState(s, !s.running)) {
          if (s.phase === 'done') { clearDashboardCache(); await load(true, true); }
          return;
        }
      } catch (_) { /* 服务也没应答，下面继续退避重试 */ }
      S.timer = setTimeout(pollScan, 1500);
      return;
    } finally {
      if (S.scanAbort === ac) S.scanAbort = null;
    }
    if (finished && doneState && doneState.phase === 'done') {
      clearDashboardCache();
      await load(true, true);
    } else if (finished) {
      // 取消 / 出错也要把「就绪」状态跟服务端对齐
      api('/api/scan/status').then((s) => applyScanState(s, true)).catch(() => {});
    }
  }

  async function startScan(force, sourceId) {
    const st = $('#scanState');
    const wasRunning = !!S.scanRunning;
    st.classList.add('busy');
    S.scanRunning = true;
    $('#scanText').textContent = sourceId ? `正在启动 ${sourceId} 扫描…` : '正在启动扫描…';
    try {
      const res = await api('/api/scan', { method: 'POST', body: { force: !!force, source_id: sourceId || '' } });
      // 后端在已有扫描运行时返回 200 + started:false：这一轮并没有启动，
      // 不能把界面装成"已开始"，否则强制重扫/单源重扫会静默不执行。
      if (res && res.started === false) {
        S.scanRunning = wasRunning;
        clearTimeout(S.timer);
        if (!wasRunning) {
          st.classList.remove('busy');
          $('#scanText').textContent = isEn() ? 'A scan is already running' : '已有扫描正在进行';
          api('/api/scan/status').then((s) => applyScanState(s, !s.running)).catch(() => {});
        }
        toast('已有扫描正在进行', 'warn');
        return;
      }
      // 确认新扫描真的启动了才断开上一条进度流并开始跟随。
      stopScanStream();
      clearTimeout(S.timer);
      pollScan();
    } catch (err) {
      S.scanRunning = false; st.classList.remove('busy');
      $('#scanText').textContent = isEn() ? 'Scan failed — retry' : '扫描启动失败，可重试';
      toast(err.message || String(err), 'err');
    }
  }

  /* ---------------- 事件绑定 ---------------- */
  function bind() {
    $$('.nav a').forEach((a, i) => {
      a.href = '#' + a.dataset.view;
      if(i<10)a.dataset.kbd = String((i+1)%10);
      a.onclick = (e) => { e.preventDefault(); switchView(a.dataset.view); };
    });
    $('#navToggle').onclick = () => {
      const open = document.documentElement.classList.toggle('nav-open');
      if(open)$('#nav .active')?.focus();
      $('#navToggle').setAttribute('aria-expanded', String(open));
    };
    $('#navScrim').onclick = () => { document.documentElement.classList.remove('nav-open'); $('#navToggle').setAttribute('aria-expanded','false'); };
    $('#diagnosticsBtn').onclick = async () => { try { if(window.TLNative) {const saved=await window.TLNative.download('/api/diagnostics');if(saved)toast(isEn()?'Diagnostics saved':'诊断已保存','ok');} else window.location.href='/api/diagnostics'; } catch(error) {toast(error.message,'err');} };
    let backupToken = '';
    $('#backupExportBtn').onclick = async () => {
      const button = $('#backupExportBtn'); button.disabled = true;
      try {
        if (window.TLNative) {
          const saved=await window.TLNative.download('/api/backup/export',{method:'POST',body:JSON.stringify({prompt_history:readPromptHistory()})});
          if(saved)toast(isEn()?'Backup saved':'备份已保存','ok');
          return;
        }
        const response = await fetch('/api/backup/export', {method:'POST',
          headers:{'X-TokenLens':'1','Content-Type':'application/json'},
          body:JSON.stringify({prompt_history:readPromptHistory()})});
        if (!response.ok) { const error = await response.json(); throw new Error(error.error || 'Backup failed'); }
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a'); link.href = url;
        link.download = 'tokenlens-backup-' + new Date().toISOString().slice(0,10) + '.zip';
        link.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
        toast(isEn() ? 'Backup downloaded' : '备份已下载', 'ok');
      } catch (error) { toast(error.message, 'err'); }
      finally { button.disabled = false; }
    };
    $('#backupFile').onchange = async (event) => {
      backupToken = ''; $('#backupRestoreBtn').disabled = true;
      const status = $('#backupPreview'), file = event.target.files[0];
      status.textContent = '';
      if (!file) return;
      if (file.size > 32*1024*1024) return toast(isEn() ? 'Backup exceeds 32MiB' : '备份超过32MiB', 'err');
      status.textContent = isEn() ? 'Validating backup…' : '正在验证备份…';
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = ''; for (let offset=0;offset<bytes.length;offset+=32768) {
          binary += String.fromCharCode(...bytes.subarray(offset,offset+32768));
        }
        const result = await api('/api/backup/preview', {method:'POST',body:{archive:btoa(binary)}});
        backupToken = result.token;
        const s = result.summary;
        status.textContent = isEn()
          ? `Validated: ${s.records} records, ${s.managed_projects} projects, ${s.price_versions} price versions, ${s.reconciliations} reconciliations and ${s.prompt_history} prompts. ${s.first_day || '—'} ~ ${s.last_day || '—'}.`
          : `验证通过：${s.records} 条记录、${s.managed_projects} 个项目、${s.price_versions} 个价格版本、${s.reconciliations} 份对账、${s.prompt_history} 条提示词。${s.first_day || '—'} ~ ${s.last_day || '—'}。`;
        $('#backupRestoreBtn').disabled = false;
      } catch (error) { status.textContent = error.message; toast(error.message, 'err'); }
    };
    $('#backupRestoreBtn').onclick = async () => {
      if (!backupToken) return;
      if (!(await confirmDialog(isEn()
        ? 'Replace the local usage and management data with this backup? A recovery backup of the current data will be saved first. Local settings and keys are retained.'
        : '用这份备份替换本机用量和管理数据吗？恢复前会自动保存当前数据的备份，本机设置和密钥保留。', {danger:true}))) return;
      const button = $('#backupRestoreBtn'); button.disabled = true;
      try {
        const result = await api('/api/backup/restore', {method:'POST',body:{token:backupToken}});
        if (Array.isArray(result.prompt_history)) localStorage.setItem(PL_HIST, JSON.stringify(result.prompt_history));
        backupToken = ''; $('#backupFile').value = '';
        $('#backupPreview').textContent = (isEn() ? 'Restored. Recovery backup: ' : '恢复完成。恢复前备份：') + result.recovery_backup;
        clearDashboardCache(); invalidateViews(); await load(true,true);
        toast(isEn() ? 'Backup restored' : '备份已恢复', 'ok');
      } catch (error) { button.disabled = false; toast(error.message, 'err'); }
    };

    $$('#rangeSeg button').forEach((b) => b.onclick = () => {
      const r = b.dataset.range;
      if (r === 'custom') { openRangePop(); return; }
      if (r === S.range) {closeRangePop();return;}
      saveCurrentNavigation();
      closeRangePop();
      $$('#rangeSeg button').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      S.range = r; localStorage.setItem('tl.range', S.range);syncRangeButtons();
      // 主时间范围变了，明细页的日期精修不再成立，清掉避免"两边打架"
      S.recFrom = ''; S.recTo = '';
      applyRecDays('', '', false);
      S.recOffset = 0;
      pendingScroll=null;
      if(S.view==='assistant')window.TLAssistant?.setContext?.({...currentContext(),range:S.range,from:'',to:''});
      renderNavigationContext();writeNavigation();
      load();
    });

    /* ---- 自定义时间段 ---- */
    function openRangePop() {
      const pop = $('#rangePop'); if (!pop) return;
      const D = S.data;
      const st = $('#rangeStart'), en = $('#rangeEnd');
      // 已有区间就回填，否则默认最近 7 天
      if (D && D.range_start) st.value = D.range_start;
      if (D && D.range_end) en.value = D.range_end;
      if (!st.value || !en.value) {
        const t = new Date(), from = new Date(Date.now() - 6 * 864e5);
        const iso = d => dd(d.getTime()/1000);
        st.value = iso(from); en.value = iso(t);
      }
      pop.hidden = false;
      updateRangeHint();
      st.focus();
    }
    function closeRangePop() { const p = $('#rangePop'); if (p) p.hidden = true; }
    function updateRangeHint() {
      const st = $('#rangeStart').value, en = $('#rangeEnd').value, hint = $('#rangeHint');
      if (!hint) return;
      if (!st || !en) { hint.textContent = '请选择开始与结束日期'; hint.classList.add('bad'); return; }
      const a = new Date(st + 'T00:00:00'), b = new Date(en + 'T00:00:00');
      if (isNaN(a) || isNaN(b)) { hint.textContent = '日期格式不正确'; hint.classList.add('bad'); return; }
      const days = Math.round(Math.abs(b - a) / 864e5) + 1;
      hint.classList.remove('bad');
      hint.textContent = `${st} 起，共 ${days} 天` + (days === 1 ? '（将按小时展示当天分布）' : '');
    }
    function applyCustomRange() {
      const st = $('#rangeStart').value, en = $('#rangeEnd').value;
      if (!st || !en) return toast('请选择开始与结束日期', 'err');
      // 起止写反了就自动纠正，不报错打断用户
      const a = st <= en ? st : en, b = st <= en ? en : st;
      const key = a + '~' + b;
      saveCurrentNavigation();
      S.range = key; localStorage.setItem('tl.range', key);
      S.recFrom = ''; S.recTo = '';
      applyRecDays('', '', false);
      S.recOffset = 0;
      syncRangeButtons();
      closeRangePop();
      pendingScroll=null;
      if(S.view==='assistant')window.TLAssistant?.setContext?.({...currentContext(),range:S.range,from:'',to:''});
      renderNavigationContext();writeNavigation();
      load();
    }
    if ($('#rangeApply')) $('#rangeApply').onclick = applyCustomRange;
    if ($('#rangePopClose')) $('#rangePopClose').onclick = closeRangePop;
    ['#rangeStart', '#rangeEnd'].forEach((s) => {
      const n = $(s); if (n) n.addEventListener('change', updateRangeHint);
    });
    $$('#rangeQuick button').forEach((b) => b.onclick = () => {
      const t = new Date();
      const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      let a, z;
      switch (b.dataset.quick) {
        case 'this-month': a = new Date(t.getFullYear(), t.getMonth(), 1); z = t; break;
        case 'last-month':
          a = new Date(t.getFullYear(), t.getMonth() - 1, 1);
          z = new Date(t.getFullYear(), t.getMonth(), 0); break;
        case 'last-7': a = new Date(Date.now() - 6 * 864e5); z = t; break;
        case 'last-14': a = new Date(Date.now() - 13 * 864e5); z = t; break;
        case 'last-30': a = new Date(Date.now() - 29 * 864e5); z = t; break;
        case 'this-year': a = new Date(t.getFullYear(), 0, 1); z = t; break;
        default: return;
      }
      $('#rangeStart').value = iso(a); $('#rangeEnd').value = iso(z);
      updateRangeHint();
    });
    // 点空白处收起弹层（点在弹层或"自定义"按钮上不收起）
    document.addEventListener('click', (e) => {
      const pop = $('#rangePop');
      if (!pop || pop.hidden) return;
      if (pop.contains(e.target) || (e.target.closest && e.target.closest('#rangeCustomBtn'))) return;
      closeRangePop();
    });

    /* ---- 今日分时段：切换粒度 ---- */
    // 60/30 分钟的桶后端都会算好（30 分钟是 60 的细分），所以这里只切显示，
    // 不重新请求——省一次往返，切换是瞬时的。
    $$('#intradaySeg button').forEach((b) => b.onclick = () => {
      $$('#intradaySeg button').forEach((x) => x.classList.toggle('active', x === b));
      S.intradayBucket = b.dataset.bucket === '30' ? 30 : 60;
      if (S.data) renderIntraday(S.data);
    });

    $$('#trendSeg button').forEach((b) => b.onclick = () => {
      $$('#trendSeg button').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      S.metric = b.dataset.metric;
      if (S.data) renderTrend($('#trendChart'), S.data.daily, S.metric);
    });

    $('#chartType').onclick=()=>{
      S.chartStyle=S.chartStyle==='bars'?'line':'bars';
      localStorage.setItem('tl.chart',S.chartStyle);
      if(S.data)renderTrend($('#trendChart'),S.data.daily,S.metric);
    };
    $('#themeBtn').onclick = toggleTheme;
    $('#themeSelect').onchange = (e) => {
      applyTheme(e.target.value);
      toast('主题已切换为「' + e.target.selectedOptions[0].textContent + '」', 'ok', 1800);
    };
    $('#fontSelect').onchange = (e) => applyFont(e.target.value);
    $('#densitySelect').onchange = (e) => {
      applyDensity(e.target.value);
      const label = e.target.selectedOptions[0] ? e.target.selectedOptions[0].textContent : '';
      toast('界面密度已切换为「' + label + '」', 'ok', 1600);
    };
    if ($('#accentSelect')) $('#accentSelect').onchange = (e) => {
      applyAccent(e.target.value);
      toast('强调色已更新', 'ok', 1600);
    };
    if ($('#radiusSelect')) $('#radiusSelect').onchange = (e) => {
      applyRadius(e.target.value);
      toast('圆角已更新', 'ok', 1600);
    };
    // 纯前端偏好：改完立刻生效，不必点保存
    if ($('#motionToggle')) $('#motionToggle').onchange = (e) => applyBoolPref('motion', e.target.checked);
    if ($('#fpsToggle')) $('#fpsToggle').onchange = (e) => applyBoolPref('fps', e.target.checked);
    $$('[data-nav-feature]').forEach(input=>input.onchange=()=>{
      const key=input.dataset.navFeature,value=input.checked;
      const apply=(next)=>{rememberCfg(key,next);applyFeatureToggles();
        // Only currently visible row actions need updating when the assistant entry changes.
        delete S.rendered.overview;
        if(key==='nav_assistant'){delete S.rendered.models;delete S.rendered.projects;renderNavigationContext();}}
      apply(value);persistPreference(key,value,apply);
    });
    $('#languageSelect').onchange = (e) => {
      const key = e.target.value === 'en-US' ? 'en-US' : 'zh-CN';
      localStorage.setItem('tl.language', key);
      applyLanguage(key);
      toast(key === 'en-US' ? 'Language changed to English' : '界面语言已切换为简体中文', 'ok');
    };
    if($('#displayCurrencySelect'))$('#displayCurrencySelect').onchange=event=>applyDisplayCurrency(event.target.value);
    $('#rescanBtn').onclick = () => startScan(false);
    const srcGrid = $('#srcGrid');
    if (srcGrid) srcGrid.addEventListener('click', async (e) => {
      const scanBtn = e.target.closest('[data-source-scan]');
      if (scanBtn && !scanBtn.disabled && !S.scanRunning) {
        startScan(false, scanBtn.getAttribute('data-source-scan'));
        return;
      }
      const revealBtn = e.target.closest('[data-source-reveal]');
      if (revealBtn) {
        // 服务端只打开自家适配器探测到的目录，路径不经过页面。
        try { await api('/api/sources/reveal', { method: 'POST', body: { id: revealBtn.getAttribute('data-source-reveal') } }); }
        catch (error) { toast(error.message || String(error), 'err'); }
        return;
      }
      const diagBtn = e.target.closest('[data-source-diag]');
      if (diagBtn) {
        if (window.TLNative) {
          try { await window.TLNative.download('/api/diagnostics'); toast(isEn() ? 'Diagnostics saved' : '诊断已保存', 'ok'); }
          catch (error) { toast(error.message || String(error), 'err'); }
        } else {
          try {
            const res = await fetch('/api/diagnostics');
            await navigator.clipboard.writeText(await res.text());
            toast(isEn() ? 'Diagnostics copied' : '诊断已复制', 'ok');
          } catch (error) { toast(String(error), 'err'); }
        }
      }
    });
    $('#cancelScanBtn').onclick = async () => {
      const btn = $('#cancelScanBtn'); if (btn) btn.disabled = true;
      try { await api('/api/scan/cancel', { method: 'POST', body: {} }); }
      finally { if (btn) btn.disabled = false; pollScan(); }
    };
    $('#forceScanBtn').onclick = () => startScan(true);
    $('#recTool').onchange = (e) => { saveCurrentNavigation();S.recTool = e.target.value; S.recOffset = 0; S.recCache = {}; S.recRequest++;renderNavigationContext();renderRecords(); };
    $('#recOrder').onchange = (e) => { saveCurrentNavigation();S.recOrder = e.target.value; S.recOffset = 0; S.recCache = {}; S.recRequest++;renderRecords(); };
    renderRecordPresets();
    $('#recSavePreset').onclick = saveRecordPreset;
    $('#recPresetSelect').onchange = (e) => {$('#recEditPreset').disabled=e.target.value==='';if (e.target.value !== '') applyRecordPreset(e.target.value); };
    $('#recEditPreset').onclick=editRecordPreset;
    $('#recColumnsBtn').onclick = (e) => { e.stopPropagation(); toggleRecordColumns(); };
    $$('#recColumnsPop input[data-rec-col]').forEach((input) => input.onchange = () => {
      S.recColumns[input.dataset.recCol] = input.checked;
      try { localStorage.setItem('tl.rec.columns', JSON.stringify(S.recColumns)); } catch (_) { /* storage unavailable */ }
      if (S.view === 'records') renderRecords();
    });
    document.addEventListener('click', (e) => {
      const pop = $('#recColumnsPop');
      if (pop && !pop.hidden && !pop.contains(e.target) && !e.target.closest('#recColumnsBtn')) pop.hidden = true;
    });
    // 明细页的「按日期精修」：主导航在右上角（rangeSeg），这里只收窄具体日期。
    if ($('#recFrom')) $('#recFrom').onchange = (e) => applyRecDays(e.target.value, S.recTo);
    if ($('#recTo')) $('#recTo').onchange = (e) => applyRecDays(S.recFrom, e.target.value);
    if ($('#recDayClear')) $('#recDayClear').onclick = () => applyRecDays('', '');
    if ($('#ledgerSeg')) {
      $('#ledgerSeg').onclick = (e) => {
        const b = e.target.closest('button[data-cur]');
        if (!b) return;
        applyDisplayCurrency(b.dataset.cur === 'cny' ? 'cny' : 'usd');
      };
    }

    /* 搜索 */
    const search=$('#searchInput');
    let st=0;
    function scheduleSearch() {
      clearTimeout(st);
      const v=search.value;
      st=setTimeout(()=>{if(search.value===v)doSearch(v);},180);
    }
    search.addEventListener('input',e=>{clearTimeout(st);if(!e.isComposing)scheduleSearch();});
    search.addEventListener('compositionend',scheduleSearch);
    search.addEventListener('keydown',e=>{
      if(!e.isComposing && e.key==='Enter'){clearTimeout(st);doSearch(search.value);}
    });
    $('#searchClear').onclick=()=>{clearTimeout(st);search.value='';doSearch('');search.focus();};

    /* 导出下拉 */
    const exBtn = $('#exportBtn'), exMenu = $('#exportMenu');
    exBtn.onclick = (e) => {
      e.stopPropagation();
      const on = exMenu.classList.toggle('on');
      exBtn.classList.toggle('open', on);
    };
    $$('#exportMenu button').forEach((b) => b.onclick = async () => {
      exMenu.classList.remove('on'); exBtn.classList.remove('open');
      const fmt = b.dataset.fmt;
      if (fmt === 'clip') return copySummary();
      const q = exportQuery(fmt);
      if (fmt === 'md') q.set('lang', S.language || 'zh-CN');
      if(window.TLNative) {
        try { const saved=await window.TLNative.download('/api/export-stream?'+q.toString());if(saved)toast(isEn()?'Export saved':'导出已保存','ok'); }
        catch(error){toast(error.message,'err');}
        return;
      }
      window.location.href = '/api/export-stream?' + q.toString();
      toast(fmt === 'csv' ? '正在导出 CSV…'
        : fmt === 'md' ? '正在导出 Markdown 报告…' : '正在导出 JSON…', 'info');
      setTimeout(() => switchView(S.view), 700);
    });
    document.addEventListener('click', () => {
      exMenu.classList.remove('on'); exBtn.classList.remove('open');
    });

    /* 抽屉与帮助 */
    $('#drawerClose').onclick = closeDrawer;
    $('#drawerMask').onclick = closeDrawer;
    $('#helpClose').onclick = () => $('#helpMask').classList.remove('on');
    $('#helpMask').onclick = (e) => { if (e.target.id === 'helpMask') $('#helpMask').classList.remove('on'); };
    $('#aboutBtn').onclick = openAbout;
    $('#aboutClose').onclick = closeAbout;
    $('#aboutMask').onclick = (e) => { if (e.target.id === 'aboutMask') closeAbout(); };
    $('#methodBtn').onclick = openMethodology;
    $('#methodClose').onclick = closeMethodology;
    $('#methodMask').onclick = (e) => { if (e.target.id === 'methodMask') closeMethodology(); };
    /* 设置 */
    $('#homeSelect').onchange=renderSourceHome;
    $('#homeSave').onclick=()=>saveSourceHome(false);
    $('#homeReset').onclick=()=>saveSourceHome(true);
    $('#addRootBtn').onclick = async () => {
      const v = $('#rootInput').value.trim();
      if (!v) return toast('请输入目录路径', 'err');
      const c = (S.data && S.data.config) || {};
      const roots = (cfgValue(c, 'api_log_roots', []) || []).concat([v]);
      await api('/api/config', { method: 'POST', body: { api_log_roots: roots } });
      rememberCfg('api_log_roots', roots);
      $('#rootInput').value = '';
      toast('已添加，正在重新扫描该目录', 'ok');
      clearDashboardCache();
      await load(true, true);
      startScan(true);
    };
    $('#resetBtn').onclick = async () => {
      if (!(await confirmDialog('确定清空本地索引吗？原始日志不会被删除，重新扫描即可恢复。', { danger: true }))) return;
      // 扫描 worker 会在 reset 之后继续发布记录，导致索引"部分复活"。
      // 先取消并等它真正停下；停不下来就放弃本次重置。
      if (S.scanRunning) {
        try { await api('/api/scan/cancel', { method: 'POST', body: {} }); } catch (_) { /* 可能刚好结束 */ }
        clearTimeout(S.timer);
        stopScanStream();
        let stopped = false;
        for (let i = 0; i < 25 && !stopped; i++) {
          try {
            const s = await api('/api/scan/status');
            if (!s.running) { stopped = true; applyScanState(s, true); }
          } catch (_) { /* 状态查询失败时继续等下一轮 */ }
          if (!stopped) await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (!stopped) {
          toast(isEn() ? 'A scan is still running; try again after it stops' : '扫描仍在进行，请稍后再试', 'err');
          return;
        }
      }
      await api('/api/reset', { method: 'POST', body: {} });
      toast('索引已清空', 'ok');
      startScan(true);
    };
    // 程序退出由桌面窗口 / 控制台负责；界面只保留可逆的刷新、主题与关于入口。

    let rt;
    addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        // Only width-dependent charts need rebuilding. Resizing a records or
        // management view must not issue another API request.
        if (S.data && S.view === 'overview') renderView('overview', true);
        else delete S.rendered.overview;
      }, 180);
    });
    addEventListener('popstate',event=>{
      if(event.state?.tl)restoreNavigation(event.state.tl);
    });
    document.addEventListener('tl-desktop-navigate',event=>{if(TITLES[event.detail])switchView(event.detail);});
    addEventListener('hashchange', () => {
      const v = location.hash.slice(1);
      if (v && TITLES[v] && v !== S.view) switchView(v,{replace:true});
    });
    let scrollRaf = 0;
    $('#scroll').addEventListener('scroll', () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; hideTip(); });
    }, { passive: true });
    initKeys();
  }

  /* ---------------- 启动 ---------------- */
  // 自定义区间（形如 2026-01-01~2026-03-31）没有对应的预设按钮，
  // 所以要把它的标签画到「自定义」那颗按钮上，否则用户看不出当前选的是什么。
  function syncRangeButtons() {
    const isCustom = typeof S.range === 'string' && S.range.indexOf('~') > 0;
    $$('#rangeSeg button').forEach((b) => {
      b.setAttribute('aria-pressed', String(isCustom ? b.dataset.range==='custom' : b.dataset.range===S.range));
      if (b.dataset.range === 'custom') {
        b.classList.toggle('active', isCustom);
        b.innerHTML = isCustom
          ? `<i class="ico i-clock"></i>${S.range.split('~')[0].slice(5)}~${S.range.split('~')[1].slice(5)}`
          : '<i class="ico i-clock"></i>'+(isEn()?'Custom':'自定义');
        return;
      }
      b.classList.toggle('active', !isCustom && b.dataset.range === S.range);
    });
  }

  async function main() {
    if(window.TLLSources)window.TLLSources.init({api,toast,isEn,refresh:async()=>{
      clearDashboardCache();invalidateViews();await load(true,true);
    }});
    if(window.TLAISettings)window.TLAISettings.init({api,toast,onChange:async()=>{
      if(window.TLAssistant)await window.TLAssistant.refresh();
    }});
    if(window.TLAssistant)window.TLAssistant.init({api,apiStream,toast,language:S.language,contextChanged:filter=>{
      const rangeChanged=filter.range && filter.range!==S.range;
      S.analysisContext=filter;if(rangeChanged){saveCurrentNavigation();S.range=filter.range;localStorage.setItem('tl.range',S.range);syncRangeButtons();load();}
      renderNavigationContext();
    },pricesChanged:async()=>{clearDashboardCache();invalidateViews();await load(true,true);},navigate:(target,filter)=>{
      if(target==='session')openSession(filter.session,filter.tool,filter.project,filter);
      else navigateWithContext(target,filter);
    },drill:filter=>{
      if(filter.session){openSession(filter.session,filter.tool,filter.project,filter);return;}
      navigateWithContext('records',{...filter,query:filter.q || filter.query || '',project_paths:filter.project_paths || '',from:filter.from || '',to:filter.to || ''});
    }});
    if (window.TLManage) window.TLManage.init({api, toast,pricesChanged:async()=>{clearDashboardCache();invalidateViews();await load(true,true);},
      contextChanged:()=>{renderNavigationContext();saveCurrentNavigation();},
      priceLookup:filter=>{navigateWithContext('assistant',typeof filter==='string'?{model:filter}:filter);window.TLAssistant?.openPrices?.(typeof filter==='string'?{model:filter}:filter);},
      ownersChanged:()=>{
        delete S.rendered.projects;delete S.rendered.records;S.recCache={};
        const page=tablePages.get('projects');if(page){page.request++;page.cacheKey=null;}
        window.TLAssistant?.invalidate();
      },
      confirm:(message)=>confirmDialog(message,{danger:true}),
      drill:filter=>navigateWithContext('records',{project:'',model:'',tool:'',project_paths:'',...filter,query:'',from:filter.date || '',to:filter.date || ''})});
    document.addEventListener('tl-service-state',event=>{
      const value=event.detail||{};let node=$('#localServiceStatus');
      if(!node){node=el('span','service-status');node.id='localServiceStatus';node.setAttribute('role','status');$('.tb-actions').prepend(node);}
      node.hidden=value.state==='ready';node.textContent=value.message||'';node.classList.toggle('error',value.state==='unavailable');
      if(value.state==='ready'&&value.generation>1){clearDashboardCache();invalidateViews();load(true,true);}
    });
    document.addEventListener('tl-native-error', event => toast(String(event.detail?.message || event.detail || '操作失败，请重试'), 'err'));
    window.addEventListener('unhandledrejection', (event) => {
      event.preventDefault(); toast((event.reason && event.reason.message) || '操作失败，请重试', 'err');
    });
    initConfirmDialog();
    $('#methodBody').innerHTML = methodologyHTML();
    document.documentElement.classList.add('perf-mode');
    bind();
    bindAutoSettings();
    initFpsMeter();
    const qs = new URLSearchParams(location.search);
    // Apply preferences and make independent pages usable before aggregating a large index.
    const bootP = api('/api/bootstrap').then((b) => { S.boot = b; })
      .catch(() => { S.boot = { config: {} }; });
    await bootP;
    if (!localStorage.getItem('tl.range')) S.range = (S.boot.config || {}).default_range || '30d';
    const theme = qs.get('theme') || (S.boot.config || {}).theme || 'dark';
    S.forceTheme = qs.get('theme') === 'light' ? 'light' : (qs.get('theme') === 'dark' ? 'dark' : null);
    applyTheme(theme, false, false);
    applyFont((S.boot.config || {}).font || 'system', false);
    applyDensity((S.boot.config || {}).density || 'compact', false);
    applyAccent((S.boot.config || {}).accent || 'theme', false);
    applyRadius((S.boot.config || {}).radius || 'theme', false);
    applyLanguage((S.boot.config || {}).language || S.language || 'zh-CN', false);
    // 纯前端偏好（localStorage）：在首帧前应用，避免闪一下再变
    applyBoolPref('motion', readBoolPref('motion', false));
    initFpsPreference();
    watchSystemTheme();
    syncRangeButtons();
    const hashView = location.hash.slice(1);
    if (hashView && TITLES[hashView]) S.view = hashView;
    // 首屏就要按配置隐藏入口（hash 直达被关掉的视图时 switchView 会兜底回总览）
    applyFeatureToggles();
    uiReady = true;
    switchView(S.view,{replace:true});
    if (!S.data) showSkeleton();
    // The shared loader owns cancellation and stale-response checks. Navigation
    // and settings stay available while statistics are calculated in the background.
    load();

    // 首帧布局稳定后只重描图表（避免重播 KPI 计数动画）
    // 首帧布局稳定后按容器真实宽度重描一次图表即可；字体就绪后再补一次。
    // 原来连着跑三次（140/460/fonts.ready）会造成三次全量 SVG 重建。
    // System fonts and SVG viewBoxes do not need a second startup render.
    // Resize handling above redraws width-dependent charts when necessary.
    scheduleAutoScan((S.boot.config || {}).auto_scan_minutes);
    if ((!S.boot || !S.boot.span || !S.boot.span.n) && (S.boot.config || {}).scan_on_start !== false) {
      // 首次运行：自动扫描
      startScan(true);
    } else {
      const s = await api('/api/scan/status');
      if (s.running) pollScan();
      else if (!S.data) updateScanSummary(S.boot);
    }
  }

  document.addEventListener('DOMContentLoaded', main);
})();

