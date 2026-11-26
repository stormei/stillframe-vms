const {mountRecorder,adapters,loadAngular} = require('./angular-fixture.js');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const read = name => fs.readFileSync(path.join(__dirname,'../web/static/platform',name),'utf8');
const settle = () => new Promise(resolve => setTimeout(resolve,8));

test('Map editing, lookback windows, camera dialog and save recovery',async t => {
  const dom = new JSDOM(read('index.html'),{runScripts:'outside-only',url:'http://fixture.invalid'});
  t.after(()=>dom.window.close());
  const w = dom.window, el = id => w.document.getElementById(id);
  loadAngular(w);
  w.matchMedia=()=>({matches:false,addEventListener(){}});
  w.ResizeObserver=class{observe(){} disconnect(){}};
  w.HTMLMediaElement.prototype.pause=()=>{};w.HTMLMediaElement.prototype.load=()=>{};
  const now = Date.now()/1000;
  let data = {revision:0,pins:[],now}, fail = false, saved;
  w.fetch=async(url,options)=>{
    let result=[];
    if(url.endsWith('/session'))result={cameraMap:true,user:{name:'fixture',role:'owner'}};
    if(url.endsWith('/cameras'))result=[{id:'one',name:'Gate',permissions:['live']},{id:'two',name:'Hall',permissions:['live']}];
    if(url.endsWith('/map')){
      if(fail)return {ok:false,status:503,json:async()=>({error:'Fixture failure'})};
      if(options?.method==='POST'){saved=JSON.parse(options.body);data={...data,pins:saved.pins,revision:data.revision+1};}
      result=structuredClone(data);
    }
    return {ok:true,json:async()=>result};
  };
  await w.stillframeViews.start();await settle();
  const dialog=el('mapDialog');
  dialog.showModal=()=>dialog.open=true;
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'));};
  const open=async()=>{el('viewer').click();await settle();el('mapNav').click();await settle();};
  await open();
  assert.match(el('mapEmpty').textContent,/No camera map/);
  data={revision:1,now,pins:[{camera:'one',x:.2,y:.5,lastMotion:now-1800}]};
  await open();
  const marker=el('mapPins').firstElementChild;
  for (const [period,active] of [[5,false],[15,false],[60,true],[120,true]]) {
    el('mapWindow').value=period;el('mapWindow').dispatchEvent(new w.Event('change'));await settle();
    assert.equal(marker.dataset.motion,String(active));
  }
  marker.click();
  await settle();
  assert.ok(dialog.open);
  assert.match(dialog.textContent,/Watch live/);
  assert.doesNotMatch(dialog.textContent,/Play event/);
  el('mapClose').click();
  assert.equal(dialog.open,false);
  assert.equal(w.document.activeElement,marker);
  el('mapEdit').click();await settle();
  const second=el('mapPalette').lastElementChild;
  const transfer={setData(k,v){this[k]=v;},getData(k){return this[k];}};
  second.dispatchEvent(Object.assign(new w.Event('dragstart'),{dataTransfer:transfer}));
  el('mapCanvas').getBoundingClientRect=()=>({left:50,top:10,width:400,height:200});
  el('mapCanvas').dispatchEvent(Object.assign(new w.MouseEvent('drop',{clientX:350,clientY:60}),{dataTransfer:transfer}));await settle();
  const placed=el('mapPins').lastElementChild;
  placed.focus();placed.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowDown'}));
  assert.equal(w.document.activeElement,placed);
  const guard=el('switchCameraDialog');guard.showModal=()=>guard.open=true;guard.close=()=>guard.open=false;
  el('viewer').click();assert.equal(guard.open,true);el('keepCamera').click();assert.equal(el('mapPins').children.length,2);
  fail=true;el('viewer').click();el('saveSwitchCamera').click();await settle();
  assert.equal(el('siteMap').hidden,false);
  assert.match(el('mapStatus').textContent,/Fixture failure/);
  assert.equal(el('mapTools').hidden,false);
  fail=false;el('viewer').click();el('saveSwitchCamera').click();await settle();assert.equal(el('watch').hidden,false);el('mapNav').click();await settle();
  assert.deepEqual({...saved.pins[1]},{camera:'two',x:.75,y:.26});
  assert.equal(el('mapTools').hidden,true);
  el('mapEdit').click();await settle();el('mapPalette').lastElementChild.click();el('mapRemove').click();el('viewer').click();el('discardCamera').click();await settle();await open();assert.equal(el('mapPins').children.length,2);
  fail=true;await open();
  assert.equal(el('mapPins').children.length,0);
  assert.equal(el('mapRetry').hidden,false);
  el('viewer').click();await settle();
});

