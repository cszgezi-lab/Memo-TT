import { readViewState } from '../src/product-view-scheduling.js';
import { esc,field,button } from '../src/product-settings-ui.js';
import { recordDescription } from '../src/product-memory.js';
import { moduleBinding } from '../src/product-custom-modules.js';
import { makeId } from '../src/utils.js';

export function customModulesHTML(){return `<details class="memo-card memo-custom" data-custom-modules open><summary>DIY 固定字段与扩展模块 <span data-module-count>0</span></summary>
  <p class="memo-help">自由添加固定字段（同一次日常总结顺带生成，不额外多调接口）。可设定归属（人物/全局）、更新方式（覆盖式 / 演进式 A→B→C / 追加式）与召回方式（在场常驻 / 检索触发）。区块全局共用，内容按聊天保存。</p>
  <div class="memo-actions">${button('new-module','新增 DIY 区块',true)}</div><div data-module-list></div>
  <section class="memo-card" data-module-editor hidden><h4>DIY 区块设置</h4>
    ${field('区块名称','<input data-module-name maxlength="80" placeholder="例如：功法与底牌 / 阵营声望">')}
    <div class="memo-grid">
      ${field('归属范围','<select data-module-scope><option value="character">按人物归属</option><option value="global">全局世界状态</option></select>')}
      ${field('默认更新方式','<select data-module-update-mode><option value="overwrite">覆盖式（只保留最新）</option><option value="evolve">演进式（A → B → C 脉络）</option><option value="append">追加式（保留近期条目）</option></select>')}
    </div>
    <div class="memo-grid">
      ${field('记录对象（按人物归属时可留空表示任意出场人物）','<input data-module-subject maxlength="120" placeholder="例如：主角名，或留空自动对应出场人物">')}
      ${field('召回方式','<select data-module-recall-mode><option value="always">在场 / 提及常驻注入</option><option value="search">仅关键词/概念检索触发</option></select>')}
    </div>
    ${field('数据来源','<select data-module-mode><option value="summary">随日常总结自动记录（单次同批生成）</option><option value="manual">手动记录</option><option value="mvu">MVU 变量（只读）</option></select>')}
    ${field('记录说明（告诉总结模型何时更新）','<textarea data-module-description rows="3" maxlength="1600" placeholder="例如：记录角色新学会或突破的核心功法与招式"></textarea>')}
    ${field('启用区块','<input data-module-enabled type="checkbox" checked>')}${field('参与记忆召回','<input data-module-inject type="checkbox" checked>')}
    <div data-module-fields></div>${button('add-module-field','添加字段')}
    <div class="memo-actions">${button('save-module','保存区块',true)}${button('cancel-module','取消')}</div>
  </section>
  <section class="memo-card" data-module-record-editor hidden><h4>填写记录</h4><p data-module-record-label></p>${field('内容','<textarea data-module-value rows="3"></textarea>')}<div class="memo-actions">${button('save-module-value','保存记录',true)}${button('cancel-module-value','取消')}</div></section>
</details>`;}

export function moduleProposalHTML(p){return `<p><strong>${esc(p.module.name)}</strong> · ${p.module.archived?'删除（可恢复）':p.before?'修改区块':'新增区块'}</p><p>${esc(({manual:'手动记录',summary:'随总结记录',mvu:'MVU 只读'})[p.module.mode])} · ${esc(p.module.subject||'未指定对象')}</p><p>${esc(p.module.description)}</p>${p.module.fields.map(f=>`<p>${esc(f.label)} · ${esc(({text:'文字',number:'数值',boolean:'开关'})[f.type])}${f.path?`<br>MVU：${esc(f.path.join(' → '))}`:''}</p>`).join('')}<p>参与召回：${p.module.inject?'是':'否'}；启用：${p.module.enabled?'是':'否'}。${p.before?'修改前：'+esc(JSON.stringify(p.before)):''}</p>`;}

