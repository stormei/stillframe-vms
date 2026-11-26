const {mountRecorder,loadAngular} = require('./angular-fixture.js');
// Exercise the shared clock independently of network latency and browser codecs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM } = require('jsdom');
const asset = file => readFileSync(join(__dirname,'../web/static/platform',file),'utf8');
const settle = () => new Promise(resolve=>setImmediate(resolve));

for (const size of [1,4,9]) {
  test(size+' synchronized tiles cross the Oslo fallback with one delayed decoder', async t=>{
    const dom=new JSDOM(asset('index.html'),{runScripts:'outside-only',url:'http://fixture.invalid/'});
    t.after(()=>dom.window.close());
    const adapter=await mountRecorder(dom.window);
    const w=dom.window, el=id=>w.document.getElementById(id);
    let tick=0, interval;
    w.setInterval=fn=>{interval=fn;return 1};
    Object.defineProperty(w.performance,'now',{value:()=>tick});
    const start=Date.parse('2026-10-25T02:59:55+02:00');
    const all=Array.from({length:size},(_,i)=>({id:String(i),name:'Camera '+i,permissions:['playback']}));
    let inventory=all;
    const api=async path=>{
      if(path==='cameras')return inventory;
      if(path==='views'||path.startsWith('events?'))return [];
      if(path.endsWith('/recordings'))return [{start:new Date(start-45000).toISOString(),duration:100}];
      if(path.includes('motion-history'))return {intervals:[]};
      throw Error(path);
    };
    const proto=w.HTMLMediaElement.prototype;
    Object.defineProperty(proto,'readyState',{get(){return this.dataset.delayed?'0':1}});
    proto.load=proto.pause=()=>{};
    proto.play=()=>Promise.resolve();
    let cams=all;
    
    const wall=adapter.createCameraWall({api,cameras:()=>cams,applyCameraList:list=>cams=list,enter(){},leave(){},notify:assert.fail});
    wall.openAll();await settle();await el('wallMode').click();await settle();
    assert.equal(el('wallMode').getAttribute('aria-pressed'),'true');
    el('wallMode').click();assert.equal(el('wallPlaybackKeys').hidden,false);
    // datetime-local is interpreted in the local zone, so derive the input in that zone.
    const local=new Date(start-new Date(start).getTimezoneOffset()*60000).toISOString().slice(0,19);
    el('boardDate').value=local;el('wallGoto').click();await settle();
    const videos=()=>Array.from(el('wallGrid').querySelectorAll('video'));
    assert.equal(videos().length,size);
    if(size>1)videos()[1].dataset.delayed='1';
    await el('wallPlay').click();
    tick+=11000;interval();await settle();
    for(const video of videos())delete video.dataset.delayed;
    interval();
    const times=videos().map(v=>Date.parse(new URL(v.src).searchParams.get('start'))+v.currentTime*1000);
    assert.equal(times.length,size);assert.ok(times.every(v=>Math.abs(v-(start+11000))<1));
    el('maximizeTile').click();assert.equal(videos().length,1);
    el('maximizeTile').click();assert.equal(videos().length,size);
    inventory=all.slice(1);await el('boardRefresh').click();await settle();
    assert.equal(videos().length,size-1);
    wall.stop();assert.equal(videos().length,0);
  });
}

