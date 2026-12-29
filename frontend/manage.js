/* Local cost management. User content is escaped and never sent to a model. */
(() => {
  'use strict';
  let api, toast, drill, pricesChanged, openPrices, data, range = '30d', english = false, tab = 'projects', request = 0;
  let preview = null, basis = 'total_cost';
  let projectDialog = null;
  let contextChanged, ownersChanged;
  // Keep table pagination independent from forms and aggregate cards.
  const pageSizes = [20, 50, 100];
  const tableStates = Object.create(null), tableViews = Object.create(null);
  let internalOffset = 0, internalLimit = 20, internalScrollPending = false;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const t = (zh, en) => english ? en : zh;
  const money = (n) => {
    const full = window.TLMoney?.format(n) ?? ('$' + Number(n || 0).toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:6}));
    const compact = window.TLMoney?.format(n, {precision:2});
    return compact && /[1-9]/.test(compact) ? compact : full;
  };
  const price = (n) => n == null ? '—' : '$' + Number(n).toLocaleString('en-US',{maximumFractionDigits:6});
  const costLabel = kind => window.TLMoney?.label(kind,english) || ({actual:t('实付','Actual'),estimated:t('估算','Estimated'),free:t('免费','Free'),unknown:t('未定价','Unpriced')})[kind];
  const num = (n) => Number(n || 0).toLocaleString(english ? 'en-US' : 'zh-CN');
  const time = (n) => n ? new Date(n * 1000).toLocaleString(english ? 'en-US' : 'zh-CN') : '—';
  const empty = (text) => `<p class="manage-empty">${esc(text)}</p>`;
  const button = (action, label, index = '', cls = 'btn btn-ghost btn-xs') => `<button type="button" class="${cls}" data-action="${action}" data-index="${esc(index)}">${label}</button>`;
  function table(heads, rows, numeric = []) {
    return `<div class="table-wrap"><table class="tbl manage-table"><thead><tr>${heads.map((h,i) => `<th scope="col"${numeric.includes(i) ? ' class="manage-num-head"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  }
  const input = (id, label, value = '', type = 'text', extra = '') => `<label class="field"><span>${label}</span><input class="input" id="${id}" type="${type}" value="${esc(value)}" ${extra}></label>`;
  const field = (id) => ($(id).value || '').trim();
  const today = () => { const d = new Date(); return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-'); };
  const pageButton = (key, page, label, disabled = false, current = false) =>
    `<button type="button" class="btn ${current ? 'btn-primary' : 'btn-ghost'} btn-xs" data-manage-key="${key}" data-manage-page="${page}" ${disabled ? 'disabled' : ''}${current ? ' aria-current="page"' : ''}>${label}</button>`;
  function pageNumbers(key, cur, pages) {
    const marks = new Set([1, pages, cur]);
    if (pages <= 9) { for (let i = 1; i <= pages; i++) marks.add(i); }
    else { for (let d = 1; d <= 2; d++) { marks.add(cur - d); marks.add(cur + d); } }
    const ordered = [...marks].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
    const out = [];
    let last = 0;
    for (const page of ordered) {
      if (page - last > 1) out.push('<span class="manage-pager-gap">…</span>');
      out.push(pageButton(key, page, String(page), page === cur, page === cur));
      last = page;
    }
    return out.join('');
  }

  function pagerHTML(key, total, page, size, shown) {
    if (!total) return '';
    const pages = Math.max(1, Math.ceil(total / size));
    const start = (page - 1) * size + 1, end = start + shown - 1;
    return `<nav class="manage-pager" aria-label="${t('表格分页','Table pagination')}"><span class="manage-pager-info">${t(`第 ${num(start)}–${num(end)} 条，共 ${num(total)} 条`, `Showing ${num(start)}–${num(end)} of ${num(total)}`)}</span><label class="manage-pager-size">${t('每页','Rows per page')}<select class="input sm" data-manage-key="${key}" data-manage-size>${pageSizes.map(n=>`<option value="${n}" ${size===n?'selected':''}>${n}</option>`).join('')}</select></label>${pages > 1 ? `${pageButton(key, page - 1, t('‹ 上一页','‹ Previous'), page <= 1)}<span class="manage-pager-pages">${pageNumbers(key, page, pages)}</span>${pageButton(key, page + 1, t('下一页 ›','Next ›'), page >= pages)}<form class="manage-pager-jump" data-manage-key="${key}" data-manage-jump><label>${t('跳至','Page')}<input class="input sm" type="number" min="1" max="${pages}" step="1" value="${page}" aria-label="${t('跳转页码','Page number')}"></label><button type="submit" class="btn btn-ghost btn-xs">${t('确定','Go')}</button></form>` : ''}<span>${t(`第 ${page} / ${pages} 页`, `Page ${page} of ${pages}`)}</span></nav>`;
  }

  function pagedContent(key) {
    const view = tableViews[key], state = tableStates[key];
    state.page = Math.min(Math.max(1, state.page), Math.max(1, Math.ceil(view.rows.length / state.size)));
    const start=(state.page-1)*state.size;
    const slice=view.rows.slice(start,start+state.size);
    const rows=view.format?slice.map((r,i)=>view.format(r,start+i)):slice;
    const html = table(view.heads, rows, view.numeric);
    if(['bill-preview','history','bills'].includes(key)){
      const widths=key==='bill-preview'?[24,13,13,13,37]:key==='history'?[24,12,20,16,16,12]:[22,18,8,32,20];
      return html.replace('tbl manage-table','tbl manage-table data-table evidence-table')
        .replace('<thead>','<colgroup>'+widths.map(w=>'<col style="width:'+w+'%">').join('')+'</colgroup><thead>')+
        pagerHTML(key,view.rows.length,state.page,state.size,rows.length);
    }
    return (key === 'projects' ? html.replace('tbl manage-table', 'tbl manage-table data-table manage-project-table').replace('<thead>', '<colgroup><col style="width:32%"><col style="width:16%"><col style="width:16%"><col style="width:22%"><col style="width:14%"></colgroup><thead>') : html) + pagerHTML(key, view.rows.length, state.page, state.size, rows.length);
  }
  function pagedTable(key, heads, rows, numeric = [], format = null) {
    tableStates[key] ||= {page:1, size:20};
    tableViews[key] = {heads, rows, numeric, format};
    return `<section class="manage-table-section" data-manage-table="${key}">${pagedContent(key)}</section>`;
  }
  function updateTable(key) {
    const container = document.querySelector(`[data-manage-table="${key}"]`);
    if (!container) return;
    const focus = container.contains(document.activeElement);
    container.innerHTML = pagedContent(key);
    bindActions(container); bindPagination(container);
    window.TLResponsive?.apply(container);
    window.TLMotion?.animate(container);
    if (focus) container.querySelector('[data-manage-size]')?.focus({preventScroll:true});
    container.scrollIntoView({block:'start', behavior:'instant'});
  }
  function bindPagination(root) {
    const go = (key, value) => {
      const state = key === 'internal' ? {page:1, size:internalLimit} : tableStates[key];
      const total = key === 'internal' ? data.internal.records : tableViews[key]?.rows.length;
      if (!state || !Number.isFinite(value)) return;
      state.page = Math.min(Math.max(1, Math.floor(value)), Math.max(1, Math.ceil(total / state.size)));
      if (key === 'internal') {internalOffset=(state.page - 1) * internalLimit; internalScrollPending=true; refresh();}
      else updateTable(key);
      contextChanged?.();
    };
    root.querySelectorAll('[data-manage-page]').forEach(b=>b.onclick=()=>go(b.dataset.manageKey, Number(b.dataset.managePage)));
    root.querySelectorAll('[data-manage-size]').forEach(s=>s.onchange=()=>{
      const size=Number(s.value), key=s.dataset.manageKey;
      if (!pageSizes.includes(size)) return;
      if (key === 'internal') {internalLimit=size; internalOffset=0; internalScrollPending=true; refresh();}
      else {tableStates[key]={page:1,size}; updateTable(key);}
      contextChanged?.();
    });
    root.querySelectorAll('[data-manage-jump]').forEach(form=>form.onsubmit=e=>{
      e.preventDefault(); if (form.reportValidity()) go(form.dataset.manageKey, Number(form.querySelector('input').value));
    });
  }

  async function act(body) {
    const result = await api('/api/manage', {method:'POST', body});
    if (result.ok === false) throw new Error(result.error || t('操作失败', 'Action failed'));
    if (['project_save','project_release'].includes(body.action))ownersChanged?.();
    if (['price_save','price_delete'].includes(body.action)) await pricesChanged?.();
    return result;
  }
  async function refresh() { return render(range, english); }

  const projectModes = ['all','open','owned'];
  let projectMode='all';
  const leaf = path => path.split(/[\\/]/).filter(Boolean).pop() || path;
  function projectContent() {
    const all=data.projects || [], owned=all.filter(r=>r.managed).length;
    const openCost=all.reduce((sum,r)=>sum+(r.managed?0:r.cost),0);
    const rows=all.map((r,i)=>({r,i})).filter(({r})=>projectMode==='all'||r.managed===(projectMode==='owned'));
    const tabs=[t('全部','All'),t('待归属','Unassigned'),t('已归属','Assigned')];
    return `<div class="manage-intro"><div><h3>${t('项目归属','Project ownership')}</h3>
      <p>${t('待归属费用','Unassigned cost')} <strong>${money(openCost)}</strong> · ${t('按完整路径合并，月预算按自然月计算。','Group exact paths. Budgets use the calendar month.')}</p></div>
      <div class="mini-tabs">${tabs.map((label,i)=>button('project-mode',label+' '+[all.length,all.length-owned,owned][i],i,projectModes[i]===projectMode?'selected':'')).join('')}</div></div>`+
      (rows.length ? pagedTable('projects',[t('项目 / 路径','Project / paths'),t('Token / 调用','Tokens / calls'),t('采集金额','Saved cost'),t('本月 / 月预算','Month / budget'),t('操作','Actions')],rows,[1,2,3],({r,i})=>`<tr>
        <td><span class="data-identity" title="${esc(r.paths.join('\n'))}"><b>${esc(r.managed?r.name:leaf(r.name))}</b>
        <small>${r.managed?num(r.paths.length)+t(' 个路径',' paths')+' · '+esc(r.tags.join(' · ')||t('已归属','Assigned')):esc(r.name)}</small></span></td>
        <td class="num"><b>${num(r.tokens)}</b><small>${num(r.requests)} ${t('次调用','calls')}</small></td>
        <td class="num">${money(r.cost)}</td><td class="num">${money(r.period_cost)}
        <small class="${r.budget&&r.ratio>=1?'manage-danger':''}">${r.budget?money(r.budget)+' · '+(r.ratio*100).toFixed(1)+'%':t('未设预算','No budget')}</small>
        ${r.budget?`<progress class="owner-meter" max="1" value="${Math.min(1,r.ratio)}"></progress>`:''}</td>
        <td><div class="manage-project-actions">${button('edit-project',r.managed?t('编辑','Edit'):t('归属','Assign'),i)}${button('project-records',t('明细','View'),i)}</div></td></tr>`)
        :empty(all.length?t('此分类下没有项目。','No projects in this group.'):t('扫描后在这里归属项目。','Scan to discover projects.')));
  }

  function closeProjectEditor() {
    if(!projectDialog)return;
    const dialog=projectDialog;projectDialog=null;
    if(dialog.open)dialog.close();
    dialog.remove();
  }
  function openProjectEditor(index) {
    const source=data.projects[index];
    if(!source)return;
    closeProjectEditor();
    const dialog=projectDialog=document.createElement('dialog');
    dialog.className='manage-project-dialog';dialog.dataset.noTranslate='';
    dialog.setAttribute('aria-labelledby','manageEditorTitle');
    const targets=source.managed?[source]:[source,...data.projects.filter(p=>p.managed)];
    dialog.innerHTML=`<header><h3 id="manageEditorTitle">${t('项目归属','Project ownership')}</h3>
      <button type="button" class="icon-btn" aria-label="${t('关闭','Close')}">×</button></header>
      <form id="manageProjectForm" class="manage-form">
       <label class="field"><span>${t('归入项目','Assign to')}</span><select class="input" id="manageProject">${targets.map((p,i)=>`<option value="${i}">${esc(p.managed?p.name:t('新建项目','New project'))}</option>`).join('')}</select></label>
       ${input('manageProjectName',t('项目名称','Project name'),'','text','required maxlength="200"')}
       ${input('manageProjectTags',t('标签，用逗号分隔','Tags, comma separated'))}
       ${input('manageProjectBudget',t('月预算（USD，0 为不限）','Monthly budget (USD, 0 = none)'),0,'number','min="0" step="0.01" required')}
       <div class="manage-wide"><label class="field"><span id="pathCount"></span><input id="pathSearch" class="input" type="search" placeholder="${t('搜索路径，勾选关联目录或工作树','Find paths or worktrees to include')}"></label>
       <div class="path-picker" id="pathPicker"></div></div>
       <div id="manageEditorStatus" class="manage-wide manage-danger" role="status"></div>
       <div class="manage-wide manage-actions"><button type="submit" class="btn btn-primary" data-action="save-project">${t('保存归属','Save assignment')}</button>
         ${source.managed?button('project-release',t('解除归属','Ungroup')):''}</div></form>`;
    document.body.append(dialog);
    dialog.querySelector('header button').onclick=closeProjectEditor;
    dialog.addEventListener('cancel',e=>{e.preventDefault();closeProjectEditor();});
    let target,selected,paths;
    const count=()=>$('#pathCount').textContent=t('已选路径','Selected paths')+' '+selected.size+' / 100 · '+t('仅合并勾选的路径','Only checked paths are grouped');
    function list(){
      const query=$('#pathSearch').value.toLowerCase().trim();
      const match=paths.filter(p=>!query||p.toLowerCase().includes(query));
      const visible=match.slice(0,150);
      $('#pathPicker').innerHTML=visible.map((path,i)=>`<label><input type="checkbox" value="${i}" ${selected.has(path)?'checked':''}><span>${esc(path)}</span></label>`).join('')+
        (match.length>150?`<small>${t('显示前 150 项，请搜索缩小范围','First 150 shown. Refine the search.')}</small>`:'');
      $('#pathPicker').onchange=e=>{
        const path=visible[e.target.value];
        e.target.checked?selected.add(path):selected.delete(path);
        count();
      };
      count();
    }
    function fill(){
      target=targets[Number($('#manageProject').value)];
      selected=new Set([...target.paths,...source.paths]);
      const root=source.paths[0].split(/\/(?:\.claude\/worktrees|\.worktrees|worktrees)\//)[0];
      const candidates=data.projects.filter(p=>!p.managed&&!selected.has(p.paths[0])).map(p=>p.paths[0]);
      const related=p=>p===root||p.startsWith(root+'/')||root.startsWith(p+'/');
      paths=[...selected,...candidates.filter(related),...candidates.filter(p=>!related(p))];
      $('#manageProjectName').value=target.managed?target.name:leaf(root).slice(0,200);
      $('#manageProjectTags').value=target.tags.join(', ');
      $('#manageProjectBudget').value=target.budget||0;
      $('#pathSearch').value='';list();
    }
    $('#pathSearch').oninput=list;$('#manageProject').onchange=fill;fill();
    async function save(body){
      if(dialog.dataset.busy)return;
      dialog.dataset.busy='1';
      const status=$('#manageEditorStatus');
      try{
        await act(body);closeProjectEditor();toast(t('已更新项目归属','Assignment updated'),'ok');
        projectMode='all';await refresh();
      }catch(e){status.textContent=e.message;}
      finally{delete dialog.dataset.busy;}
    }
    $('#manageProjectForm').onsubmit=e=>{
      e.preventDefault();
      if(!selected.size||selected.size>100||!field('#manageProjectName')){
        $('#manageEditorStatus').textContent=t('请填写项目名称，勾选 1 至 100 条路径。','Enter a name and select 1–100 paths.');return;
      }
      save({action:'project_save',project:target.id,name:field('#manageProjectName'),tags:field('#manageProjectTags').split(/[,，]/).filter(Boolean),budget:Number(field('#manageProjectBudget')),paths:[...selected]});
    };
    const release=dialog.querySelector('[data-action="project-release"]');
    if(release)release.onclick=()=>{
      if(!release.dataset.confirm){
        release.dataset.confirm='1';release.textContent=t('确认解除','Confirm ungroup');
        $('#manageEditorStatus').textContent=t('将移除名称、标签与预算，原始流水保留。','This removes the name, tags and budget. Records stay intact.');return;
      }
      save({action:'project_release',id:source.id});
    };
    dialog.showModal();$('#manageProjectName').focus({preventScroll:true});
    $('#manageProjectName').select();
  }

  function qualityContent() {
    const q = data.quality;
    const labels = {exact:t('逐请求','Per request'),aggregate:t('汇总','Aggregated'),heuristic:t('近似提取','Heuristic'),detection:t('仅检测','Detection only')};
    return `<div class="manage-intro"><div><h3>${t('知道数字覆盖了什么','Know what your numbers cover')}</h3><p>${t('错误来源保留最近成功快照；近似和汇总数据会明确标注。','Failed sources keep the last successful snapshot; approximate and aggregate data are labelled.')}</p></div><span class="manage-note">${t('最近扫描','Last scan')} ${time(q.last_scan)}</span></div>` +
      (q.sources.length ? pagedTable('quality-sources',[t('来源','Source'),t('精度 / 状态','Quality / status'),t('接受 / 原始 / 跳过','Accepted / raw / skipped'),t('最近成功','Last success'),t('采集说明','Collection notes')], q.sources.map(r=>`<tr><td><b>${esc(english ? r.name_en || r.name : r.name)}</b></td><td>${esc(labels[r.quality] || r.quality || '—')}<small>${esc(r.status)}</small></td><td class="num">${num(r.accepted_records)} / ${num(r.raw_records)} / ${num(r.skipped_records)}</td><td>${time(r.last_success_at)}</td><td class="manage-wrap">${esc(r.error || r.note || '—')}</td></tr>`), [2]) : empty(t('尚无采集报告。请先扫描本地数据。','No collection reports yet. Scan local data first.'))) +
      `<h4>${t('待定价模型','Models awaiting prices')}</h4>` + (q.unknown_models.length ? pagedTable('quality-models',[t('模型','Model'),'Token',t('记录','Records'),t('操作','Actions')],q.unknown_models.map((r,i)=>`<tr><td>${esc(r.model || t('未知模型','Unknown model'))}</td><td class="num">${num(r.tokens)}</td><td class="num">${num(r.records)}</td><td>${button('unknown-records',t('查看明细','View records'),i)} ${r.model&&r.model!=='未知模型'?button('fill-model-price',t('查询并预览补价','Find and review prices'),i):''}</td></tr>`), [1, 2]) : empty(t('当前范围没有未知成本记录。','No unknown-cost records in this range.')));
  }

  function pricesContent() {
    return `<div class="manage-intro"><div><h3>${t('保留历史，解释每一次调价','Keep history and explain every price change')}</h3><p>${t('单价单位为 USD / 百万 Token。新采集按调用日期应用已生效版本；已有金额、实付和免费记录保持原值。','Rates are USD per million tokens. New records use the version effective on the call date; saved, actual and free costs are retained.')}</p></div></div>` +
      `<form id="managePriceForm" class="manage-form">${input('managePriceModel',t('模型（完整名称）','Model (exact name)'),'','text','required maxlength="200"')}${input('managePriceDate',t('生效日期','Effective date'),today(),'date','required')}${input('managePriceSource',t('价格来源 / 备注','Price source / note'),'','text','maxlength="500"')}${['输入','输出','缓存读','缓存写'].map((label,i)=>input('managePrice'+i,t(label,['Input','Output','Cache read','Cache write'][i]),0,'number','min="0" step="any" required')).join('')}<div class="manage-wide">${button('save-price',t('保存价格版本','Save price version'),'','btn btn-primary')}</div></form>` +
      (data.prices.length ? pagedTable('prices',[t('模型','Model'),t('生效日期','Effective'),t('输入 / 输出 / 缓存读 / 写','Input / output / cache read / write'),t('来源','Source'),t('操作','Actions')],data.prices.map((r,i)=>`<tr><td>${esc(r.model)}</td><td>${esc(r.effective_from)}<small><code>${esc(r.id)}</code></small></td><td class="num">${r.prices.map(price).join(' / ')}</td><td>${esc(r.source)}</td><td>${button('delete-price',t('删除版本','Delete version'),i)}</td></tr>`), [2]) : empty(t('尚无自定义价格版本。未覆盖的记录使用采集时保存的金额。','No price versions yet. Uncovered records use their saved cost.'))) +
      `<details class="manage-audit"><summary>${t('价格变更记录','Price change history')}</summary>${pagedTable('price-audit',[t('时间','Time'),t('操作','Action'),t('变更后','After')], (data.price_audit || []).map(r=>`<tr><td>${time(r.created_at)}</td><td>${esc(r.action)}</td><td class="manage-wrap"><code>${esc(r.after_json)}</code></td></tr>`))}</details>`;
  }

  let billDraft={csv:'',name:''}, billTicket=0;
  function billEvidence(r){
    const hints={
      missing:t('当天无此模型，核对名称、时区和采集范围','No model that day. Check its name, time zone and coverage.'),
      scope:t('有同日同模型记录，请核对工具或项目','Model seen that day. Check tool or project.'),
      currency:t('币种未确认，金额已排除','Unconfirmed currency excluded'),
      unpriced:t('存在未定价用量，核对单价与用量','Unpriced usage. Check rates and token details.'),
      estimate:t('包含估算，核对计价版本、折扣与缓存','Contains estimates. Check rates, discounts and cache.'),
      versions:t('同日涉及多个价格版本','Multiple price versions on this date'),
      free:t('含免费记录，核对收费范围','Includes free usage. Check scope.'),
      match:t('金额一致','Amounts match'),
      billed_more:t('账单偏高，核对采集缺口、税费及截止日','Bill higher. Check missing logs, tax and cutoff.'),
      billed_less:t('账单偏低，核对折扣、赠额及重复来源','Bill lower. Check discounts, credits and duplicates.')
    };
    const labels=(r.hints||[]).map(code=>hints[code]).filter(Boolean);
    return `<details class="bill-evidence"><summary>${labels[0]||t('历史快照','Saved snapshot')}</summary>
      ${labels.slice(1).map(l=>`<p>${l}</p>`).join('')}
      <p>USD ${Number(r.billed).toFixed(6)} − ${Number(r.recorded).toFixed(6)} = ${Number(r.difference).toFixed(6)}</p>
      ${r.actual!=null?`<p>${t('实付','Actual')} ${money(r.actual)} · ${t('估算','Estimated')} ${money(r.estimated)} · ${num(r.calls)} ${t('次','calls')} · ${num(r.tokens)} Token</p>`:''}
      ${r.price_versions?.length?`<p>${t('估算版本','Price versions')} ${r.price_versions.map(esc).join(' · ')}</p>`:''}
      ${r.unknown_records?`<p>${num(r.unknown_records)} ${t('条未定价','unpriced records')}</p>`:''}
      ${r.matched_records?button('bill-records',num(r.matched_records)+t(' 条流水',' records'),r.index):''}
    </details>`;
  }
  function previewHTML(report) {
    if(!report)return '';
    const count=report.rows.filter(r=>r.difference!==0).length;
    return `<div class="manage-preview"><h4>${esc(report.name||t('对账结果','Results'))} · ${num(count)} ${t('项差异','differences')}</h4>
      <p>${t('账单','Billed')} ${money(report.totals.billed)} − ${t('记录','Recorded')} ${money(report.totals.recorded)} = <b>${plus(report.totals.difference)}</b> · ${t('展开提示查看依据，核查建议仅供参考。','Expand a row for evidence. Suggestions are not confirmed causes.')}</p>`+
      (report.errors||[]).slice(0,20).map(e=>`<p class="manage-danger">${t('行','Line')} ${esc(e.line)} · ${esc(e.error)}</p>`).join('')+
      (report.rows.length?pagedTable('bill-preview',[t('日期 / 模型','Date / model'),t('账单','Billed'),t('记录','Saved'),t('差额','Delta'),t('差异解释','Evidence')],report.rows,[1,2,3],(r,i)=>`<tr>
       <td>${esc(r.date)}<small>${esc(r.model)}<br>${esc([r.tool,r.project].filter(Boolean).join(' · '))}</small></td>
       <td class="num">${money(r.billed)}</td><td class="num">${money(r.recorded)}</td>
       <td class="num ${r.difference?'manage-danger':''}">${plus(r.difference)}</td><td>${billEvidence({...r,index:i})}</td></tr>`):'')+'</div>';
  }

  function reconciliationContent() {
    return `<div class="manage-intro"><div><h3>${t('核对账单，不改写原始记录','Reconcile bills while keeping original records')}</h3><p>${t('按本地日期和模型匹配，可填工具 ID、项目路径或唯一项目名。金额以 USD 输入。','Use local dates and USD. Optional tool ID, exact path or unique project name.')}</p></div></div><form id="manageBillForm" class="manage-form">${input('manageBillName',t('账单名称','Bill name'),'','text','maxlength="200"')}<label class="field"><span>${t('选择 CSV（UTF-8，最多2MB）','CSV file (UTF-8, max 2MB)')}</span><input class="input" type="file" accept=".csv,text/csv" id="manageBillFile"></label><label class="field manage-wide"><span>${t('CSV内容：date,model,cost_usd；可选tool,project','CSV: date,model,cost_usd; optional tool,project')}</span><textarea class="input manage-code" id="manageBillCSV" rows="3" placeholder="date,model,cost_usd,tool&#10;2026-10-09,model-name,1.25,tool-name"></textarea></label><div class="manage-wide manage-actions">${button('bill-preview',t('预览差异','Preview differences'),'','btn btn-primary')}${button('bill-import',t('保存对账','Save reconciliation'))}${button('bill-template',t('下载模板','Download template'))}</div></form><div id="managePreview">${previewHTML(preview)}</div><h4>${t('已保存对账','Saved reconciliations')}</h4>` +
      (data.reconciliations.length ? pagedTable('bills',[t('账单','Bill'),t('保存时间','Saved'),t('行数','Rows'),t('账单 / 记录 / 差额','Billed / recorded / difference'),t('操作','Actions')],data.reconciliations.map((r,i)=>`<tr><td>${esc(r.name)}</td><td>${time(r.created_at)}</td><td class="num">${num(r.rows)}</td><td class="num">${money(r.billed)} / ${money(r.recorded)} / ${money(r.difference)}</td><td>${button('open-bill',t('查看','Open'),i)} ${button('delete-bill',t('删除','Delete'),i)}</td></tr>`), [2, 3]) : empty(t('尚无已保存对账。','No saved reconciliations.')));
  }

  const dimensions=['model','project','tool'];
  let dimension='model', confirmAction, analysisController, renderController;
  const plus=n=>n==null?'—':(n>0?'+':n<0?'−':'')+money(Math.abs(n));
  const pct=n=>(n*100).toFixed(1)+'%';
  function anomaliesContent(){
    const title=t('成本异常','Cost changes');
    if(range==='all')return empty(t('请选择一个有限时间范围，与前一等长周期比较。','Choose a time range to compare against the preceding period.'));
    if(!data.anomalies)return data.analysisError?button('analysis-retry',t('分析暂不可用，点击重试','Analysis unavailable. Retry')):
      `<p class="manage-empty" role="status">${t('正在对比上一个等长周期…','Comparing the preceding period…')}</p>`;
    const rows=data.anomalies.map((r,i)=>({r,i})).filter(({r})=>r.kind===dimension);
    const labels=[t('模型','Model'),t('项目','Project'),t('工具','Tool')];
    const spikes=rows.filter(({r})=>r.level==='spike').length;
    const heading=`<div class="manage-intro"><div><h3>${title} · ${spikes} ${t('项显著增长','spikes')}</h3>
      <p>${t('按采集金额比较。增幅 ≥ 30% 且增加 ≥ 1 USD 标记为显著增长。每个维度最多列出 30 项。','Saved costs. Spikes require ≥30% and ≥1 USD growth. Up to 30 per dimension.')}</p></div>
      <div class="mini-tabs">${labels.map((l,i)=>button('dimension',l,i,dimensions[i]===dimension?'selected':'')).join('')}</div></div>`;
    if(!rows.length)return heading+empty(t('当前维度没有已计价的增长项。','No increases in known cost for this dimension.'));
    return heading+`<div class="changes">${rows.map(({r,i},j)=>{
      const a=r.current,b=r.previous;
      const label=({spike:t('显著增长','Spike'),growth:t('增长','Growth'),new:t('无基准','No baseline')})[r.level];
      const traffic=r.volume_delta!=null;
      const driver=traffic?(r.volume_delta>=r.mix_delta?t('用量增加','More tokens'):t('单位成本上升','Higher cost per token')):
        (r.level==='new'?t('上期缺少正金额','No positive prior cost'):t('计价或用量不完整','Incomplete usage or pricing'));
      const cache=v=>v.prompt?pct(v.cached/v.prompt):'—';
      return `<details class="change-row" ${j===0?'open':''}>
        <summary><span class="change-flag ${r.level}">${label}</span><strong title="${esc(r.title)}">${esc(r.title)}</strong>
          <span class="change-driver">${driver}</span><b>${r.delta==null?money(r.current_cost):plus(r.delta)}</b>
          <span>${r.ratio==null?t('本期','Current'):'+'+pct(r.ratio)}</span></summary>
        <div class="change-detail">
          ${r.previous_cost>0?`<div class="change-bars" aria-hidden="true">
            <div><span>${t('上期','Previous')}</span><i style="width:${pct(r.previous_cost/r.current_cost)}"></i></div>
            <div><span>${t('本期','Current')}</span><i></i></div></div>`:''}
          <div class="change-metrics">${[
            [t('费用','Cost'),r.previous_cost==null?'—':money(r.previous_cost),money(r.current_cost)],
            ['Token',b.tokens==null?'—':num(b.tokens),num(a.tokens)],
            [t('调用','Calls'),b.calls==null?'—':num(b.calls),num(a.calls)],
            [t('缓存命中','Cache hit'),cache(b),cache(a)]
          ].map(([title,x,y])=>`<div><small>${title}</small><span>${x} → <b>${y}</b></span></div>`).join('')}</div>
          <p>${traffic?t('按上期平均单价折算，用量影响 ','At prior average rates, volume contributed ')+plus(r.volume_delta)+t('，单价、缓存和模型组合影响 ',' and the remaining rate/mix effect was ')+plus(r.mix_delta):t('数据不足，不推算涨幅来源。','Insufficient data to decompose the change.')}</p>
          <p>${t('上期','Previous')} ${esc(r.previous_range)} · ${t('有记录天数','Active days')} ${b.days||0} → ${a.days} · ${t('本期估算','Current estimate')} ${money(a.estimated)} · ${num(a.unpriced)} ${t('条未定价','unpriced')}</p>
          <div class="manage-actions">${button('anomaly-records',t('本期流水','Current records'),i)}
            ${b.days?button('previous-records',t('上期流水','Previous records'),i):''}</div>
        </div></details>`;
    }).join('')}</div>`;
  }
  async function loadAnalysis(){
    if(tab!=='anomalies'||!data||data.anomalies||data.analysisError||range==='all'||data.pending)return;
    const current=data;
    analysisController?.abort();
    const controller=analysisController=new AbortController();
    current.pending=true;
    try{
      const result=await api('/api/manage?section=anomalies&range='+encodeURIComponent(range),{signal:controller.signal});
      current.anomalies=result.anomalies;
    }catch(e){if(e.name!=='AbortError')current.analysisError=true;}
    finally{current.pending=false;}
    if(current===data&&tab==='anomalies'&&!controller.signal.aborted)draw();
  }
  function historyContent(){
    const h=data.history, rows=h.rows;
    return `<div class="manage-intro"><div><h3>${t('历史保留','Retained history')}</h3>
      <p>${t('成功扫描后，为已消失的日志保留每日汇总。仅在这里显示，不计入当前账单。同路径日志恢复后自动替换归档。','Keep daily totals when a successful scan finds a log missing. Shown here only, excluded from current bills. Restoring the same file path retires the archive.')}</p></div>
      <label class="retention-toggle"><input type="checkbox" id="retainHistory" ${h.enabled?'checked':''}>${t('自动保留','Retain history')}</label></div>
      <div class="history-bar"><span>${t('归档共','Archived')} <b>${num(h.all_records)}</b> ${t('条记录 · 关闭后保留已有汇总','records · Turning off preserves saved totals')}</span>
      ${h.all_records?button('history-clear',t('清除全部归档','Clear archive')):''}</div>`+
      (rows.length?pagedTable('history',[t('日期 / 工具','Day / tool'),t('调用','Calls'),'Token',t('实付','Actual'),t('估算','Estimated'),t('未定价','Unpriced')],rows,[1,2,3,4,5],r=>`<tr><td>${esc(r.day)}<small>${esc(r.tool)}</small></td>
      <td class="num">${num(r.requests)}</td><td class="num">${num(r.tokens)}</td><td class="num">${money(r.actual)}</td><td class="num">${money(r.estimated)}</td><td class="num">${num(r.unpriced)}</td></tr>`):
      empty(t('所选日期没有归档。仅保留开启后发现消失的日志，不保存对话或路径原文。','No archived totals in this range. Only logs lost after enabling are covered. No raw paths or messages are saved.')));
  }

  function internalContent() {
    const d = data.internal;
    const total = Number(d.records || 0);
    const limit = Math.max(1, Number(d.limit || internalLimit));
    const offset = Math.max(0, Number(d.offset || 0));
    const pages = Math.max(1, Math.ceil(total / limit));
    const cur = Math.min(pages, Math.floor(offset / limit) + 1);
    const rows = d.recent || [];
    return `<div class="manage-intro"><div><h3>${t('本应用 AI 消费','This app’s AI usage')}</h3><p>${t('包含优化、测试及额外请求。只保存用量和运行元信息，不保存提示词、回答或密钥。上游未返回usage时标为未知。','Includes optimization, tests and additional requests. Stores usage and runtime metadata only, never prompts, responses or keys. Missing provider usage remains unknown.')}</p></div></div><div class="manage-stats"><article><span>${t('请求记录','Request records')}</span><b>${num(d.records)}</b></article><article><span>${t('费用 / Token','Cost / tokens')}</span><b>${money(d.cost)}</b><small>${num(d.tokens)} ${t('已知 Token','known tokens')} · ${num(d.usage_unknown)} ${t('条用量未知','usage unknown')}</small><small>${t('实付','Actual')} ${money(d.actual)} · ${t('估算','Estimated')} ${money(d.estimated)} · ${num(d.unknown)} ${t('条未计价','unpriced')}</small></article><article><span>${t('失败 / 取消 / 未计价','Failed / cancelled / unpriced')}</span><b>${num(d.failures)} / ${num(d.cancelled)} / ${num(d.unknown)}</b></article></div>` +
      `<p class="manage-note">${t('上方卡片汇总所选时间范围内的全部请求；下方表格按页展示。','The cards total every request in the selected range; the table shows one page.')}</p>` +
      (rows.length ? table([t('时间','Time'),t('模型','Model'),t('用途 / 状态','Purpose / status'),'Token',t('费用','Cost'),t('耗时','Duration')],rows.map(r=>`<tr><td>${time(r.ts)}</td><td>${esc(r.model)}</td><td>${esc(({primary:t('主请求','Primary'),planner:t('查询规划','Query planning')})[r.purpose]||r.purpose||'—')}<small>${esc(r.operation || '—')} · ${esc(({completed:t('完成','Completed'),failed:t('失败','Failed'),cancelled:t('已取消','Cancelled')})[r.status]||r.status||'—')}</small></td><td class="num">${r.usage_known===false?t('用量未知','Usage unknown'):num(r.tokens)}</td><td class="num">${r.cost_kind === 'unknown' ? t('未计价','Unpriced') : money(r.cost)}<small>${r.usage_known===false?t('服务商未返回用量','Provider usage unavailable'):costLabel(r.cost_kind)}</small></td><td class="num">${r.duration_ms == null ? '—' : num(Math.round(r.duration_ms))+' ms'}</td></tr>`), [3,4,5]) : empty(t('尚无本应用的 AI 请求。使用优化或模型测试后会显示在这里。','No AI calls from this app yet. Optimization and model tests will appear here.'))) +
      pagerHTML('internal', total, cur, limit, rows.length);
  }

  function draw() {
    const root = $('#manageRoot');
    if (!root || !data) return;
    root.dataset.noTranslate='';
    const tabs = [['projects','项目归属','Projects'],['anomalies','成本异常','Cost changes'],['bills','账单对账','Reconcile'],['history','历史保留','History'],['quality','数据质量','Quality'],['prices','价格版本','Rates'],['internal','应用用量','App usage']];
    const s = data.summary;
    const unknownCount = basis === 'repriced_cost' ? s.repriced_unknown_records : basis === 'historical_cost' ? s.historical_unknown_records : s.unknown_records;
    root.innerHTML = `<div class="manage-stats"><article><span>${t('成本视图','Cost view')+' ('+(window.TLMoney?.currency()||'USD')+')'}</span><b>${money(s[basis])}</b><select id="manageBasis" class="input sm" aria-label="${t('计价方式','Pricing basis')}">${[['total_cost','采集时保存金额','Saved cost'],['historical_cost','按调用日价格估算','Prices at call date'],['repriced_cost','按现价估算','Current prices']].map(r=>`<option value="${r[0]}" ${basis===r[0]?'selected':''}>${t(r[1],r[2])}</option>`).join('')}</select><small>${num(unknownCount)} ${t("\u6761\u672a\u5b9a\u4ef7", "unpriced records in this view")}</small></article><article><span>${t('所选口径：实付 / 估算','Selected basis: actual / estimated')}</span><b>${money(s.actual)} / ${money(basis==='total_cost'?s.estimated:Math.max(0,s[basis]-s.actual))}</b><small>${t('实付不参与重估','Actual charges are never repriced')}</small></article><article><span>${t('采集时金额覆盖率（Token）','Saved-cost coverage (tokens)')}</span><b>${(s.pricing_coverage*100).toFixed(1)}%</b><small>${num(s.unknown_records)} ${t('条未知','unknown records')} · ${num(s.free_records)} ${t('条免费','free records')}</small></article></div><nav class="manage-tabs" aria-label="${t('成本管理功能','Cost management sections')}">${tabs.map(r=>`<button class="${tab===r[0]?'active':''}" data-tab="${r[0]}" aria-pressed="${tab===r[0]}">${t(r[1],r[2])}</button>`).join('')}</nav><div class="card manage-body"><div id="manageStatus" role="status" aria-live="polite"></div>${({projects:projectContent,quality:qualityContent,prices:pricesContent,bills:reconciliationContent,anomalies:anomaliesContent,history:historyContent,internal:internalContent}[tab])()}</div>`;
    root.querySelectorAll('form').forEach(f=>f.onsubmit=e=>e.preventDefault());
    root.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab; draw();contextChanged?.();});
    bindPagination(root);
    $('#manageBasis').onchange=(e)=>{basis=e.target.value; draw();contextChanged?.();};
    if(tab==='anomalies')loadAnalysis();
    if(tab==='history'){
      $('#retainHistory').onchange=async e=>{
        const control=e.target, enabled=control.checked;control.disabled=true;
        try{
          await api('/api/config',{method:'POST',body:{retain_history:enabled}});
          data.history.enabled=enabled;
          toast(enabled?t('将在下次成功扫描时保留历史','Retention starts with the next successful scan'):t('已暂停自动保留','Retention paused'),'ok');
        }catch(error){control.checked=!enabled;toast(error.message,'err');}
        finally{control.disabled=false;}
      };
    }
    if(tab==='bills'){
      const csv=$('#manageBillCSV'),name=$('#manageBillName');
      csv.value=billDraft.csv; name.value=billDraft.name;
      csv.oninput=name.oninput=()=>{
        billTicket++;
        billDraft={csv:csv.value,name:name.value};preview=null;
        $('#managePreview').replaceChildren();
      };
      $('#manageBillFile').onchange=async e=>{
        const file=e.target.files[0]; if(!file)return;
        if(file.size>2_000_000)return toast(t('文件超过 2 MB','File exceeds 2 MB'),'err');
        const ticket=++billTicket;
        try{
          const text=await file.text();
          if(!csv.isConnected||ticket!==billTicket)return;
          csv.value=text; name.value=file.name;csv.oninput();
        }catch(error){toast(error.message,'err');}
      };
    }
    bindActions(root);
    if(window.TLResponsive)window.TLResponsive.apply(root);
    if (window.TLMotion) window.TLMotion.animate(root);
    if (internalScrollPending) {
      internalScrollPending=false;
      if (tab==='internal') root.querySelector('.manage-body .table-wrap')?.scrollIntoView({block:'start',behavior:'instant'});
    }
  }

  function download(text, name) {
    if(window.TLNative){window.TLNative.save(name,text).catch(error=>{if(toast)toast(error.message,'err');});return;}
    const href=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a'); a.href=href; a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(href),1000);
  }
  function bindActions(root) {
    root.querySelectorAll('[data-action]').forEach(b=>b.onclick=async()=>{
      const action=b.dataset.action, index=Number(b.dataset.index);
      b.disabled=true;
      try {
        if(action==='edit-project'){openProjectEditor(index); return;}
        if(action==='dimension'){dimension=dimensions[index];draw();return;}
        if(action==='analysis-retry'){data.analysisError=false;draw();return;}
        if(action==='project-mode'){
          projectMode=projectModes[index];if(tableStates.projects)tableStates.projects.page=1;
          draw();return;
        }
        if(action==='history-clear'){
          if(!await confirmAction(t('永久清除所有日期的历史汇总？当前流水和原始日志会保留。','Clear retained summaries for all dates? Current records and source logs will stay intact.')))return;
          await act({action:'history_clear',confirm:true});
        } else if(action==='project-records'){drill({project:data.projects[index].id,range,cost_basis:'total_cost'}); return;}
        else if(action==='unknown-records'){drill({model:data.quality.unknown_models[index].model,range}); return;}
        else if(action==='fill-model-price'){openPrices?.({model:data.quality.unknown_models[index].model,range,cost_basis:basis}); return;}
        else if(action==='save-price'){
          await act({action:'price_save',model:field('#managePriceModel'),effective_from:field('#managePriceDate'),source:field('#managePriceSource'),prices:[0,1,2,3].map(i=>Number(field('#managePrice'+i)))});
        } else if(action==='delete-price'){
          if(!await confirmAction(t('删除该价格版本？原始用量不受影响。','Delete this price version? Original usage is retained.'))) return;
          await act({action:'price_delete',id:data.prices[index].id});
        } else if(action==='bill-preview'||action==='bill-import'){
          const ticket=++billTicket;
          const report=await act({action:action==='bill-preview'?'reconcile_preview':'reconcile_import',csv:field('#manageBillCSV'),name:field('#manageBillName')});
          if(ticket!==billTicket)return;
          preview=report;
          if(tab!=='bills')return;
          if(tableStates['bill-preview'])tableStates['bill-preview'].page=1;
          $('#managePreview').innerHTML=previewHTML(preview); bindActions($('#managePreview')); bindPagination($('#managePreview'));
          if(window.TLResponsive)window.TLResponsive.apply($('#managePreview'));
          if (window.TLMotion) window.TLMotion.animate($('#managePreview'));
          if(action==='bill-preview')$('#managePreview').scrollIntoView({block:'center'});
          if(action==='bill-import'){
            toast(preview.duplicate?t('已打开之前保存的同一份账单','Opened the matching saved report'):t('对账已保存','Reconciliation saved'),'ok');
            await refresh();
          }
          return;
        } else if(action==='bill-template'){download('date,model,cost_usd,tool,project\n','tokenlens-bill-template.csv');return;}
        else if(action==='open-bill'){
          const ticket=++billTicket;
          const report=await act({action:'reconcile_detail',id:data.reconciliations[index].id});
          if(ticket!==billTicket||tab!=='bills')return;
          preview=report;
          if(tableStates['bill-preview'])tableStates['bill-preview'].page=1;
          draw();$('#managePreview').scrollIntoView({block:'start'});return;
        }
        else if(action==='delete-bill'){
          if(!await confirmAction(t('删除这份对账记录？','Delete this reconciliation?'))) return;
          const id=data.reconciliations[index].id;
          await act({action:'reconcile_delete',id});
          if(preview?.id===id)preview=null;
        } else if(action==='bill-records'){const r=preview.rows[index];drill({tool:r.tool,model:r.model,date:r.date,project_paths:r.project_paths?.length?r.project_paths:'',range:r.date+'~'+r.date,cost_basis:'total_cost'});return;}
        else if(action==='anomaly-records'||action==='previous-records'){const r=data.anomalies[index];drill({[r.kind]:r[r.kind],range:action==='previous-records'?r.previous_range:r.range,cost_basis:'total_cost'});return;}
        toast(t('已保存','Saved'),'ok'); await refresh();
      } catch(err){toast(err.message || String(err),'err'); const status=$('#manageEditorStatus') || $('#manageStatus');if(status)status.textContent=err.message || String(err);}
      finally{b.disabled=false;}
    });
  }

  async function render(selectedRange, isEnglish) {
    if (selectedRange !== range) {internalOffset = 0; Object.values(tableStates).forEach(state=>state.page=1);}
    range=selectedRange; english=!!isEnglish;window.TLMoney?.configure({language:english?'en-US':'zh-CN'});
    const id=++request, root=$('#manageRoot'); if(!root)return;
    root.setAttribute('aria-busy','true');
    if(!data)root.innerHTML=empty(t('正在读取本地成本数据…','Loading local cost data…'));
    renderController?.abort();analysisController?.abort();
    renderController=new AbortController();
    try{const response=await api('/api/manage?defer_analysis=1&range='+encodeURIComponent(range)+'&internal_offset='+encodeURIComponent(internalOffset)+'&internal_limit='+internalLimit,{signal:renderController.signal});if(id!==request)return;data=response;internalOffset=Number(data.internal?.offset || 0);draw();}
    catch(err){if(id!==request)return;root.innerHTML=`<div class="card"><p role="alert">${esc(err.message)}</p>${button('retry',t('重试','Retry'))}</div>`;root.querySelector('button').onclick=refresh;}
    finally{if(id===request)root.removeAttribute('aria-busy');}
  }
  window.TLManage={init(deps){ownersChanged=deps.ownersChanged;confirmAction=deps.confirm;api=deps.api;toast=deps.toast;drill=deps.drill;pricesChanged=deps.pricesChanged;openPrices=deps.priceLookup||deps.openPrices;contextChanged=deps.contextChanged;},render,
    setContext(value={}){if(['total_cost','historical_cost','repriced_cost'].includes(value.cost_basis))basis=value.cost_basis;if(value.tab&&['projects','quality','prices','bills','anomalies','history','internal'].includes(value.tab))tab=value.tab;if(value.internal_offset!=null)internalOffset=Math.max(0,Number(value.internal_offset)||0);},
    projectName(id){return data?.projects?.find(p=>p.id===id)?.name;},
    getContext(){return {cost_basis:basis,tab,internal_offset:internalOffset,internal_limit:internalLimit};},
    getNavigationState(){return {tab,basis,range,internalOffset,internalLimit,tables:Object.fromEntries(Object.entries(tableStates).map(([key,value])=>[key,{...value}]))};},
    restoreNavigationState(value){if(!value)return;if(['projects','quality','prices','bills','anomalies','history','internal'].includes(value.tab))tab=value.tab;if(['total_cost','historical_cost','repriced_cost'].includes(value.basis))basis=value.basis;if(typeof value.range==='string')range=value.range;internalOffset=Math.max(0,Number(value.internalOffset)||0);if(pageSizes.includes(value.internalLimit))internalLimit=value.internalLimit;for(const [key,state] of Object.entries(value.tables||{})){if(pageSizes.includes(state.size))tableStates[key]={page:Math.max(1,Number(state.page)||1),size:state.size};}},
    selectTab(value,force=false){
      if (!['projects','quality','prices','bills','anomalies','history','internal'].includes(value)) return;
      tab=value;
      if (data && (force||document.querySelector('.view.active[data-view="manage"]'))) draw();
    }};
})();