export function mountCustomModules({panel,app,run,host,onAssistant,download}){
  const $=s=>panel.querySelector?.(s),root=$('[data-custom-modules]');
  if(!root)return {paint(){}};
  let editing=null,recordEdit=null,fieldDefs=[],lastList='';
  const action=(name,fn)=>$(`[data-action="${name}"]`)?.addEventListener('click',()=>run(fn,{name:`custom-${name}`}));
  function fields(){
    const mode=$('[data-module-mode]').value,paths=readViewState(app).mvuPaths??[];
    $('[data-module-fields]').innerHTML=fieldDefs.map((f,i)=>`<div class="memo-card" data-field-row="${i}">${field('字段名称',`<input data-field-label value="${esc(f.label)}" maxlength="80" placeholder="例如：核心功法">`)}${field('字段类型',`<select data-field-type>${[['text','文字'],['number','数值'],['boolean','开关']].map(([v,l])=>`<option value="${v}" ${f.type===v?'selected':''}>${l}</option>`).join('')}</select>`)}${mode!=='mvu'?field('更新方式',`<select data-field-update-mode>${[['','跟随区块默认'],['overwrite','覆盖式'],['evolve','演进式（A→B→C）'],['append','追加式']].map(([v,l])=>`<option value="${v}" ${(f.updateMode??'')===v?'selected':''}>${l}</option>`).join('')}</select>`):''}${mode==='mvu'?field('MVU 变量',`<select data-field-path><option value="">先读取变量，然后选择</option>${[...(f.path&&!paths.some(p=>JSON.stringify(p.path)===JSON.stringify(f.path))?[{path:f.path}]:[]),...paths].map(p=>`<option value="${esc(JSON.stringify(p.path))}" ${JSON.stringify(f.path)===JSON.stringify(p.path)?'selected':''}>${esc(p.path.join(' → '))}</option>`).join('')}</select>`):''}<button type="button" data-remove-field="${i}">移除字段</button></div>`).join('');
    for(const b of root.querySelectorAll('[data-remove-field]'))b.addEventListener('click',()=>{captureFields();fieldDefs.splice(Number(b.dataset.removeField),1);fields();});
  }
  function captureFields(){for(const row of root.querySelectorAll('[data-field-row]')){const f=fieldDefs[Number(row.dataset.fieldRow)];f.label=row.querySelector('[data-field-label]').value;f.type=row.querySelector('[data-field-type]').value;const um=row.querySelector('[data-field-update-mode]')?.value;if(um)f.updateMode=um;else delete f.updateMode;const path=row.querySelector('[data-field-path]');if(path)f.path=path.value?JSON.parse(path.value):[];}}
  function edit(m=null){editing=m;fieldDefs=structuredClone(m?.fields??[{id:'value',label:'核心字段',type:'text'}]);for(const [key,value]of Object.entries({name:m?.name??'',subject:m?.subject??'',description:m?.description??'',mode:m?.mode??'summary',scope:m?.scope??'character','update-mode':m?.updateMode??'overwrite','recall-mode':m?.recallMode??(m?.inject?'always':'search')})){const el=$(`[data-module-${key}]`);if(el)el.value=value;}$('[data-module-enabled]').checked=m?.enabled??true;$('[data-module-inject]').checked=m?.inject??true;$('[data-module-mode]').disabled=Boolean(m);fields();$('[data-module-editor]').hidden=false;root.open=true;$('[data-module-editor]').scrollIntoView?.({block:'nearest'});}
  action('new-module',()=>edit());action('cancel-module',()=>{$('[data-module-editor]').hidden=true;editing=null;});
  action('module-assistant',()=>onAssistant('我想新增一个记忆区块，请先问我要记录什么、从哪里读取。'));
  action('add-module-field',()=>{captureFields();if(fieldDefs.length>=16)throw new Error('每个区块最多 16 个字段');fieldDefs.push({id:makeId('field'),label:'',type:'text'});fields();});
  $('[data-module-mode]')?.addEventListener('change',()=>{captureFields();fields();});
  action('read-mvu',async()=>{captureFields();const result=await app.inspectMvu();await app.syncModules();fields();if(result.status!=='ready')throw new Error('尚未读取到 MVU 变量，请确认当前角色卡已初始化变量框架');});
  action('save-module',async()=>{captureFields();await app.saveModule({id:editing?.id??makeId('module'),name:$('[data-module-name]').value,subject:$('[data-module-subject]').value,description:$('[data-module-description]').value,mode:$('[data-module-mode]').value,scope:$('[data-module-scope]')?.value??'character',updateMode:$('[data-module-update-mode]')?.value??'overwrite',recallMode:$('[data-module-recall-mode]')?.value??'always',fields:fieldDefs,enabled:$('[data-module-enabled]').checked,inject:$('[data-module-inject]').checked,archived:false},{expected:editing});$('[data-module-editor]').hidden=true;editing=null;});
  action('save-module-value',async()=>{const raw=$('[data-module-value]').value;let value=raw;if(recordEdit.field.type==='number'){if(!raw.trim())throw new Error('数值不能为空');value=Number(raw);}if(recordEdit.field.type==='boolean'){if(!['true','false'].includes(raw.trim()))throw new Error('开关填写 true 或 false');value=raw.trim()==='true';}if(recordEdit.card)await app.editModuleRecord(recordEdit.card.id,value);else await app.rememberModule(recordEdit.module.id,recordEdit.field.id,value);$('[data-module-record-editor]').hidden=true;});
  action('cancel-module-value',()=>{$('[data-module-record-editor]').hidden=true;});
  action('export-modules',()=>download(app.exportModules(),'拾忆-扩展区块.json'));
  action('import-modules',async()=>{const file=$('[data-module-import]').files?.[0];if(!file)throw new Error('请选择区块定义 JSON');if(file.size>1024*1024)throw new Error('区块定义文件上限 1 MB');await app.importModules(JSON.parse(await file.text()));});
  function record(m,field,card=null){recordEdit={module:m,field,card};$('[data-module-record-label]').textContent=`${m.name} · ${field.label}`;$('[data-module-value]').value=card?String(card.to??card.value??card.newValue):'';$('[data-module-record-editor]').hidden=false;$('[data-module-record-editor]').scrollIntoView({block:'nearest'});}
  function paint(s){
    const modules=s.modules??[];$('[data-module-count]').textContent=String(modules.filter(m=>!m.archived).length);
    const signature=JSON.stringify([modules.map(m=>[m.id,m.name,m.enabled,m.inject,m.archived,m.scope,m.updateMode,m.recallMode,m.fields?.length]),s.cardRevision??0,s.moduleSnapshots?.length??0,s.stale]);if(signature===lastList)return;lastList=signature;
    const expanded=new Set([...root.querySelectorAll('details[data-module-id][open]')].map(e=>e.dataset.moduleId));
    const umLabels={overwrite:'覆盖式',evolve:'演进式',append:'追加式'};
    $('[data-module-list]').innerHTML=modules.filter(m=>!m.archived).map(m=>{
      const cards=s.cards.filter(c=>c.customModuleId===m.id),history=(s.moduleSnapshots??[]).filter(r=>r.moduleId===m.id&&r.definition===moduleBinding(m));
      const metaBadges=`${m.scope==='global'?'全局':'按人物'} · ${umLabels[m.updateMode??'overwrite']??'覆盖式'} · ${m.recallMode==='search'?'检索触发':'在场常驻'}`;
      return `<details class="memo-card" data-module-id="${esc(m.id)}" ${expanded.has(m.id)?'open':''}><summary>${esc(m.name)} · ${cards.length} 条${m.enabled?'':' · 已停用'}</summary><p class="memo-help">${esc(m.description)} · ${m.mode==='mvu'?'MVU 只读':m.mode==='summary'?'随总结记录':'手动记录'} · ${metaBadges}${m.inject?' · 参与召回':''}</p><div class="memo-actions"><button type="button" data-edit-module="${esc(m.id)}">编辑区块</button><button type="button" data-archive-module="${esc(m.id)}">删除区块</button></div>${cards.map(c=>`<div class="memo-card"><p>${esc(recordDescription(c))}</p>${!c.readonly?`<button type="button" data-edit-module-record="${esc(c.id)}">修改</button> <button type="button" data-delete-module-record="${esc(c.id)}">删除记录</button>`:''}</div>`).join('')||'<p class="memo-help">暂无记录。随总结或手动填入后自动按所选更新方式维护。</p>'}${m.mode!=='mvu'?m.fields.map(f=>`<button type="button" data-add-module-record="${esc(m.id)}" data-module-field="${esc(f.id)}">新增${esc(f.label)}</button>`).join(''):`<details><summary>变量历史 · ${history.length} 楼</summary>${history.slice(-100).reverse().map(r=>`<p>#${r.floor} · ${m.fields.map(f=>`${esc(f.label)}：${Object.hasOwn(r.values,f.id)?esc(String(r.values[f.id])):'未读取到'}${r.changes?.[f.id]?`（${esc(r.changes[f.id].from)} → ${esc(r.changes[f.id].to)}）`:''}`).join('；')}</p>`).join('')}${history.length>100?'<p>显示最近 100 楼，其余保留在聊天备份中。</p>':''}</details>`}</details>`;
    }).join('')||'<p class="memo-help">还没有 DIY 固定字段。点击上方“新增 DIY 区块”即可自定义长期追踪字段。</p>';
    const bind=(selector,fn)=>{for(const b of root.querySelectorAll(selector))b.addEventListener('click',()=>run(()=>fn(b)));};
    bind('[data-edit-module]',b=>edit(modules.find(m=>m.id===b.dataset.editModule)));
    bind('[data-archive-module]',async b=>{if(await host.confirm?.('删除这个区块？可以恢复，已有记录和原 MVU 数据不会被删除。'))await app.archiveModule(b.dataset.archiveModule);});
    bind('[data-restore-module]',b=>app.archiveModule(b.dataset.restoreModule,false));
    bind('[data-add-module-record]',b=>{const m=modules.find(m=>m.id===b.dataset.addModuleRecord);record(m,m.fields.find(f=>f.id===b.dataset.moduleField));});
    bind('[data-edit-module-record]',b=>{const c=s.cards.find(c=>c.id===b.dataset.editModuleRecord),m=modules.find(m=>m.id===c.customModuleId);record(m,m.fields.find(f=>f.id===c.fieldId),c);});
    bind('[data-delete-module-record]',async b=>{if(await host.confirm?.('删除这条记录？可从记录页回收站恢复。'))await app.deleteRecord(b.dataset.deleteModuleRecord);});
  }
  return {paint};
}
