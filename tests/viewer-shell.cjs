const {loadAngular} = require('./angular-fixture.js');
// Run with Node and jsdom available on NODE_PATH. No recorder or camera is contacted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const assets = path.join(__dirname, '../web/static/platform');
const read = name => fs.readFileSync(path.join(assets, name), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

async function fixture(t, width, count, mixed = false, withWall = false) {
  const dom = new JSDOM(read('index.html'), {runScripts: 'outside-only', url: 'http://fixture.invalid'});
  t.after(() => dom.window.close());
  const w = dom.window;
  const id = key => w.document.getElementById(key);
  w.matchMedia = query => ({
    matches: query.includes('min-width') ? width >= 1200 : width <= 850,
    addEventListener() {}
  });
  loadAngular(w);
  for (const name of ['load', 'play', 'pause']) w.HTMLMediaElement.prototype[name] = () => Promise.resolve();
  const requests = [];
  const control = { historyFailed: false, source: 'Receiving' };
  const cams = Array.from({length: count}, (_, i) => ({
    id: String(i + 1), name: 'Fixture '+(i + 1), mode: 'motion',
    permissions: mixed ? [i === 0 ? 'live' : 'playback'] : ['playback','live','export']
  }));
  const now = Math.floor(Date.now()/1000);
  let poll;
  w.setInterval = (callback,ms) => {if(ms===4000)poll = callback;};
  Object.defineProperty(w.document,'hidden',{value:false});
  w.fetch = async url => {
    requests.push(url);
    const history = url.includes('/motion-history');
    const failed = history && control.historyFailed;
    let data;
    if (url.endsWith('/session')) data = {motionRecording:true,dashboardDesigner:true,user:{name:'Fixture',role:mixed?'viewer':'owner'}};
    else if (url.endsWith('/cameras')) data = cams;
    else if (url.endsWith('/status')) data = {
      source: withWall && url.includes('/4/') ? 'Waiting for camera' : control.source,
      activity: url.includes('/2/') ? 'Recording stopped' : 'Recording continuous'
    };
    else if (url.endsWith('/dashboards') || url.endsWith('/users')) data=[];
    else if (url.endsWith('/views') || url.includes('/events?')) data = [];
    else if (url.endsWith('/recordings')) data = [{start:new Date((now-60)*1000).toISOString(),duration:120}];
    else if (history) data = {intervals:[{kind:'motion',start:now,end:now+5}]};
    else throw Error('Unexpected fixture request '+url);
    return {ok:!failed,json:async()=>data};
  };
  w.ResizeObserver=class{observe(){} disconnect(){}};
  w.eval(read('vendor/gridstack/gridstack-all.js'));
  await w.stillframeViews.start();
  const sheet = id('eventsSheet');
  sheet.showModal = () => sheet.setAttribute('open', '');
  sheet.close = () => sheet.removeAttribute('open');
  await settle();
  if (!withWall && count > 1) { requests.length=0; id('cameraGrid').firstChild.click(); await settle(); }
  return { w, id, requests, control, poll };
}

for (const width of [1440, 1024, 390]) {
  for (const count of [0, 1, 3, 10]) {
    test('Viewer state at width '+width+' with '+count+' cameras', async t => {
      const {id,w} = await fixture(t,width,count);
      assert.equal(id('cameraGrid').children.length,count);
      assert.equal(id('cameraPane').hidden,count === 0);
      if (!count) return;
      assert.equal(id('eventsPanel').hidden,width < 1200);
      if (width >= 1200) id('eventsClose').click();
      id('eventsToggle').click();
      assert.equal(id('eventsSheet').open,width <= 850);
      const video = id('video').firstChild;
      id('eventsClose').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      assert.equal(w.document.activeElement,id('eventsToggle'));
      assert.equal(id('video').firstChild,video);
      id('admin').click(); await settle(); assert.equal(id('admin').getAttribute('aria-current'),'page');
      id('viewer').click(); await settle(); assert.equal(id('viewer').getAttribute('aria-current'),'page');
    });
  }
}

test('Scoped history, retry and mobile event selection',async t => {
  const {id,w,control,requests}=await fixture(t,390,3,true);
  assert.ok(id('eventsToggle').hidden);
  assert.ok(!requests.some(url=>url.includes('/recordings') || url.includes('/motion-history')));
  control.historyFailed=true;
  id('cameraSelect').value='2';id('cameraSelect').dispatchEvent(new w.Event('change'));await settle();
  assert.ok(!requests.includes('/api/cameras/2/status'));
  id('eventsToggle').click();
  assert.ok(!id('retryHistory').hidden);
  control.historyFailed=false;id('retryHistory').click();await settle();
  await new Promise(resolve=>setTimeout(resolve,12));id('eventList').firstElementChild.click();await settle();
  assert.ok(!id('eventsSheet').open);
  assert.equal(w.document.activeElement,id('eventsToggle'));
  assert.match(id('recordedVideo').src,/cameras\/2\/playback/);
});

test('Live player recovers after source loss',async t => {
  const {id,control,poll}=await fixture(t,1440,1);
  control.source='Waiting for camera';await poll();
  assert.ok(!id('video').querySelector('iframe'));assert.ok(!id('live').hidden);
  control.source='Receiving';await poll();
  assert.ok(id('video').querySelector('iframe'));assert.ok(id('live').hidden);
});

test('Empty inventory directs the owner into the camera editor', async t => {
  const {id,w}=await fixture(t,1440,0);
  assert.equal(id('emptyAdd').hidden,false);
  id('emptyAdd').click();await settle();
  assert.equal(id('admin').getAttribute('aria-current'),'page');
  assert.equal(w.document.activeElement,id('edit').elements.name);
});

test('Empty scoped Viewer explains how to obtain access', async t => {
  const {id}=await fixture(t,390,0,true);
  assert.equal(id('emptyAdd').hidden,true);
  assert.match(id('emptyMessage').textContent,/Ask your administrator/);
});

test('Playback context, precise seek and saved diagnostics stay with their controls', async t => {
  const {id,w}=await fixture(t,1440,1);
  const context=id('cameraName').parentElement;
  assert.ok(context.contains(id('state')) && context.contains(id('playerClock')));
  assert.match(id('checked').textContent,/Checked/);
  id('browse').click();await settle();
  assert.equal(id('playerClock').hidden,false);
  assert.ok(id('playerClock').textContent);
  const jump=id('jumpTime').closest('details');
  assert.equal(jump.open,false);
  jump.open=true;
  id('jumpTime').value='2000-01-01T08:00:00';
  id('jump').click();await settle();
  assert.match(id('playbackMessage').textContent,/No footage/);
  id('backLive').click();await settle();
  assert.equal(id('playerClock').hidden,true);
  id('admin').click();await settle();
  assert.ok(id('connection').contains(id('testResult')));
  id('edit').elements.policy.value='off';
  id('edit').dispatchEvent(new w.Event('change'));
  assert.equal(id('motionOptions').hidden,false);
  assert.equal(id('testDetector').disabled,false);
  assert.equal(id('motionFields').hidden,true);
});


test('Four-camera wall and camera editor distinguish live video from stopped recording', async t => {
  const {w,id} = await fixture(t,1440,4,false,true);
  const tiles = id('wallGrid').querySelectorAll('.wallTile');
  assert.equal(tiles.length,4);
  const tile = tiles[1];
  assert.match(tile.querySelector('.tileHeading').textContent,/Live/);
  assert.equal(tile.querySelector('[data-stopped=true]').textContent,'Recording stopped');
  assert.match(tiles[3].querySelector('.tileBody').textContent,/Waiting for camera/);
  tile.focus();
  assert.equal(tile.dataset.selected,'true');
  tile.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  assert.equal(id('wallGrid').querySelectorAll('.wallTile:not([hidden])').length,1);
  id('admin').click();
  await settle();
  id('inventory').children[1].click();
  await settle();
  assert.equal(id('adminStatus').querySelector('[data-stopped=true]').textContent,'Recording stopped');
  assert.match(id('adminStatus').textContent,/StreamLive/);
});


test('Dashboard editing is reached from Administration and hidden for viewers',async t=>{
 const admin=await fixture(t,1440,2);
 admin.id('admin').click();await settle();
 assert.equal(admin.id('dashboardTab').hidden,false);
 admin.id('dashboardTab').click();await settle();
 assert.equal(admin.id('dashboardEditor').hidden,false);
 assert.equal(admin.id('cameraAdmin').hidden,true);
 assert.equal(admin.id('dashboardTab').getAttribute('aria-pressed'),'true');
 admin.id('paletteWidgets').firstChild.click();
 assert.equal(admin.id('designCanvas').children.length,1);
 admin.id('cameraTab').click();assert.equal(admin.id('dashboardEditor').hidden,true);
 const viewer=await fixture(t,390,2,true);
 assert.equal(viewer.id('dashboardTab').hidden,true);
 assert.equal(viewer.requests.some(url=>url.endsWith('/dashboards')),false);
});

test('Playback-only review uses retained footage and reports timeline gaps',async t=>{
  const {w,id}=await fixture(t,1440,2,true);
  id('cameraSelect').value='2';id('cameraSelect').dispatchEvent(new w.Event('change'));await settle();
  let opened;
  w.open=url=>{opened=new URL(url,'http://fixture.invalid');};
  id('reviewClip').click();await settle();
  const media=new URL(opened.searchParams.get('source'),'http://fixture.invalid');
  assert.equal(media.pathname,'/api/cameras/2/playback');
  assert.ok(Number(media.searchParams.get('duration'))<=60);
  opened=null;
  id('jumpTime').value='2020-01-01T12:00:00';id('jump').click();await settle();
  id('reviewClip').click();await settle();
  assert.equal(opened,null);
  assert.match(id('message').textContent,/No footage/);
});

test('Mask drawing normalizes reverse drags, validates numeric edits and protects the draft',async t=>{
  const {w,id}=await fixture(t,1440,2);
  id('admin').click();await settle();
  const overlay=id('maskOverlay'),field=id('edit').elements.masks;
  overlay.getBoundingClientRect=()=>({left:10,top:20,width:200,height:100});
  overlay.setPointerCapture=()=>{};
  const pointer=(type,x,y)=>overlay.dispatchEvent(Object.assign(new w.MouseEvent(type,{button:0,bubbles:true,clientX:x,clientY:y}),{pointerId:1}));
  pointer('pointerdown',170,90);pointer('pointerup',30,30);
  assert.equal(field.value,'10, 10, 80, 70');
  assert.equal(overlay.children.length,1);
  assert.equal(id('cameraDirty').hidden,false);
  field.value='80, 10, 10, 70';field.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(field.validity.valid,false);
  const dialog=id('switchCameraDialog');
  dialog.showModal=()=>dialog.setAttribute('open','');
  dialog.close=()=>dialog.removeAttribute('open');
  id('inventory').lastElementChild.click();await settle();
  assert.ok(dialog.open);
  id('keepCamera').click();
  assert.equal(field.value,'80, 10, 10, 70');
  id('inventory').lastElementChild.click();await settle();id('discardCamera').click();await settle();
  assert.equal(field.value,'');
  assert.equal(field.validity.valid,true);
  assert.equal(id('cameraDirty').hidden,true);
});