test('The embedded Viewer opens only the requested playback-only camera',async t => {
  const outer = new JSDOM('<iframe src="/?mapCamera=two"></iframe>',{runScripts:'outside-only',url:'http://fixture.invalid'});
  const w=outer.window.frames[0];
  const pollingTimers=[];
  const schedule=w.setInterval.bind(w);
  w.setInterval=(...args)=>{const timer=schedule(...args);pollingTimers.push(timer);return timer;};
  t.after(()=>{ for(const timer of pollingTimers)w.clearInterval(timer); outer.window.close(); });
  w.document.open();w.document.write(read('index.html'));w.document.close();
  w.matchMedia=()=>({matches:false,addEventListener(){}});
  loadAngular(w);
  w.ResizeObserver=class{observe(){} disconnect(){}};
  for(const method of ['load','play','pause'])w.HTMLMediaElement.prototype[method]=()=>Promise.resolve();
  const urls=[];
  w.fetch=async url=>{
    urls.push(url);
    const responses={
      '/api/session':{cameraMap:true,motionRecording:true,user:{name:'tech',role:'viewer'}},
      '/api/cameras':[{id:'one',name:'Gate',permissions:['live']},{id:'two',name:'Hall',permissions:['playback']}],
      '/api/cameras/two/recordings':[]
    };
    return {ok:true,json:async()=>responses[url] || {intervals:[]}};
  };
  await w.stillframeViews.start();
  await settle();
  assert.equal(w.document.getElementById('cameraName').textContent,'Hall');
  assert.equal(w.document.getElementById('backLive').hidden,true);
  assert.ok(urls.includes('/api/cameras/two/recordings'));
  assert.ok(!urls.some(url=>url.includes('/one/')||url.includes('/status')||url.includes('/views')));
});

test('Assigned view, activity and map share playback through a camera gap', async t => {
  const dom = new JSDOM(read('index.html'), {runScripts:'outside-only', url:'http://fixture.invalid'});
  t.after(() => dom.window.close());
  const w = dom.window, el = id => w.document.getElementById(id);
  loadAngular(w);
  w.matchMedia = () => ({matches:false, addEventListener(){}});
  for (const method of ['load','pause','play']) w.HTMLMediaElement.prototype[method] = () => Promise.resolve();
  w.setInterval = () => 1;
  const now = Math.floor(Date.now()/1000);
  const cameras = ['Gate','Driveway'].map(name => ({id:name, name, permissions:['live','playback']}));
  const widgets = ['camera','camera','map','activity'].map((type,x) => ({type,x:x*3,y:0,w:3,h:3,...(x<2 && {camera:cameras[x].id})}));
  const event = {start:now-120,end:now-10,kind:'motion'};
  const map = {revision:1,now,pins:cameras.map((c,i) => ({camera:c.id,x:.2+i*.5,y:.3,lastMotion:now-20,eventStart:event.start,eventEnd:event.end}))};
  const assigned = {id:'patrol',name:'Patrol',layout:4,columns:12,revision:1,widgets,cameras:['Gate','Driveway','','']};
  w.fetch = async url => {
    let data = [];
    if(url.endsWith('/session')) data={user:{name:'tech',role:'viewer'},cameraMap:true,motionRecording:true};
    if(url.endsWith('/cameras')) data=cameras;
    if(url.endsWith('/views')) data=[assigned,{id:'mine',name:'Private desk',layout:1,cameras:['Gate']}];
    if(url.endsWith('/map')) data=map;
    if(url.endsWith('/status')) data={source:'Receiving'};
    if(url.includes('motion-history')) data={intervals:[event]};
    if(url.includes('Gate/recordings')) data=[{start:new Date((event.start+2)*1000).toISOString(),duration:90}];
    return {ok:true,json:async()=>data};
  };
  await w.stillframeViews.start(); await settle();
  const dialog=el('mapDialog');
  dialog.showModal=()=>dialog.open=true;
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'));};
  const picker=el('savedView');
  assert.deepEqual(Array.from(picker.querySelectorAll('optgroup'),g=>g.label),['Assigned to me','My views']);
  picker.value='patrol'; picker.dispatchEvent(new w.Event('change')); await settle();
  assert.equal(el('wallName').textContent,'Patrol');
  assert.equal(el('boardFilter').value,'@selected');
  assert.equal(el('boardResults').querySelectorAll('button').length,1);
  el('boardFilter').value=''; el('boardFilter').dispatchEvent(new w.Event('change')); await settle();
  assert.equal(el('boardResults').querySelectorAll('button').length,2);
  const feed=el('wallGrid').querySelector('[data-widget=activity] .widgetFeed');
  Array.from(feed.querySelectorAll('button')).find(b=>b.textContent.includes('Gate')).click(); await settle();
  const expected=new Date((event.start+2)*1000).toLocaleString(undefined,{timeZoneName:'shortOffset'});
  assert.equal(el('boardTime').textContent,expected);
  el('wallGrid').querySelector('[data-widget=map] button[title=Driveway]').click(); await settle();
  assert.ok(dialog.open); assert.equal(el('viewer').getAttribute('aria-current'),'page');
  assert.ok(!el('wallGrid').querySelector('video,iframe'));
  assert.match(dialog.textContent,/No retained footage/);
  Array.from(dialog.querySelectorAll('button')).find(b=>b.textContent.includes('Open at')).click(); await settle();
  assert.equal(el('siteMap').hidden,true); assert.equal(el('wallName').textContent,'Patrol');
  assert.equal(el('boardTime').textContent,expected);
  assert.match(el('wallGrid').querySelector('[data-selected=true]').textContent,/Driveway.*No footage/s);
  el('mapNav').click(); await settle(); el('mapPins').firstElementChild.click(); await settle();
  Array.from(dialog.querySelectorAll('button')).find(b=>b.textContent.includes('Play event')).click(); await settle();
  assert.equal(el('boardTime').textContent,expected);
  el('wallLive').click(); await settle();
  assert.equal(el('wallLive').getAttribute('aria-pressed'),'true');
});
