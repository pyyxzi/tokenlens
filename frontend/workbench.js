/* Local UI only. The existing buttons own their actions, preferences and data requests. */
(() => {
  'use strict';
  const groups = [
    ['appearance', '外观与语言', 'Appearance', 'i-moon', ['cardAppearance','cardFeatures']],
    ['scan', '扫描与来源', 'Collection', 'i-radar', ['cardScan','cardRoots']],
    ['budget', '预算提醒', 'Budget', 'i-wallet', ['cardBudget']],
    ['assistant', 'AI 助手', 'AI Assistant', 'i-spark', ['cardAIModels','cardAssistantOptions']],
    ['backup', '备份与维护', 'Maintenance', 'i-shield', ['cardBackup']],
  ];
  function matches(items, input) {
    const words = input.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter(it => words.every(word => (it.name+' '+it.keywords).toLowerCase().includes(word)));
  }
  function barMode(n, width, series) {
    // Keep each day's group distinguishable. Never drop or merge bars.
    return n > 1 && width / n >= 2 * series + 1;
  }
  function heatStats(days) {
    return days.reduce((acc, d) => {
      acc.tokens += Number(d.total) || 0;
      if (d.total || d.requests) acc.active++;
      return acc;
    }, {tokens:0,active:0});
  }
  if (typeof module !== 'undefined') { module.exports={matches,barMode,heatStats}; return; }
  const $ = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));
  const root = document.documentElement;
  const t = (zh,en) => root.lang === 'en-US' ? en : zh;
  const nav = $('#nav');
  const dialog = $('#quickDialog'), input = $('#quickInput'), list = $('#quickList');
  let active = 0, choices = [], selected = 'appearance';
  const narrow = matchMedia('(max-width: 900px)');
  const title = (node,label) => {node.title = label; node.setAttribute('aria-label',label);};
  const icon = name => {
    const i = document.createElement('i');
    i.className = 'ico ' + name; i.setAttribute('aria-hidden','true'); return i;
  };

  // Compact desktop rail. Smaller windows use the slide-out menu instead.
  root.classList.toggle('compact-rail',localStorage.getItem('tl.rail')==='compact');
  function rail() {
    const folded = root.classList.contains('compact-rail') && !narrow.matches;
    title($('#railToggle'),narrow.matches?t('关闭导航','Close navigation'):folded?t('展开导航','Expand navigation'):t('收起导航','Collapse navigation'));
    $('#railToggle').setAttribute('aria-expanded',String(!folded));
    nav.querySelectorAll('a').forEach(a => {
      title(a,a.textContent.trim()+(a.dataset.kbd?'  ·  '+a.dataset.kbd:''));
    });
    for(const id of ['#rescanBtn','#cancelScanBtn','#themeBtn','#aboutBtn','#diagnosticsBtn'])
      title($(id),$(id).textContent.trim());
    title($('#keysBtn'),t('快捷键  ·  ?','Keyboard shortcuts  ·  ?'));
  }
  $('#railToggle').onclick=()=>{
    if (narrow.matches) { $('#navScrim').click(); $('#navToggle').focus(); return; }
    localStorage.setItem('tl.rail',root.classList.toggle('compact-rail')?'compact':'wide');
    rail(); window.dispatchEvent(new Event('resize'));
  };
  narrow.addEventListener('change',()=>{ $('#navScrim').click(); rail(); });
  $('#keysBtn').onclick=()=>{ $('#navScrim').click(); $('#helpMask').classList.add('on'); $('#helpClose').focus(); };
  // Native anchors already handle Enter.
  nav.addEventListener('keydown',event=>{
    if(event.target.matches('a[data-view]') && event.key===' '){
      event.preventDefault(); event.stopPropagation(); event.target.click();
    }
  });

  function preferences(key, reset=false) {
    selected = groups.find(g=>g[0]===key)?.[0] || 'appearance';
    for(const [group,,,,ids] of groups){
      for(const id of ids) {
        const card = document.getElementById(id);
        const parent = card.closest('details') || card;
        parent.hidden = group!==selected;
        if (parent.tagName==='DETAILS' && group==='backup') parent.open=true;
      }
    }
    $('.settings-actions').hidden=selected!=='backup';
    $$('#prefsNav button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.section===selected)));
    if(reset)$('#scroll').scrollTop=0;
  }
  function showPrefs(key) {
    $('#navScrim').click();
    $('#nav a[data-view=settings]').click();
    preferences(key,true);
    requestAnimationFrame(()=>{ $('#scroll').scrollTop=0; });
  }
  function buildPreferences() {
    const prefs = $('#prefsNav');
    prefs.setAttribute('aria-label',t('设置分类','Settings categories'));
    prefs.replaceChildren();
    for(const [key,zh,en] of groups){
      const b=document.createElement('button');
      b.type='button'; b.dataset.section=key; b.setAttribute('aria-controls','prefsGrid');
      b.textContent=t(zh,en); b.onclick=()=>preferences(key,true);
      prefs.append(b);
    }
    preferences(selected);rail();
  }

  function commands() {
    const items=[];
    const add=(name,keywords,glyph,run,kbd='')=>items.push({name,keywords,glyph,run,kbd});
    for(const a of $$('#nav a:not([hidden])')){
      add(a.textContent.trim(),a.dataset.view,a.querySelector('i').classList[1],()=>a.click(),a.dataset.kbd);
    }
    for(const [key,zh,en,glyph] of groups) {
      add(t('设置 · ','Settings · ')+t(zh,en),en+' '+key,glyph,()=>showPrefs(key));
    }
    if(!$('#rangeSeg').classList.contains('context-hidden') && !$('.view[data-view=assistant].active')){
      for(const b of $$('#rangeSeg button')) add(t('时间范围 · ','Range · ')+b.textContent,b.dataset.range,'i-clock',()=>b.click());
    }
    if($('#nav [data-view="manage"]:not([hidden])')){
      for(const [tab,zh,en] of [['anomalies','成本异常','Cost changes'],['projects','项目归属','Project ownership'],
        ['bills','账单对账','Reconcile bills'],['history','历史保留','Retained history']]){
        add(t(zh,en),tab+' '+en,'i-grid',()=>window.TLNavigation.navigate('manage',{tab,cost_basis:'total_cost'}));
      }
    }
    const itemsById=[
      ['#rescanBtn','scan','i-refresh','R'],['#themeBtn','theme 主题','i-moon','T'],
      ['#methodBtn','methodology','i-info',''],['#keysBtn','keyboard','i-keys','?'],
      ['#aboutBtn','about','i-info','']
    ];
    for(const [id,keys,glyph,kbd] of itemsById){
      const b=$(id);
      if(!b.hidden && !b.disabled) add((b.textContent.trim()||b.title).split('  ·  ')[0],keys,glyph,()=>b.click(),kbd);
    }
    return items;
  }
  function highlight(i) {
    if(!choices.length){input.removeAttribute('aria-activedescendant');return;}
    active = (i + choices.length) % choices.length;
    Array.from(list.children).forEach((b,index)=>b.setAttribute('aria-selected',String(index===active)));
    const b=list.children[active];
    input.setAttribute('aria-activedescendant',b.id);
    b.scrollIntoView({block:'nearest'});
  }
  function execute(index) {
    const item=choices[index]; if(!item)return;
    dialog.close(); item.run();
  }
  function update() {
    const q=input.value.trim();
    choices=matches(commands(),q);
    if(q)choices.push({name:t('在流水中搜索 “','Search records for “')+q+'”',glyph:'i-search',run:()=>{
      const search=$('#searchInput');
      search.value=q; search.dispatchEvent(new Event('input',{bubbles:true}));
    }});
    list.replaceChildren();
    choices.forEach((it,index)=>{
      const b=document.createElement('button');
      b.type='button'; b.id='quickOption'+index; b.tabIndex=-1;
      b.setAttribute('role','option'); b.append(icon(it.glyph),it.name);
      if(it.kbd){const key=document.createElement('kbd'); key.textContent=it.kbd; b.append(key);}
      b.onmousedown=e=>e.preventDefault();
      b.onclick=()=>execute(index);
      list.append(b);
    });
    list.scrollTop=0;highlight(0);
  }
  function open() {
    if(dialog.open)return;
    if(document.querySelector('dialog[open], .mask.on, .modal-mask.on, .drawer.on, .preset-editor'))return;
    $('#navScrim').click(); $('#rangePop').hidden=true;
    $('#exportMenu').classList.remove('on'); $('#exportBtn').classList.remove('open');
    input.value=''; dialog.showModal(); update(); input.focus();
  }
  input.oninput=update;
  input.onkeydown=e=>{
    if(e.isComposing || e.keyCode===229)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault(); highlight(active+(e.key==='ArrowDown'?1:-1)); }
    if(e.key==='Enter'){ e.preventDefault(); execute(active); }
  };
  $('#quickOpen').onclick=open; $('#quickClose').onclick=()=>dialog.close();
  dialog.addEventListener('click',e=>{
    if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();}
  });
  document.addEventListener('keydown',e=>{
    if(e.isComposing || e.defaultPrevented)return;
    if((e.ctrlKey||e.metaKey) && !e.altKey && e.key.toLowerCase()==='k'){
      if(!document.querySelector('dialog[open]:not(#quickDialog)')){e.preventDefault();if(!e.repeat)dialog.open?dialog.close():open();}
    }
    if(e.key==='Escape' && root.classList.contains('nav-open')){
      $('#navScrim').click();$('#navToggle').focus();e.preventDefault();
    }
  });
  function language() {
    const labels=[t('工作区','Workspace'),t('用量分析','Usage'),t('数据管理','Data'),t('应用','Application')];
    $$('.nav-label').forEach((el,i)=>el.textContent=labels[i]);
    const quick=t('快速操作','Commands');
    for (const id of ['#methodClose','#aboutClose','#helpClose','#drawerClose','#rangePopClose'])
      title($(id),t('关闭','Close')+'  ·  Esc');
    $('#quickOpen span').textContent=$('#quickTitle').textContent=$('#quickHelp').textContent=quick;
    title($('#quickOpen'),quick+'  ·  Ctrl K');
    title($('#quickClose'),t('关闭','Close'));
    input.placeholder=t('跳转页面、调整设置或搜索流水…','Jump to a page, change settings or search records…');
    input.setAttribute('aria-label',input.placeholder);
    $('#quickTips').textContent=t('↑ ↓ 选择　 Enter 执行　 Esc 关闭','↑ ↓ Navigate　 Enter Select　 Esc Close');
    $('#searchInput').placeholder=t('搜索流水…','Search records…');
    $('#searchInput').setAttribute('aria-label',t('按模型、项目或会话搜索流水','Search records by model, project or session'));
    title($('#searchClear'),t('清除搜索','Clear search'));
    $('#themeHelp').textContent=t('切换主题','Cycle themes');
    $('#exportHelp').textContent=t('打开导出菜单','Open export menu');
    $('#navToggle').setAttribute('aria-label',t('打开导航','Open navigation'));
    nav.setAttribute('aria-label',t('页面','Pages'));
    $('.sidebar').setAttribute('aria-label',t('主导航','Navigation'));
    $('#navScrim').setAttribute('aria-label',t('关闭导航','Close navigation'));
    $('#seeTools').textContent=t('全部工具','All tools')+' →';
    $('#seeTools').onclick=()=>$('#nav a[data-view=tools]').click();
    buildPreferences();
  }
  // Keep keyboard focus inside the open surface. Native dialogs already do this.
  document.addEventListener('keydown',e=>{
    if(e.key!=='Tab'||e.defaultPrevented||$('dialog[open]'))return;
    const modal=$('#confirmMask.on')||$('.modal-mask.on')||$('#drawer.on')||$('.nav-open .sidebar');
    if(!modal)return;
    const tabbable=Array.from(modal.querySelectorAll('button:enabled,a[href],input:enabled,select:enabled,textarea:enabled,[tabindex="0"]'))
      .filter(el=>el.getClientRects().length);
    if(!tabbable.length)return;
    const first=tabbable[0],last=tabbable[tabbable.length-1];
    if(!modal.contains(e.target)||e.target===(e.shiftKey?first:last)){
      e.preventDefault();(e.shiftKey?last:first).focus();
    }
  });
  window.TLWorkbench={language,rail,preferences,showPrefs,barMode,heatStats};
})();
