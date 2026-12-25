'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const configuredApi = window.STRATEGY_LAB_CONFIG?.apiBaseUrl || '';
  const apiBaseUrl = configuredApi.replace(/\/+$/, '');
  const apiUrl = path => apiBaseUrl + path;
  document.querySelectorAll('[data-api-path]').forEach(link => {
    link.href = apiUrl(link.dataset.apiPath);
  });
  const names = {bitcoin:'Bitcoin', ethereum:'Ethereum'};
  const products = {bitcoin:'BTC-USD', ethereum:'ETH-USD'};
  const intervals = {'5m':300,'15m':900,'1h':3600,'4h':14400,'1D':86400};
  let preferences = {decimals:2, autoNews:true};
  try { preferences = {...preferences,...JSON.parse(localStorage.getItem('strategy-lab-display') || '{}')}; } catch {}
  preferences.decimals = preferences.decimals === 4 ? 4 : 2;
  let coin='bitcoin', timeframe='5m', side='long', generation=0, chartRequest=0;
  let socket=null, reconnectTimer=null, reconnectDelay=1000, lastReceipt=0, transport='connecting';
  let quote=null, bars=[], closed=null, forming=null, formingReceipt=0, chart=null, candles=null, ema=null, upper=null, lower=null, markerAPI=null;
  let activePlans=[], tradeLines=[];
  let lines=[], lineMode=null, anchor=null, draft=null, pending=new Map(), chartCoin=null, chartTF=null, firstChart=true;
  const fmt = n => Number(n).toLocaleString('en-US',{minimumFractionDigits:preferences.decimals,maximumFractionDigits:preferences.decimals});
  const time = seconds => new Date(seconds*1000).toLocaleString();
  const node = (tag, text, cls) => {const n=document.createElement(tag); if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  function safeURL(value) {try { const u=new URL(value);return ['https:','http:'].includes(u.protocol)?u.href:null; }catch{return null;}}
  function route() {
    const titles={overview:'Overview',strategies:'Strategies',research:'Research Lab',journal:'Trade Journal',settings:'Settings'};
    const page=location.hash.slice(1) in titles?location.hash.slice(1):'overview';
    document.querySelectorAll('[data-page]').forEach(n=>n.hidden=n.dataset.page!==page);
    document.querySelectorAll('[data-nav]').forEach(n=>n.dataset.nav===page?n.setAttribute('aria-current','page'):n.removeAttribute('aria-current'));
    $('page-title').textContent=titles[page];
    document.title=titles[page]+' · Strategy Lab';
    if(page==='overview' && chart)requestAnimationFrame(()=>chart.resize($('chart').clientWidth,$('chart').clientHeight));
  }
  async function get(path,key,epoch=generation) {
    const id=coin;
    pending.get(key)?.abort();
    const controller=new AbortController(); pending.set(key,controller);
    const timer=setTimeout(()=>controller.abort(new Error('Request timed out. Please retry.')),90000);
    try {
      const response=await fetch(apiUrl(path),{cache:'no-store',signal:controller.signal});
      const data=await response.json();
      if(epoch!==generation || id!==coin) throw new DOMException('Superseded','AbortError');
      if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'Request failed ('+response.status+')');
      return data;
    }finally{clearTimeout(timer);if(pending.get(key)===controller)pending.delete(key);}
  }
  function setConnection() {
    const age=quote?Math.max(0,Date.now()/1000-quote.last_updated_at):null;
    const healthy=transport==='stream' && Date.now()-lastReceipt<12000;
    const stale=age!==null && age>15;
    const badge=$('connection');
    badge.textContent=stale?'Stale quote':healthy?'Stream connected':transport==='rest'?'REST fallback':'Reconnecting';
    badge.className='chip '+(healthy&&!stale?'teal':'amber');
    $('quote-age').textContent=age===null?'—':age.toFixed(1)+' seconds';
    $('transport').textContent=healthy?'Coinbase WebSocket':transport==='rest'?'REST snapshot · retrying stream':'Waiting for stream';
    const warning=$('quote-warning');warning.hidden=healthy&&!stale;
    warning.textContent=stale?'Latest trade is over 15 seconds old. Treat this quote as stale.':quote?'Stream unavailable. Showing the last received quote while reconnecting.':'Waiting for market data. No sample price is displayed.';
  }
  function acceptQuote(q,kind,epoch) {
    if(epoch!==generation||q.id!==coin||!Number.isFinite(q.price_usd)||!Number.isFinite(q.last_updated_at)||q.price_usd<=0)return;
    if(quote&&q.last_updated_at<quote.last_updated_at)return;
    quote=q;transport=kind;window.dispatchEvent(new CustomEvent('market-quote',{detail:q}));
    $('quote').textContent='$'+fmt(q.price_usd);
    const daily=q.change_24h_percent;
    $('change').textContent=Number.isFinite(daily)?(daily>=0?'+':'')+daily.toFixed(2)+'% · 24h':'24h unavailable';
    $('change').className='chip '+(daily>=0?'teal':'red');
    $('exchange-time').textContent=time(q.last_updated_at);
    $('quote-source').textContent='Coinbase Exchange · '+products[coin]+' · latest trade';
    updateLiveBar(q);setConnection();
  }
  function connect(epoch) {
    if(epoch!==generation)return;
    const socketUrl = new URL(apiUrl('/ws/prices/' + coin), location.origin);
    socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(socketUrl.href);
    socket = ws;
    ws.onmessage=event=>{
      if(epoch!==generation||socket!==ws)return;
      let data;try{data=JSON.parse(event.data);}catch{return;}
      lastReceipt=Date.now();reconnectDelay=1000;
      if(data.type==='quote')acceptQuote(data,'stream',epoch);
      else if(data.type==='heartbeat'){transport='stream';setConnection();}
    };
    ws.onerror=()=>{if(socket===ws)ws.close();};
    ws.onclose=()=>{if(epoch!==generation||socket!==ws)return;transport='connecting';setConnection();clearTimeout(reconnectTimer);reconnectTimer=setTimeout(()=>connect(epoch),reconnectDelay);reconnectDelay=Math.min(15000,reconnectDelay*2);};
  }
  async function snapshot(epoch=generation) {
    try{const q=await get('/coins/'+coin,'quote',epoch);if(epoch===generation)acceptQuote(q,'rest',epoch);}catch(e){if(e.name!=='AbortError'&&epoch===generation){setConnection();}}
  }
  function initChart() {
    if(!window.LightweightCharts){$('chart-status').textContent='Chart library unavailable. Reload or check the local UI assets.';return;}
    const L=window.LightweightCharts;
    chart=L.createChart($('chart'),{autoSize:true,layout:{background:{type:'solid',color:'#16191d'},textColor:'#a9b0ba',fontFamily:'Inter, system-ui'},grid:{vertLines:{color:'#20252c'},horzLines:{color:'#252a31'}},timeScale:{timeVisible:true,secondsVisible:false,rightOffset:6},rightPriceScale:{borderColor:'#2a2f37'},crosshair:{mode:0},handleScroll:true,handleScale:true});
    candles=chart.addSeries(L.CandlestickSeries,{upColor:'#2dd4bf',downColor:'#f87171',wickUpColor:'#2dd4bf',wickDownColor:'#f87171',borderVisible:false,autoscaleInfoProvider:tradeScale});
    ema=chart.addSeries(L.LineSeries,{color:'#7dd3fc',lineWidth:2,lastValueVisible:false,priceLineVisible:false});
    const style={color:'#58616e',lineWidth:1,lastValueVisible:false,priceLineVisible:false};
    upper=chart.addSeries(L.LineSeries,style);lower=chart.addSeries(L.LineSeries,style);
    markerAPI=L.createSeriesMarkers(candles,[]);
    chart.subscribeClick(param=>{
      if(!lineMode||!param.point||!bars.length)return;
      const price=candles.coordinateToPrice(param.point.y);
      if(price===null||lines.length>=100)return;
      if(lineMode==='price'){
        lines.push({kind:'price',handle:candles.createPriceLine({price,color:'#fbbf24',lineWidth:1,lineStyle:2,axisLabelVisible:true,title:'Price level'})});
        setDrawing(null);return;
      }
      if(typeof param.time!=='number')return;
      const point={time:param.time,value:price};
      if(!anchor){anchor=point;draft=chart.addSeries(L.LineSeries,{color:'#fbbf24',lineWidth:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false,autoscaleInfoProvider:()=>null});draft.setData([point]);$('drawing-status').textContent='Click a second candle to finish. Escape cancels.';}
      else if(point.time!==anchor.time){draft.setData([anchor,point].sort((a,b)=>a.time-b.time));lines.push({kind:'trend',handle:draft});draft=null;anchor=null;setDrawing(null);}
    });

  }
  function selectedTrade(){return activePlans.find(p=>p.coin===coin);}
  function tradeScale(original){
    const info=original(),p=selectedTrade();
    if(!info?.priceRange||!p||!$('show-trade-levels').checked)return info;
    return {...info,priceRange:{minValue:Math.min(info.priceRange.minValue,p.entry,p.stop,p.target),maxValue:Math.max(info.priceRange.maxValue,p.entry,p.stop,p.target)}};
  }
  function renderTradeLevels(){
    if(!candles)return;
    tradeLines.forEach(line=>candles.removePriceLine(line));tradeLines=[];
    const p=selectedTrade(),visible=$('show-trade-levels').checked;
    if(p&&visible){
      for(const [key,title,color,lineStyle] of [['entry','Entry','#7dd3fc',0],['stop','Stop loss','#f87171',2],['target','Target','#2dd4bf',2]]){
        tradeLines.push(candles.createPriceLine({price:p[key],color,lineWidth:2,lineStyle,axisLabelVisible:true,title}));
      }
    }
    candles.applyOptions({autoscaleInfoProvider:tradeScale});
    if(p&&visible)candles.priceScale().applyOptions({autoScale:true});
    $('trade-lines-status').textContent=p?(visible?'Active ':'Hidden ')+(p.mode==='paper'?'paper':'manual external')+' '+p.direction+' plan · Entry $'+fmt(p.entry)+' · Stop $'+fmt(p.stop)+' · Target $'+fmt(p.target)+' · price levels do not execute orders.':'No active '+names[coin]+' trade. Save a plan in Trade Journal to show entry, stop and target.';
  }
  window.addEventListener('trade-records-changed',event=>{
    activePlans=(Array.isArray(event.detail)?event.detail:[]).filter(p=>p&&['bitcoin','ethereum'].includes(p.coin)&&['long','short'].includes(p.direction)&&['paper','manual'].includes(p.mode)&&['entry','stop','target'].every(k=>Number.isFinite(p[k])&&p[k]>0));
    renderTradeLevels();
  });
  function chartIndicators() {
    if(!chart||!bars.length)return;
    let value=bars[0].close;const ev=[],up=[],lo=[];
    for(let i=0;i<bars.length;i++){
      const b=bars[i];value=b.close*(2/201)+value*(1-2/201);ev.push({time:b.time,value});
      if(i>=19){const w=bars.slice(i-19,i+1).map(x=>x.close),mean=w.reduce((a,b)=>a+b,0)/20,sd=Math.sqrt(w.reduce((a,b)=>a+(b-mean)**2,0)/20);up.push({time:b.time,value:mean+2*sd});lo.push({time:b.time,value:mean-2*sd});}
    }
    ema.setData(ev);upper.setData(up);lower.setData(lo);
    if(timeframe==='5m'&&closed?.chart){const start=bars[0].time;for(const [series,key] of [[ema,'ema200'],[upper,'bb_upper'],[lower,'bb_lower']])series.setData(closed.chart[key].filter(p=>p.time>=start));}
    ema.applyOptions({visible:$('show-ema').checked});upper.applyOptions({visible:$('show-bands').checked});lower.applyOptions({visible:$('show-bands').checked});
  }
  function markers() {
    if(!markerAPI)return;
    if(timeframe!=='5m'||!bars.length){markerAPI.setMarkers([]);return;}
    const validTimes=new Set(bars.map(x=>x.time));
    const values=(closed?.chart?.markers||[]).filter(m=>validTimes.has(m.time));
    if(forming&&Date.now()-formingReceipt<12000&&forming.candle.time===Math.floor(Date.now()/300000)*300&&forming.signal!=='none'&&validTimes.has(forming.candle.time))values.push({time:forming.candle.time,position:forming.signal==='long'?'belowBar':'aboveBar',color:'#fbbf24',shape:forming.signal==='long'?'arrowUp':'arrowDown',text:'Forming '+forming.signal+' · unconfirmed'});
    markerAPI.setMarkers(values.sort((a,b)=>a.time-b.time));
  }
  async function loadCandles(epoch=generation) {
    if(!chart)return;
    const req=++chartRequest, tf=timeframe, id=coin;
    if(firstChart)$('chart-status').textContent='Loading Coinbase '+tf+' candles…';
    try{
      const data=await get('/api/dashboard/candles/'+id+'?timeframe='+encodeURIComponent(tf),'candles',epoch);
      if(req!==chartRequest||tf!==timeframe||id!==coin)return;
      if(!Array.isArray(data.candles)||!data.candles.length)throw Error('No candles available');
      const range=firstChart?null:chart.timeScale().getVisibleLogicalRange();
      bars=data.candles.slice(-1000).map(b=>({...b}));chartCoin=id;chartTF=tf;
      candles.setData(bars.map(({time,open,high,low,close})=>({time,open,high,low,close})));
      chartIndicators();markers();
      if(firstChart)chart.timeScale().setVisibleLogicalRange({from:Math.max(0,bars.length-90),to:bars.length+5});else if(range)chart.timeScale().setVisibleLogicalRange(range);
      firstChart=false;
      $('chart-status').textContent='Coinbase Exchange · '+tf+' · '+bars.length+' candles · fetched '+new Date(data.fetched_at_utc).toLocaleTimeString();
      $('chart-detail').textContent=(tf==='5m'?'Strategy setup arrows use completed 5-minute candles. Orange arrows are provisional.':'Strategy arrows apply to 5m only. EMA200 is initialized from this chart history.')+' Scroll to zoom; drag to pan.';
      if(quote)updateLiveBar(quote);
      if(tf==='5m'&&forming)applyForming();
    }catch(e){if(e.name!=='AbortError'&&req===chartRequest)$('chart-status').textContent='Could not refresh candles: '+e.message+(bars.length?' · previous chart retained':'');}
  }
  function updateLiveBar(q) {
    if(!candles||!bars.length||chartCoin!==coin||chartTF!==timeframe)return;
    const b=bars[bars.length-1], bucket=Math.floor(q.last_updated_at/intervals[timeframe])*intervals[timeframe];
    // Only extend a candle whose exchange OHLC is already known.
    if(b.time!==bucket||q.last_updated_at<(b.observed_at||0))return;
    b.high=Math.max(b.high,q.price_usd);b.low=Math.min(b.low,q.price_usd);b.close=q.price_usd;b.observed_at=q.last_updated_at;
    candles.update({time:b.time,open:b.open,high:b.high,low:b.low,close:b.close});
  }
  function checklistView(data,direction) {
    const box=node('div');
    if(!data||!data[direction]){box.append(node('p','Conditions not available yet.','muted'));return box;}
    const d=data[direction];box.append(node('p',direction.toUpperCase()+' · '+d.passed_count+'/'+d.rules.length+' conditions passed','check-summary '+(d.setup?'ready':'waiting')));
    box.append(node('p',new Date(data.candle_open_utc).toLocaleString()+' to '+new Date(data.candle_close_utc).toLocaleTimeString(),'check-stamp'));
    const list=node('ul',undefined,'check-rules');
    for(const r of d.rules){const li=node('li');li.append(node('span',r.passed?'Pass':'Wait','rule-state '+(r.passed?'passed':'waiting-rule')),node('span',r.label));list.append(li);}
    box.append(list,node('p',d.setup?(data.confirmed?'Confirmed ':'Provisional ')+direction+' setup.':'Waiting for remaining conditions.','check-summary '+(d.setup?'ready':'waiting')));
    return box;
  }
  function renderChecklists() {
    $('closed-checklist').replaceChildren(checklistView(closed?.checklist,side));
    const active=forming&&Date.now()-formingReceipt<12000&&forming.candle.time===Math.floor(Date.now()/300000)*300;
    $('forming-checklist').replaceChildren(checklistView(active?forming.checklist:null,side));
    for(const [host,data] of [['full-closed',closed?.checklist],['full-forming',active?forming.checklist:null]]){
      $(host).replaceChildren(...['long','short'].map(s=>{const p=checklistView(data,s);p.classList.add('check-panel');return p;}));
    }
  }
  async function loadStrategy(epoch=generation) {
    if(pending.has('strategy'))return;
    try{
      const result=await get('/coins/'+coin+'/strategy','strategy',epoch);closed=result;
      const stamp='Closed candle: '+new Date(result.signal_candle_close_utc).toLocaleString();
      $('strategy-status').textContent=stamp;$('strategy-full-status').textContent=products[coin]+' · '+stamp;
      $('trend-summary').textContent='4h filter: '+(result.four_hour.bullish?'bullish':result.four_hour.bearish?'bearish':'neutral')+' · Daily filter: '+(result.daily.bullish?'bullish':result.daily.bearish?'bearish':'neutral');
      renderChecklists();if(timeframe==='5m')chartIndicators();markers();
    }catch(e){if(e.name!=='AbortError'&&epoch===generation){$('strategy-status').textContent='Strategy unavailable: '+e.message;$('strategy-full-status').textContent=$('strategy-status').textContent;}}
  }
  function applyForming() {
    renderChecklists();
    if(!candles||timeframe!=='5m'||chartCoin!==coin||chartTF!=='5m'||!bars.length||!forming)return;
    if(forming.candle.time!==Math.floor(Date.now()/300000)*300)return;
    const b=forming.candle,last=bars[bars.length-1];
    if(b.time<last.time)return;
    if(b.time===last.time){b.high=Math.max(b.high,last.high);b.low=Math.min(b.low,last.low);}
    const next={...b,observed_at:forming.evaluated_at};
    if(last.time===b.time)bars[bars.length-1]=next;else bars.push(next);
    if(bars.length>1000){bars=bars.slice(-1000);candles.setData(bars.map(({time,open,high,low,close})=>({time,open,high,low,close})));}
    candles.update({...b});
    for(const [series,key] of [[ema,'ema200'],[upper,'bb_upper'],[lower,'bb_lower']])series.update({time:b.time,value:forming[key]});
    if(quote)updateLiveBar(quote);markers();
  }
  async function loadForming(epoch=generation) {
    if(pending.has('forming'))return;
    try{const result=await get('/coins/'+coin+'/strategy/forming','forming',epoch);forming=result;formingReceipt=Date.now();$('forming-status').textContent='Checked '+time(result.evaluated_at)+' · may change before close';applyForming();}
    catch(e){if(e.name!=='AbortError'&&epoch===generation){forming=null;$('forming-status').textContent='Current conditions unavailable. Retrying…';renderChecklists();markers();}}
  }
  async function loadNews(epoch=generation) {
    try{
      const data=await get('/api/dashboard/news/'+coin,'news',epoch);
      const seen=new Set(),items=[];
      for(const story of data.stories||[]){const href=safeURL(story.url);if(!href||seen.has(href))continue;seen.add(href);const article=node('article',undefined,'story');const link=node('a',story.title);link.href=href;link.target='_blank';link.rel='noopener noreferrer';const parsed=Date.parse(story.published);article.append(link,node('p',(story.source||'CoinDesk')+' · '+(Number.isFinite(parsed)?new Date(parsed).toLocaleString():'Date unavailable'),'muted mono'));items.push(article);}
      $('news-list').replaceChildren(...items);$('news-status').textContent=items.length+' '+names[coin]+' headlines · CoinDesk · fetched '+new Date(data.fetched_at_utc).toLocaleTimeString()+(data.stale?' · cached feed; upstream unavailable':'');
    }catch(e){if(e.name!=='AbortError'&&epoch===generation)$('news-status').textContent='News unavailable: '+e.message;}
  }
  function inlineBrief(text) {
    const fragment=document.createDocumentFragment();
    const pattern=/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*/g;let start=0;
    for(const m of text.matchAll(pattern)){
      fragment.append(document.createTextNode(text.slice(start,m.index)));
      if(m[1]){const link=node('a',m[1]);link.href=safeURL(m[2]);link.target='_blank';link.rel='noopener noreferrer';fragment.append(link);}
      else fragment.append(node('strong',m[3]));
      start=m.index+m[0].length;
    }
    fragment.append(document.createTextNode(text.slice(start)));return fragment;
  }
  function renderBrief(text) {
    const host=$('brief'), expanded=host.querySelector('details')?.open||false;
    const blocks=String(text).split(/\n\s*\n/).map(t=>t.trim()).filter(Boolean);
    const content=blocks.filter(t=>!/^\*\*[^*]+\*\*$/.test(t)&&!/^#{1,6}\s/.test(t));
    const excerpt=(content[0]||'No summary available.').replace(/\*\*/g,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1');
    const summary=node('p',excerpt.length>500?excerpt.slice(0,497)+'…':excerpt,'brief-lead');
    const details=node('details');details.open=expanded;details.append(node('summary','Read full research brief'));
    for(const block of blocks){
      for(const line of block.split('\n')){
        const t=line.trim();if(!t)continue;
        const isHeading=/^#{1,6}\s/.test(t)||/^\*\*[^*]+\*\*$/.test(t);
        const p=node(isHeading?'h3':'p');p.append(inlineBrief(t.replace(/^#{1,6}\s/, '').replace(/^[*\-]\s+/, '• ')));details.append(p);
      }
    }
    host.replaceChildren(summary,details);
  }
  async function loadBrief(epoch=generation) {
    try{
      const data=await get('/coins/'+coin+'/analysis','brief',epoch);renderBrief(data.analysis);
      const m=String(data.report).match(/_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
      const date=m?new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`).toLocaleString():'Generation time unavailable';
      $('brief-status').textContent='Saved '+names[coin]+' brief · generated '+date+' · its observations may be older than the live quote.';
    }catch(e){if(e.name!=='AbortError'&&epoch===generation){$('brief').replaceChildren();$('brief-status').textContent=e.message;}}
  }
  function clearChart() {
    bars=[];chartCoin=null;chartTF=null;firstChart=true;
    if(candles){candles.setData([]);ema.setData([]);upper.setData([]);lower.setData([]);markerAPI.setMarkers([]);clearDrawings();renderTradeLevels();}
  }
  function switchCoin(id) {
    if(id===coin&&generation)return;
    coin=id;window.dispatchEvent(new CustomEvent('selected-coin',{detail:id}));generation++;chartRequest++;closed=forming=quote=null;formingReceipt=0;transport='connecting';lastReceipt=0;
    for(const controller of pending.values())controller.abort();pending.clear();
    clearTimeout(reconnectTimer);if(socket){const old=socket;socket=null;old.onclose=null;old.close();}
    clearChart();$('quote').textContent='—';$('change').textContent='24h —';$('exchange-time').textContent='Waiting';$('news-list').replaceChildren();$('brief').replaceChildren();
    $('chart-title').textContent=names[coin]+' price chart';$('news-title').textContent=names[coin]+' news';$('quote-source').textContent='Coinbase Exchange · '+products[coin];
    $('news-status').textContent='Loading headlines…';$('brief-status').textContent='Checking for a saved report…';$('strategy-status').textContent='Loading strategy conditions…';$('forming-status').textContent='Waiting for current candle…';$('trend-summary').textContent='';$('strategy-full-status').textContent='Loading…';
    document.querySelectorAll('[data-coin]').forEach(n=>n.setAttribute('aria-pressed',n.dataset.coin===coin));renderChecklists();setConnection();
    const epoch=generation;connect(epoch);snapshot(epoch);loadCandles(epoch);loadNews(epoch);loadBrief(epoch);loadStrategy(epoch);loadForming(epoch);
  }
  document.querySelectorAll('[data-coin]').forEach(n=>n.addEventListener('click',()=>switchCoin(n.dataset.coin)));
  document.querySelectorAll('[data-side]').forEach(n=>n.addEventListener('click',()=>{side=n.dataset.side;document.querySelectorAll('[data-side]').forEach(b=>b.setAttribute('aria-pressed',b===n));renderChecklists();}));
  document.querySelectorAll('[data-tf]').forEach(n=>n.addEventListener('click',()=>{if(timeframe===n.dataset.tf)return;timeframe=n.dataset.tf;chartRequest++;clearChart();document.querySelectorAll('[data-tf]').forEach(b=>b.setAttribute('aria-pressed',b===n));loadCandles();}));
  $('fit-chart').onclick=()=>chart?.timeScale().fitContent();$('latest-chart').onclick=()=>chart?.timeScale().scrollToRealTime();
  function removeDrawing(line){if(line.kind==='price')candles.removePriceLine(line.handle);else chart.removeSeries(line.handle);}
  function setDrawing(mode){
    if(draft){chart.removeSeries(draft);draft=null;}anchor=null;lineMode=mode;
    $('line-tool').setAttribute('aria-pressed',mode==='price');$('trend-tool').setAttribute('aria-pressed',mode==='trend');
    $('drawing-status').textContent=mode==='trend'?'Click the first candle, then the second. Escape cancels.':mode==='price'?'Click a price to add a horizontal level.':'Scroll to zoom; drag to pan. Drawings stay until you change coin/timeframe or reload.';
  }
  function clearDrawings(){setDrawing(null);lines.forEach(removeDrawing);lines=[];}
  $('line-tool').onclick=()=>setDrawing(lineMode==='price'?null:'price');
  $('trend-tool').onclick=()=>setDrawing(lineMode==='trend'?null:'trend');
  $('undo-line').onclick=()=>{if(draft)setDrawing(null);else if(lines.length)removeDrawing(lines.pop());};
  $('clear-lines').onclick=clearDrawings;
  window.addEventListener('keydown',event=>{if(event.key==='Escape')setDrawing(null);});
  $('show-trade-levels').onchange=renderTradeLevels;
  $('show-ema').onchange=$('show-bands').onchange=chartIndicators;
  $('refresh-news').onclick=()=>loadNews();$('refresh-brief').onclick=()=>loadBrief();$('refresh-strategy').onclick=()=>loadStrategy();
  $('decimals').value=String(preferences.decimals);$('auto-news').checked=preferences.autoNews;
  $('preferences').onsubmit=event=>{event.preventDefault();preferences={decimals:Number($('decimals').value),autoNews:$('auto-news').checked};try{localStorage.setItem('strategy-lab-display',JSON.stringify(preferences));$('settings-status').textContent='Display preferences saved in this browser.';}catch{$('settings-status').textContent='Browser storage unavailable. Preferences apply until reload.';}if(quote)acceptQuote(quote,transport,generation);};
  window.addEventListener('hashchange',route);initChart();route();switchCoin(coin);
  setInterval(()=>{setConnection();if(forming&&(Date.now()-formingReceipt>12000||forming.candle.time!==Math.floor(Date.now()/300000)*300)){forming=null;$('forming-status').textContent='Waiting for an updated forming candle…';renderChecklists();markers();}if(socket?.readyState===WebSocket.OPEN&&lastReceipt&&Date.now()-lastReceipt>15000)socket.close();},1000);
  setInterval(()=>{if(!socket||socket.readyState!==WebSocket.OPEN)snapshot();},15000);
  setInterval(()=>{if(preferences.autoNews)loadNews();loadBrief();loadStrategy();},30000);
  setInterval(()=>loadCandles(),20000);
  setInterval(()=>loadForming(),2500);
  window.addEventListener('beforeunload',()=>{clearTimeout(reconnectTimer);for(const c of pending.values())c.abort();if(socket){socket.onclose=null;socket.close();}});
})();