test('Admin canvas drag, resize, assignment, retry and portable import',async t=>{
 const dom=new JSDOM(asset('index.html'),{runScripts:'outside-only',url:'http://fixture.invalid/'});
 t.after(()=>dom.window.close());
 loadAngular(dom.window);
 const w=dom.window, el=id=>w.document.getElementById(id);

 const cams=[{id:'1111111111111111',name:'Gate',permissions:['live']},{id:'2222222222222222',name:'Hall',permissions:[]}];
 let writes=[],saved=[],blob,fail=true;
 const api=async(path,data)=>{
   if(path==='users')return [{name:'operator'}];
   if(path==='cameras')return cams;
   assert.equal(path,'dashboards');
   if(!data)return saved;
   if(fail)throw Error('Unable to save.');
   writes.push(JSON.parse(JSON.stringify(data)));
   const result={id:'abc',revision:1};saved=[{...writes.at(-1),...result}];return result;
 };
 w.confirm=()=>true;w.HTMLAnchorElement.prototype.click=()=>{};
 w.URL.createObjectURL=b=>{blob=b;return 'blob:fixture'};w.URL.revokeObjectURL=()=>{};
 w.ResizeObserver=class{observe(){} disconnect(){}};
 w.eval(asset('vendor/gridstack/gridstack-all.js'));
 w.matchMedia=()=>({matches:false,addEventListener(){}});
 w.HTMLMediaElement.prototype.pause=()=>{};w.HTMLMediaElement.prototype.load=()=>{};
 w.fetch=async(url,options)=>{
   const path=url.slice(5);
   try{let data=path==='session'?{dashboardDesigner:true,user:{name:'fixture',role:'owner'}}:
     ['cameras','users','dashboards'].includes(path)?await api(path,options?.method==='POST'?JSON.parse(options.body):undefined):[];
     return {ok:true,json:async()=>data};
   }catch(error){return {ok:false,status:503,json:async()=>({error:error.message})};}
 };
 const render=()=>new Promise(resolve=>setTimeout(resolve,8));
 await w.stillframeViews.start();await render();el('admin').click();await render();el('dashboardTab').click();await render();
 const canvas=el('designCanvas');
 assert.ok(el('management').contains(canvas));assert.ok(!el('watch').contains(canvas));
 assert.equal(canvas.children.length,0);
 assert.ok(el('dashboardName').closest('.dashboardIdentity').contains(el('dashboardUsers')));
 assert.ok(!el('dashboardUsers').closest('.designProperties'));
 canvas.getBoundingClientRect=()=>({left:0,top:0,width:120,height:240});
 const transfer={setData(){}};
 el('paletteCameras').firstElementChild.dispatchEvent(Object.assign(new w.Event('dragstart'),{dataTransfer:transfer}));
 canvas.dispatchEvent(Object.assign(new w.MouseEvent('drop',{clientX:10,clientY:10}),{dataTransfer:transfer}));
 el('paletteWidgets').firstElementChild.click();el('paletteWidgets').lastElementChild.click();
 const tile=canvas.firstElementChild;
 assert.equal(tile.querySelector('iframe').getAttribute('src'),'/api/cameras/'+cams[0].id+'/grid-live/');
 assert.equal(el('paletteCameras').querySelectorAll('img').length,1);
 const frame=tile.querySelector('iframe');
 const grid=canvas.gridstack;
 grid.update(tile,{x:1,y:8});
 const key=(key,shiftKey=false)=>tile.dispatchEvent(new w.KeyboardEvent('keydown',{key,shiftKey,bubbles:true}));
 key('ArrowRight');key('ArrowDown',true);
 grid.update(tile,{w:5,h:5});
 assert.equal(tile.querySelector('iframe'),frame);
 assert.equal(w.document.activeElement,tile);
 canvas.children[1].focus();el('widgetInk').value='#ff9911';el('widgetInk').dispatchEvent(new w.Event('input'));await render();
 assert.equal(canvas.children[1].querySelector('time').style.color,'rgb(255, 153, 17)');
 el('dashboardUsers').querySelector('input').click();
 el('dashboardName').value='Patrol';el('dashboardName').dispatchEvent(new w.Event('input'));
 el('dashboardSave').click();await render();assert.match(el('dashboardStatus').textContent,/Unable/);
 assert.equal(canvas.children.length,3);
 fail=false;el('dashboardSave').click();await render();
 assert.deepEqual(writes[0].users,['operator']);assert.equal(writes[0].widgets[1].appearance.ink,'#ff9911');
 assert.deepEqual(writes[0].widgets[0],{type:'camera',camera:cams[0].id,x:2,y:8,w:5,h:5});
 el('dashboardExport').click();
 const text=await new Promise(resolve=>{const r=new w.FileReader();r.onload=()=>resolve(r.result);r.readAsText(blob)});
 const file=JSON.parse(text);assert.equal(file.users,undefined);assert.equal(file.id,undefined);
 file.widgets[0].camera='3333333333333333';
 const input=el('dashboardFile');Object.defineProperty(input,'files',{configurable:true,value:[{size:text.length,text:async()=>JSON.stringify(file)}]});
 input.dispatchEvent(new w.Event('change'));await render();assert.match(el('dashboardStatus').textContent,/1 unavailable/);
 el('dashboardSave').click();await render();assert.equal(writes[1].id,undefined);assert.deepEqual(writes[1].users,[]);
 Object.defineProperty(input,'files',{value:[{size:2,text:async()=>'{}'}]});input.dispatchEvent(new w.Event('change'));await render();
 assert.match(el('dashboardStatus').textContent,/Invalid/);
 el('dashboardNew').click();
 el('paletteCameras').firstElementChild.click();el('paletteCameras').firstElementChild.click();
 const survivor=canvas.children[1], survivorFrame=survivor.querySelector('iframe');
 canvas.firstElementChild.querySelector('.tileRemove').click();
 assert.equal(canvas.firstElementChild,survivor);assert.equal(survivor.querySelector('iframe'),survivorFrame);
 assert.equal(survivor.dataset.index,'0');
 survivor.focus();survivor.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Delete',bubbles:true}));
 assert.equal(canvas.children.length,0);assert.equal(el('canvasEmpty').hidden,false);
 assert.equal(w.document.activeElement,el('undoWidget'));
 el('undoWidget').click();assert.equal(canvas.children.length,1);assert.equal(w.document.activeElement,canvas.firstElementChild);
 el('widgetRemove').click();el('dashboardSave').click();await render();
 assert.deepEqual(writes.at(-1).widgets,[]);el('cameraTab').click();el('dashboardTab').click();await render();
 assert.equal(canvas.children.length,0);assert.equal(el('paletteCameras').children.length,cams.length);
 el('cameraTab').click();await render();
 assert.equal(canvas.gridstack,undefined);assert.equal(el('paletteCameras').children.length,0);
});

