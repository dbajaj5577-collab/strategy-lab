'use strict';
(() => {
  const $=id=>document.getElementById(id), KEY='strategy-lab-trades-v1';
  const names={bitcoin:'Bitcoin',ethereum:'Ethereum'}, symbols={bitcoin:'BTC',ethereum:'ETH'};
  const make=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const usd=n=>'$'+Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  const number=n=>Number(n).toLocaleString('en-US',{maximumFractionDigits:8});
  let coin=document.querySelector('[data-coin][aria-pressed="true"]')?.dataset.coin||'bitcoin';
  let plan=null,revision=0,calculating=null,records=[],storageError='',originalRaw=null;
  const quotes=new Map();
  function validPlan(p){
    return p&&Object.hasOwn(names,p.coin)&&['long','short'].includes(p.direction)
      && ['account_usd','risk_percent','entry','stop','reward_risk','target','quantity','planned_loss_usd','planned_profit_usd','notional_usd','risk_budget_usd','net_reward_risk'].every(k=>Number.isFinite(p[k])&&p[k]>0)
      &&p.risk_percent<=100&&Number.isFinite(p.fee_percent)&&p.fee_percent>=0&&p.fee_percent<=5
      &&(p.direction==='long'?p.stop<p.entry&&p.target>p.entry:p.stop>p.entry&&p.target<p.entry)
      &&typeof p.timeframe==='string'&&typeof p.strategy_version==='string'&&p.strategy_version.length<80;
  }
  function readJournal(raw){
    if(!raw)return [];
    const value=JSON.parse(raw);
    if(value.version!==1||!Array.isArray(value.records)||value.records.length>500)throw Error('Invalid journal format.');
    const ids=new Set(),activeCoins=new Set();
    for(const r of value.records){
      if(!r||typeof r.id!=='string'||ids.has(r.id)||!validPlan(r.plan)||!['paper','manual'].includes(r.mode)||!['active','closed'].includes(r.status)||!Number.isFinite(Date.parse(r.opened_at)))throw Error('Invalid trade record.');
      ids.add(r.id);
      if(r.status==='active'){if(activeCoins.has(r.plan.coin))throw Error('Duplicate active trade.');activeCoins.add(r.plan.coin);}
      else if(!Number.isFinite(r.exit)||r.exit<=0||!Number.isFinite(Date.parse(r.closed_at)))throw Error('Invalid close record.');
    }
    return value.records;
  }
  try{originalRaw=localStorage.getItem(KEY);records=readJournal(originalRaw);}
  catch{storageError='Journal storage is unavailable or unreadable. Tracking is disabled to protect existing records. You can still calculate plans; download the journal for recovery.';}
  function persist(next){
    if(storageError)return false;
    try{if(localStorage.getItem(KEY)!==originalRaw){storageError='Journal changed in another tab. Reload before editing to avoid overwriting records.';$('trade-storage-status').textContent=storageError;$('track-plan').disabled=true;return false;}const raw=JSON.stringify({version:1,records:next});localStorage.setItem(KEY,raw);records=next;originalRaw=raw;return true;}
    catch{$('trade-storage-status').textContent='Could not save. No trade was changed. Browser storage may be full or unavailable.';return false;}
  }
  function values(p){
    const dl=make('dl',undefined,'plan-values');
    for(const [label,value] of [['Direction',p.direction.toUpperCase()],['Entry',usd(p.entry)],['Stop',usd(p.stop)],['Target',usd(p.target)],['Quantity',number(p.quantity)+' '+symbols[p.coin]],['Notional',usd(p.notional_usd)],['Risk budget',usd(p.risk_budget_usd)],['Loss at stop (estimated)',usd(p.planned_loss_usd)],['Gain at target (estimated)',usd(p.planned_profit_usd)],['Net reward-to-risk',p.net_reward_risk.toFixed(2)+':1']])dl.append(make('dt',label),make('dd',value));
    return dl;
  }
  function invalidate(){revision++;plan=null;calculating?.abort();$('track-plan').disabled=true;$('plan-result').replaceChildren();$('plan-status').textContent='';}
  $('trade-plan-form').addEventListener('input',invalidate);
  $('trade-plan-form').addEventListener('change',invalidate);
  $('use-entry').onclick=()=>{
    const q=quotes.get(coin);
    if(!q||Date.now()/1000-q.last_updated_at>15){$('plan-status').textContent='No fresh quote is available. Enter an entry price manually.';return;}
    invalidate();$('plan-entry').value=q.price_usd;$('plan-status').textContent='Entry copied from the latest quote. It will not change automatically.';
  };
  $('trade-plan-form').onsubmit=async event=>{
    event.preventDefault();invalidate();const ticket=revision,id=coin;
    const payload={coin:id,direction:$('plan-direction').value,account_usd:Number($('plan-account').value),risk_percent:Number($('plan-risk').value),entry:Number($('plan-entry').value),stop:Number($('plan-stop').value),reward_risk:Number($('plan-ratio').value),fee_percent:Number($('plan-fee').value)};
    const controller=new AbortController();calculating=controller;const timeout=setTimeout(()=>controller.abort(),90000);$('plan-status').textContent='Calculating…';
    try{
      const base=(window.STRATEGY_LAB_CONFIG?.apiBaseUrl||'').replace(/\/+$/,'');
      const response=await fetch(base+'/api/trade-plan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:controller.signal});
      const data=await response.json();if(ticket!==revision||id!==coin)return;
      if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'Check all amounts, direction and stop price.');
      if(!validPlan(data))throw Error('Calculator returned an invalid plan.');
      plan=data;$('plan-result').replaceChildren(values(data));
      $('plan-status').textContent=(data.capital_capped?'Position reduced to keep notional within account value. ':'')+'Calculated from your inputs; this is not a trade recommendation.';
      $('track-plan').disabled=!!storageError||records.some(r=>r.status==='active'&&r.plan.coin===coin)||records.length>=500;
      if(records.some(r=>r.status==='active'&&r.plan.coin===coin))$('plan-status').textContent+=' Close the existing '+names[coin]+' record before tracking another.';
    }catch(error){if(ticket===revision)$('plan-status').textContent=error.name==='AbortError'?'Request cancelled or timed out. Please retry.':error.message;}
    finally{clearTimeout(timeout);if(calculating===controller)calculating=null;}
  };
  $('track-plan').onclick=()=>{
    if(!plan||storageError||plan.coin!==coin||records.length>=500||records.some(r=>r.status==='active'&&r.plan.coin===coin))return;
    const record={id:crypto.randomUUID(),plan:JSON.parse(JSON.stringify(plan)),mode:$('plan-mode').value,status:'active',opened_at:new Date().toISOString()};
    if(persist([...records,record])){$('track-plan').disabled=true;$('plan-status').textContent='Record saved. No broker order was placed. Entry, stop, target and plan version are now fixed for this record.';render();}
  };
  function pnl(r,exit){const p=r.plan,f=p.fee_percent/100;return p.quantity*((p.direction==='long'?exit-p.entry:p.entry-exit)-f*(p.entry+exit));}
  function card(r){
    const article=make('article',undefined,'trade-record'),p=r.plan;
    article.append(make('h3',names[p.coin]+' · '+p.direction.toUpperCase()+' · '+(r.mode==='paper'?'Paper':'Manual external')));
    article.append(make('p','Recorded '+new Date(r.opened_at).toLocaleString()+' · '+p.strategy_version+' · '+p.timeframe,'muted'));
    article.append(values(p));
    if(r.status==='active'){
      const mark=make('p');mark.dataset.markId=r.id;article.append(mark);
      const form=make('form',undefined,'trade-close'),label=make('label','Exit price (USD)','field'),input=make('input');input.className='input';input.type='number';input.min='0.01';input.step='any';input.required=true;input.setAttribute('aria-label',names[p.coin]+' exit price');label.append(input);
      const button=make('button','Close record','btn');button.type='submit';form.append(label,button);
      const status=make('p',undefined,'trade-alert');status.setAttribute('role','status');article.append(form,status);
      form.onsubmit=event=>{event.preventDefault();const exit=Number(input.value);if(!Number.isFinite(exit)||exit<.01){status.textContent='Enter a valid positive exit price.';return;}
        const next=records.map(item=>item.id===r.id?{...item,status:'closed',exit,closed_at:new Date().toISOString()}:item);
        if(persist(next)){render();$('plan-status').textContent='Record closed at your entered price. No broker order was sent.';if(plan?.coin===coin)$('track-plan').disabled=false;}
      };
    }else{
      const value=pnl(r,r.exit);article.append(make('p','Exit '+usd(r.exit)+' · Modelled net P&L '+usd(value)+' · '+(value/p.planned_loss_usd).toFixed(2)+' R',value>=0?'passed':'trade-alert'),make('p','Closed '+new Date(r.closed_at).toLocaleString()+' · based on your manually entered exit and fee estimate.','muted'));
    }
    return article;
  }
  function updateMarks(){
    for(const n of document.querySelectorAll('[data-mark-id]')){
      const r=records.find(t=>t.id===n.dataset.markId);if(!r)continue;const q=quotes.get(r.plan.coin);
      if(!q||Date.now()/1000-q.last_updated_at>15){n.textContent='Fresh quote unavailable. Select this coin to update estimated P&L.';n.className='muted';continue;}
      const p=r.plan,value=pnl(r,q.price_usd),stopHit=p.direction==='long'?q.price_usd<=p.stop:q.price_usd>=p.stop,targetHit=p.direction==='long'?q.price_usd>=p.target:q.price_usd<=p.target;
      n.textContent='Quote '+usd(q.price_usd)+' · estimated net P&L '+usd(value)+' · '+(value/p.planned_loss_usd).toFixed(2)+' R'+(stopHit?' · Quote is beyond the stop. No execution is confirmed.':targetHit?' · Quote is beyond the target. No execution is confirmed.':'');n.className=stopHit||targetHit?'trade-alert':'muted';
    }
  }
  function render(){
    const active=records.filter(r=>r.status==='active'),closed=records.filter(r=>r.status==='closed').reverse();
    window.dispatchEvent(new CustomEvent('trade-records-changed',{detail:active.map(r=>({id:r.id,coin:r.plan.coin,direction:r.plan.direction,mode:r.mode,entry:r.plan.entry,stop:r.plan.stop,target:r.plan.target}))}));
    $('active-trades').replaceChildren(...(active.length?active.map(card):[make('p','No active records. Calculate a plan, then choose Track this plan.','muted')]));
    $('closed-trades').replaceChildren(...(closed.length?closed.slice(0,50).map(card):[make('p','No closed records yet.','muted')]));
    if(closed.length>50)$('closed-trades').append(make('p','Showing the latest 50. Download the journal for all records.','muted'));
    const selected=active.find(r=>r.plan.coin===coin),host=$('active-trade-summary');
    if(selected){const p=selected.plan,mark=make('p');mark.dataset.markId=selected.id;host.replaceChildren(make('p',p.direction.toUpperCase()+' · '+number(p.quantity)+' '+symbols[coin]),make('p','Entry '+usd(p.entry)+' · Stop '+usd(p.stop)+' · Target '+usd(p.target),'muted'),mark);}
    else host.replaceChildren(make('p','No tracked '+names[coin]+' trade.','muted'));
    $('trade-storage-status').textContent=storageError||(records.length>=500?'Journal limit reached. Download records before adding more.':records.length+' records saved in this browser.');updateMarks();
  }
  $('export-trades').onclick=()=>{const blob=new Blob([originalRaw||JSON.stringify({version:1,records},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=make('a');a.href=url;a.download='strategy-lab-journal-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  window.addEventListener('storage',event=>{
    if(event.key!==KEY&&event.key!==null)return;
    try{
      const raw=localStorage.getItem(KEY),next=readJournal(raw);
      records=next;originalRaw=raw;storageError='';invalidate();render();
      $('plan-status').textContent='Journal updated from another tab. Recalculate any unsaved plan before tracking.';
    }catch{
      storageError='Journal changed in another tab but could not be read. Reload or download it for recovery. Tracking is disabled.';
      $('track-plan').disabled=true;$('trade-storage-status').textContent=storageError;
      window.dispatchEvent(new CustomEvent('trade-records-changed',{detail:[]}));
    }
  });
  window.addEventListener('market-quote',event=>{const q=event.detail;if(Object.hasOwn(names,q.id)&&Number.isFinite(q.price_usd)&&q.price_usd>0&&Number.isFinite(q.last_updated_at)){quotes.set(q.id,q);updateMarks();}});
  window.addEventListener('selected-coin',event=>{if(!Object.hasOwn(names,event.detail))return;coin=event.detail;invalidate();$('plan-coin').textContent=names[coin];$('plan-entry').value='';$('plan-stop').value='';render();});
  $('plan-coin').textContent=names[coin];render();setInterval(updateMarks,1000);
})();
