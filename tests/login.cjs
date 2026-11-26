const {test} = require('node:test');
const assert = require('node:assert/strict');
const {JSDOM} = require('jsdom');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {mountRecorder} = require('./angular-fixture.js');
const layout=readFileSync(join(__dirname,'../web/static/platform/index.html'),'utf8');
const render=()=>new Promise(resolve=>setTimeout(resolve,5));

test('Angular sign-in validates autofill, prevents duplicate posts and preserves owner setup', async t=>{
  const dom=new JSDOM(layout,{runScripts:'outside-only',url:'http://fixture.invalid'});
  const w=dom.window,doc=w.document;
  t.after(()=>w.close());
  await mountRecorder(w);
  w.stillframeViews.authentication('login');await render();
  const form=doc.querySelector('#sign');
  const submit=()=>form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  let calls=[],finish;
  w.fetch=async(path,options)=>{calls.push({path,body:JSON.parse(options.body)});return new Promise(resolve=>finish=resolve);};
  submit();await render();
  assert.equal(doc.activeElement,form.elements.name);
  assert.equal(form.elements.name.getAttribute('aria-invalid'),'true');
  form.elements.name.value=' operator ';form.elements.password.value='fixture';
  submit();submit();await render();
  assert.deepEqual(calls,[{path:'/api/login',body:{name:'operator',password:'fixture'}}]);
  assert.equal(form.querySelector('button').disabled,true);
  finish({ok:false,status:401,json:async()=>({})});await render();
  assert.match(form.textContent,/username or password was not accepted/);
  assert.equal(form.querySelector('button').disabled,false);
  w.stillframeViews.authentication('setup');await render();
  assert.equal(form.elements.password.autocomplete,'new-password');
  submit();await render();
  assert.match(form.textContent,/at least 10 characters/);
  assert.equal(calls.length,1);
});

test('Account editor preserves direct and inherited grants across create and update',async t=>{
  const dom=new JSDOM(layout,{runScripts:'outside-only',url:'http://fixture.invalid'});const w=dom.window,doc=w.document;
  t.after(()=>w.close());w.matchMedia=()=>Object.assign(new w.EventTarget(),{matches:false});
  w.HTMLMediaElement.prototype.pause=w.HTMLMediaElement.prototype.load=()=>{};
  const groups=[],users=[{name:'owner',role:'owner',enabled:true,permissions:{},groups:[]}],writes=[];
  const camera={id:'cam1',name:'Fixture camera',mode:'off',permissions:['live']};
  w.fetch=async(url,opts)=>{
    const path=url.slice(5),body=opts?.method==='POST'?JSON.parse(opts.body):null;
    let result=[];
    if(path==='session')result={user:{name:'owner',role:'owner'}};
    else if(path==='cameras')result=[camera];
    else if(path==='groups'&&body){writes.push(body);result={...body,id:'g1',revision:1};groups.push(result);}
    else if(path==='groups')result=groups;
    else if((path==='users'||path==='users/update')&&body){writes.push(body);result={...body,revision:2};const i=users.findIndex(u=>u.name===body.name);if(i<0)users.push(result);else users[i]=result;}
    else if(path==='users')result=users;
    return {ok:true,json:async()=>result};
  };
  const {loadAngular}=require('./angular-fixture.js');loadAngular(w);await w.stillframeViews.start();await render();
  const id=x=>doc.getElementById(x),change=(input,value)=>{input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));};
  id('admin').click();await render();id('usersTab').click();await render();assert.equal(id('saveUser').hidden,true);
  const form=id('accountForm');id('addGroup').click();change(form.elements.name,'Team');
  doc.querySelector('#grants input[value="export"]').click();await render();
  assert.equal(doc.querySelector('#grants input[value="playback"]').checked,true);
  form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await render();
  assert.deepEqual(writes[0].permissions,{cam1:['playback','export']});
  id('addUser').click();change(form.elements.name,'operator');change(form.elements.password,'fixture-only-secret');doc.querySelector('#memberGroups input').click();
  doc.querySelector('#grants input[value="live"]').click();await render();
  assert.match(id('grants').querySelector('tbody tr').lastElementChild.textContent,/Live view, Playback, Export/);
  form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await render();
  assert.deepEqual(writes[1].groups,['g1']);assert.deepEqual(writes[1].permissions,{cam1:['live']});assert.equal(form.elements.password.value,'');
  const guard=id('switchCameraDialog');guard.showModal=()=>guard.open=true;guard.close=()=>guard.open=false;
  form.elements.enabled.click();await render();
  doc.querySelector('[data-key="group/g1"]').click();assert.equal(guard.open,true);id('keepCamera').click();assert.equal(form.elements.name.value,'operator');assert.equal(id('grants').querySelector('tbody tr').lastElementChild.textContent,'None');
  form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await render();
  assert.equal(writes[2].enabled,false);assert.equal(writes[2].revision,2);
  form.elements.enabled.click();id('cameraTab').click();assert.equal(guard.open,true);id('saveSwitchCamera').click();await render();assert.equal(writes[3].enabled,true);assert.equal(id('userAdmin').hidden,true);
  id('usersTab').click();await render();id('addGroup').click();change(form.elements.name,'Unsaved team');id('addUser').click();assert.equal(guard.open,true);id('discardCamera').click();await render();assert.equal(form.elements.name.value,'');assert.equal(writes.length,4);
});