test('Assigned dashboard renders grid geometry and widgets, then closes on unassignment',async t=>{
 const dom=new JSDOM(asset('index.html'),{runScripts:'outside-only',url:'http://fixture.invalid/'});
 t.after(()=>dom.window.close());
 const adapter=await mountRecorder(dom.window);const w=dom.window,el=id=>w.document.getElementById(id);
 w.setInterval=()=>1;
 const view={id:'fixture',name:'Status desk',layout:3,columns:12,revision:1,cameras:['','',''],
 widgets:[{type:'clock',x:0,y:1,w:3,h:2},{type:'note',text:'Shift A',x:3,y:1,w:4,h:2},{type:'camera',x:0,y:3,w:6,h:3}]};
 let views=[view];const api=async p=>p==='views'?views:[];
 const wall=adapter.createCameraWall({api,cameras:()=>[],applyCameraList(){},enter(){},leave(){},notify:assert.fail});
 await wall.refreshViews();await adapter.whenStable();el('savedView').value='fixture';el('savedView').dispatchEvent(new w.Event('change'));await settle();
 const tiles=el('wallGrid').children;assert.equal(tiles.length,3);
 assert.equal(tiles[1].style.getPropertyValue('--column'),'4');assert.equal(tiles[1].querySelector('.tileBody').textContent,'Shift A');
 assert.match(tiles[0].querySelector('.tileBody').textContent,/\d/);
 assert.match(tiles[2].textContent,/Camera unavailable/);assert.equal(el('wallGrid').querySelectorAll('iframe').length,0);
 views=[{...view,layout:0,cameras:[],widgets:[]}];await wall.refreshViews();
 el('savedView').value='fixture';el('savedView').dispatchEvent(new w.Event('change'));await settle();
 assert.match(el('wallGrid').textContent,/No widgets/);assert.equal(el('wallMode').hidden,true);
 views=[];await el('boardRefresh').click();await settle();assert.equal(el('wallName').textContent,'All cameras');
 wall.stop();
});
