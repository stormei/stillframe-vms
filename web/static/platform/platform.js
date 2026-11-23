const $=id=>document.getElementById(id);
let supportsMotion=false;
let user, setup, cameras=[], selected='', editing='', generation=0, imageURL;
async function api(path,data){
 const response=await fetch('/api/'+path,data===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 const body=await response.json();
 if(response.status===401 && user) location.reload();
 if(!response.ok)throw Error(body.error||'Request failed.');
 return body;
}
function notice(message){$('message').hidden=!message;$('message').textContent=message;}
function run(action){return async e=>{e?.preventDefault();try{await action();}catch(error){notice(error.message);}};}
function node(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
function action(label,callback){const b=node('button',label);b.type='button';b.onclick=run(callback);return b;}
function option(value,text){const o=node('option',text);o.value=value;return o;}
async function session(){
 const state=await api('session');supportsMotion=state.motionRecording===true;user=state.user;setup=state.setup;
 $('identity').hidden=!user;$('gate').hidden=!!user;$('identity').textContent=user?.name||'';$('logout').hidden=!user;
 $('viewer').hidden=!user;$('admin').hidden=user?.role!=='owner';
 $('authTitle').textContent=setup?'Create the platform owner':'Sign in';$('submitLogin').textContent=setup?'Create owner account':'Sign in';
 $('sign').elements.password.minLength=setup?10:1;$('sign').elements.password.autocomplete=setup?'new-password':'current-password';
 if(user){await loadCameras();await workspace(false);}
}
async function loadCameras(){
 cameras=await api('cameras');if(!cameras.some(c=>c.id===selected))selected=cameras[0]?.id||'';
 $('inventory').replaceChildren();$('cameraSelect').replaceChildren();
 $('cameraGrid').replaceChildren();$('showGrid').hidden=cameras.length<2;
 if(!cameras.length)$('inventory').append(node('p','No cameras configured.'));
 for(const c of cameras){
  const tile=action(c.name,()=>{selected=c.id;return workspace(false,reviewing?'recordings':'live');});
  tile.dataset.camera=c.id;$('cameraGrid').append(tile);
  $('cameraSelect').append(option(c.id,c.name));
  const pick=action(c.name,()=>{selected=c.id;edit(c,false);});
  pick.dataset.camera=c.id;
  pick.append(node('small',policyText(c)));
  $('inventory').append(pick);
 }
}
function modeOf(camera){return camera?.mode||(camera?.record?'continuous':'off');}
function policyText(camera){return {motion:'Motion recording',continuous:'Continuous recording',off:'Recording off'}[modeOf(camera)]||'Recording off';}
function statusText(state){
 const parts=[state.activity,state.detector];
 if(state.lastWrite)parts.push('Last write '+new Date(state.lastWrite*1000).toLocaleTimeString());
 if(state.lastMotion)parts.push('Last motion '+new Date(state.lastMotion*1000).toLocaleTimeString());
 if(state.actualLead!=null)parts.push('Saved lead-in '+state.actualLead.toFixed(1)+' s');
 return parts.filter(Boolean).join(' · ');
}
function updateMotionForm(){
 const mode=$('edit').elements.policy.value;
 $('upgradeNotice').hidden=supportsMotion;$('motionChoice').hidden=!supportsMotion;$('testDetector').hidden=!supportsMotion;
 $('previewSetting').hidden=!supportsMotion||mode!=='continuous';
 $('motionOptions').hidden=!supportsMotion||mode==='off';
}
$('edit').addEventListener('change',updateMotionForm);
function setMedia(child){
 if(imageURL){URL.revokeObjectURL(imageURL);imageURL=null;}
 $('video').replaceChildren(child);
}
let reviewing=false;
async function workspace(admin,destination='live'){
 generation++;historyKey='';motionItems=[];stopPlayback();$('management').hidden=!admin;$('watch').hidden=admin;
 for(const id of ['viewer','admin'])$(id).setAttribute('aria-current',id===(admin?'admin':'viewer')?'page':'false');
 const camera=cameras.find(c=>c.id===selected);
 if(admin){showUserSection(false);setMedia(node('span',''));edit(camera,false);return;}
 reviewing=destination==='recordings';
 for(const tile of $('cameraGrid').children)tile.setAttribute('aria-pressed',String(tile.dataset.camera===selected));
 $('cameraSelect').value=selected;
 $('empty').hidden=!!camera;$('cameraPane').hidden=!camera;
 if(!camera)return;
 $('cameraName').textContent=camera.name;
 $('recordState').textContent=policyText(camera);
 $('checked').textContent='';
 $('state').textContent=reviewing?'Playback':'Checking source…';
 $('video').hidden=reviewing;$('playbackMessage').hidden=!reviewing;
 $('playbackMessage').textContent='Loading recordings…';
 $('backLive').disabled=!reviewing;$('live').hidden=reviewing;
 if(!reviewing)instant=Date.now();
 setMedia(node('span',''));
 await Promise.all([reviewing?null:watch(),archives()]);
}
let statusRequest=0;
async function adminStatus(camera){
 const request=statusRequest;
 const line=$('adminStatus');
 line.hidden=!camera;
 if(!camera){line.replaceChildren();return;}
 const source=node('strong','Checking source…');
 if(line.dataset.camera!==camera.id){line.replaceChildren(source);line.dataset.camera=camera.id;}
 try{
  const state=await api('cameras/'+camera.id+'/status');
  if(request!==statusRequest)return;
  source.textContent=state.source==='Receiving'?'Live':state.source;
  line.replaceChildren(source,node('span',statusText(state)||policyText(camera)),node('span','Checked '+new Date().toLocaleTimeString()));
  if(camera.mode==='continuous'&&camera.motion?.preview){
   const end=Math.floor(Date.now()/1000);
   const result=await api('cameras/'+camera.id+'/motion-history?'+new URLSearchParams({start:end-3600,end})).catch(()=>null);
   if(request===statusRequest)line.append(node('span',result?'Preview · '+Math.round(result.projectedSeconds)+' s projected in the past hour':'Preview history unavailable'));
  }
 }catch{if(request===statusRequest)line.replaceChildren(node('strong','Source status unavailable'));}
}
function edit(camera,focus=true){
 statusRequest++;adminStatus(camera);$('cameraLinks').hidden=!camera;
 for(const button of $('inventory').children)button.setAttribute('aria-pressed',String(button.dataset.camera===camera?.id));
 $('saveStatus').textContent='';
 $('connection').open=!camera;
 $('edit').hidden=false;editing=camera?.id||'';const f=$('edit').elements;
 for(const [key,value] of Object.entries({name:'',host:'',stream_path:'',port:554,channel:'101',username:'admin',days:1}))f[key].value=camera?.[key]??value;
 f.stream_path.required=false;f.password.value='';f.password.required=!editing;f.password.placeholder=editing?'Leave blank to keep saved password':'';
 f.policy.value=modeOf(camera);
 const opts=camera?.motion||{};
 for(const [key,fallback] of Object.entries({pre:5,post:20,sensitivity:50,substream:''}))f[key].value=opts[key]??fallback;
 f.masks.value=(opts.masks||[]).map(rect=>rect.join(', ')).join('\n');
 f.eventPreview.checked=!!opts.preview;updateMotionForm();
 $('testDetector').disabled=!editing;$('detectorResult').textContent='';$('test').disabled=!editing;$('testResult').textContent='';$('formTitle').textContent=editing?'Configure '+camera.name:'Add camera';
 $('saveCamera').textContent=editing?'Save changes':'Add camera';if(focus)f.name.focus();
}
async function watch(){
 const g=generation,c=cameras.find(c=>c.id===selected);
 $('empty').hidden=!!c;$('cameraPane').hidden=!c;
 if(!c)return;
 $('cameraName').textContent=c.name;$('state').textContent='Checking source…';
 setMedia(node('span','Checking camera connection…'));
 let s;
 try{s=await api('cameras/'+c.id+'/status');}
 catch{s={source:'Source status unavailable'};}
 if(g!==generation||reviewing||$('video').querySelector('img'))return;
 $('state').textContent=s.source==='Receiving'?'Live':s.source;
 $('recordState').textContent=statusText(s)||policyText(c);
 $('checked').textContent='Checked '+new Date().toLocaleTimeString();
 $('live').hidden=s.source==='Receiving';
 if(s.source==='Receiving')live();
 else if(s.source==='Media service unreachable')setMedia(node('span','Start Stillframe’s media service with Start-Stillframe.command, then select Live video to retry.'));
 else if(s.source==='Waiting for camera')setMedia(node('span','The recorder is running and waiting for camera video. Select Live video to retry.'));
 else setMedia(node('span',s.source+'. Use Refresh snapshot to check the camera separately.'));

}
function live(){const f=document.createElement('iframe');f.title='Live camera player';f.src='/api/cameras/'+selected+'/live/';setMedia(f);}
let historyKey='',motionItems=[],historySerial=0;
let intervals=[], instant=null, playbackBase=0, playbackEnd=0, archiveRequest=0;
const recorded=$('recordedVideo');
function localValue(ms){
 const time=new Date(ms);
 return new Date(ms-time.getTimezoneOffset()*60000).toISOString().slice(0,19);
}
function stopPlayback(){
 recorded.onended=null;recorded.ontimeupdate=null;recorded.onerror=null;
 recorded.pause();recorded.removeAttribute('src');recorded.load();recorded.hidden=true;
}
function clipURL(start,end){
 return '/api/cameras/'+selected+'/clip?'+new URLSearchParams({start:new Date(start).toISOString(),duration:String((end-start)/1000)});
}
function syncCursor(){
 $('playTime').textContent=new Date(instant).toLocaleTimeString();
 $('scrubber').value=Math.floor(instant/1000);
}
async function loadHistory(start,end){
 if(!supportsMotion)return;
 const key=selected+'-'+start;
 if(historyKey===key)return;
 historyKey=key;motionItems=[];const serial=++historySerial;
 $('eventList').replaceChildren();$('eventSummary').textContent='';
 try{
  const result=await api('cameras/'+selected+'/motion-history?'+new URLSearchParams({start:start/1000,end:end/1000}));
  if(serial!==historySerial||historyKey!==key)return;
  motionItems=result.intervals;
  const events=motionItems.filter(r=>['motion','preview'].includes(r.kind));
  $('eventSummary').textContent=motionItems.length?'This hour · '+events.length+' event intervals'+(events.some(r=>r.kind==='preview')?' · '+Math.round(result.projectedSeconds)+' s projected in preview':''):'';
  for(const row of events){
   const t=Math.max(start,row.start*1000);
   const span=intervals.find(s=>s.end>t && s.start<row.end*1000);
   const b=action((row.kind==='preview'?'Preview':'Motion')+' · '+new Date(t).toLocaleTimeString(),()=>seek(Math.max(t,span.start)));
   b.disabled=!span;$('eventList').append(b);
  }
  drawTrack();
  if(reviewing&&!intervals.some(r=>r.start<=instant&&instant<r.end))showGap(instant);
 }catch{if(historyKey===key)$('eventSummary').textContent='Motion history unavailable. Refresh recordings to retry.';}
}
function drawTrack(){
 const hour=new Date(instant);hour.setMinutes(0,0,0);
 const start=hour.getTime(),end=start+3600000;
 $('scrubber').min=start/1000;$('scrubber').max=end/1000-1;
 $('leftTime').textContent=hour.toLocaleTimeString();$('rightTime').textContent=new Date(end).toLocaleTimeString();
 $('coverage').replaceChildren();
 loadHistory(start,end);
 for(const row of motionItems){
  const left=Math.max(start,row.start*1000),right=Math.min(end,row.end*1000);
  if(right<=left)continue;
  const bar=node('i','');bar.className=row.kind.includes('outage')||row.kind.includes('unknown')?'outage':row.kind==='monitored'?'monitored':'event';
  bar.title=row.kind+' · '+new Date(left).toLocaleTimeString();bar.style.left=(left-start)/36000+'%';bar.style.width=(right-left)/36000+'%';$('coverage').append(bar);
 }
 for(const span of intervals){
  const left=Math.max(start,span.start),right=Math.min(end,span.end);
  if(left>=right)continue;
  const bar=node('span','');bar.style.left=(left-start)/36000+'%';bar.style.width=(right-left)/36000+'%';
  bar.title=new Date(left).toLocaleTimeString()+' – '+new Date(right).toLocaleTimeString();$('coverage').append(bar);
 }
 syncCursor();
}
function showGap(time){
  const h=motionItems.find(r=>r.start*1000<=time&&time<r.end*1000&&r.kind!=='motion'&&r.kind!=='preview');
  $('archiveStatus').textContent=h?(h.kind==='monitored'?'Monitored · no retained footage':h.kind):'No footage · monitoring status unknown';
}
function seek(time){
 if(!Number.isFinite(time))throw Error('Choose a valid local date and time.');
 reviewing=true;setMedia(node('span',''));$('video').hidden=true;$('checked').textContent='';
 $('state').textContent='Playback';$('backLive').disabled=false;
 stopPlayback();instant=time;$('jumpTime').value=localValue(time);drawTrack();
 const span=intervals.find(s=>s.start<=time && time<s.end);
 $('playbackMessage').hidden=!!span;$('playbackMessage').textContent='No footage at this time';
 if(!span){
  showGap(time);return;
 }
 playbackBase=time;playbackEnd=Math.min(time+60000,span.end);
 recorded.hidden=false;recorded.src=clipURL(time,playbackEnd);
 $('archiveStatus').textContent='Recorded footage · '+new Date(time).toLocaleDateString();
 recorded.ontimeupdate=()=>{
  instant=Math.min(playbackEnd,playbackBase+recorded.currentTime*1000);
  if(instant/1000>Number($('scrubber').max))drawTrack();else syncCursor();
 };
 recorded.onended=()=>seek(playbackEnd);
 recorded.onerror=()=>{$('archiveStatus').textContent='Playback failed. Refresh recordings and retry this time.';};
 recorded.play().catch(()=>{});
}
async function archives(g=generation){
 historyKey='';const request=++archiveRequest;
 const controls=['jump','scrubber','markStart','markEnd','exportClip','reviewClip'];
 controls.forEach(id=>$(id).disabled=true);
 $('clipStart').value='';$('clipEnd').value='';
 $('leftTime').textContent='';$('rightTime').textContent='';$('playTime').textContent='';
 $('timeTrack').hidden=true;$('coverage').hidden=true;
 $('refresh').textContent='Refresh recordings';
 intervals=[];stopPlayback();$('coverage').replaceChildren();$('archiveStatus').textContent='Loading recordings…';
 try{
  const list=await api('cameras/'+selected+'/recordings');
  if(g!==generation||request!==archiveRequest)return;
  intervals=list.map(s=>({start:Date.parse(s.start),end:Date.parse(s.start)+s.duration*1000})).sort((a,b)=>a.start-b.start);
  controls.forEach(id=>$(id).disabled=false);
  $('timeTrack').hidden=false;$('coverage').hidden=false;
  const latest=intervals[intervals.length-1];
  const time=reviewing?(instant??(latest?Math.max(latest.start,Math.floor(latest.end/1000)*1000-120000):Date.now())):Date.now();
  if(reviewing)seek(time);
  else {instant=time;drawTrack();$('jumpTime').value=localValue(time);$('archiveStatus').textContent='';}
  if(!intervals.length)$('archiveStatus').textContent='No recordings for this camera.';
  $('clipStart').value=localValue(Math.ceil(time/1000)*1000);$('clipEnd').value=localValue(Math.ceil(time/1000)*1000+120000);
 }catch(error){if(g===generation&&request===archiveRequest){$('archiveStatus').textContent=error.message;$('refresh').textContent='Retry recordings';if(reviewing){$('playbackMessage').hidden=false;$('playbackMessage').textContent='Recordings unavailable';}}}
}
function chosenClip(){
 const start=$('clipStart').value?Date.parse($('clipStart').value):NaN,end=Date.parse($('clipEnd').value);
 if(!(end>start && end-start<=3600000))throw Error('Choose a clip longer than zero and up to one hour.');
 if(!intervals.some(s=>s.start<=start && end<=s.end))throw Error('Both marks must fall within one continuous recorded interval.');
 return clipURL(start,end);
}
$('jump').onclick=run(()=>seek(Date.parse($('jumpTime').value)));
$('scrubber').onchange=run(()=>seek(Number($('scrubber').value)*1000));
$('markStart').onclick=()=>{$('clipStart').value=localValue(instant);};
$('markEnd').onclick=()=>{$('clipEnd').value=localValue(instant);};
$('showGrid').onclick=()=>{const grid=$('cameraGrid');grid.hidden=!grid.hidden;$('showGrid').setAttribute('aria-expanded',String(!grid.hidden));};
$('viewSelected').onclick=run(()=>workspace(false));
$('recordSelected').onclick=run(()=>{instant=null;return workspace(false,'recordings');});
$('backLive').onclick=run(()=>workspace(false));
$('replay').onclick=run(()=>{instant=Date.now()-30000;return workspace(false,'recordings');});
$('exportClip').onclick=run(()=>{
 const link=document.createElement('a');link.href=chosenClip();
 link.download=cameras.find(c=>c.id===selected).name+'-'+$('clipStart').value.replaceAll(':','-')+'.mp4';link.click();
});
$('reviewClip').onclick=run(()=>window.open('/review?'+new URLSearchParams({source:chosenClip(),name:cameras.find(c=>c.id===selected).name}),'_blank','noopener'));
$('sign').onsubmit=run(async()=>{await api(setup?'setup':'login',Object.fromEntries(new FormData($('sign'))));$('sign').reset();notice('');await session();});
$('logout').onclick=run(async()=>{await api('logout',{});location.reload();});
$('viewer').onclick=run(()=>workspace(false));$('admin').onclick=run(()=>workspace(true));
$('cameraSelect').onchange=run(()=>{selected=$('cameraSelect').value;return workspace(false,reviewing?'recordings':'live');});
$('browse').onclick=run(()=>{instant=null;return workspace(false,'recordings');});
$('cancelEdit').onclick=()=>{edit(cameras.find(c=>c.id===selected),false);$('add').focus();};
$('live').onclick=run(()=>workspace(false));$('refresh').onclick=run(()=>archives());$('add').onclick=run(async()=>{edit(null);});
$('preview').onclick=run(async()=>{const g=generation;const resp=await fetch('/api/cameras/'+selected+'/snapshot',{cache:'no-store'});if(!resp.ok)throw Error((await resp.json()).error);const blob=await resp.blob();if(g!==generation)return;reviewing=false;stopPlayback();$('video').hidden=false;$('playbackMessage').hidden=true;$('backLive').disabled=false;$('state').textContent='Snapshot';$('checked').textContent='';const img=new Image();img.alt='Snapshot fetched at '+new Date().toLocaleTimeString();setMedia(img);imageURL=URL.createObjectURL(blob);img.src=imageURL;notice(img.alt);});
$('edit').onsubmit=run(async()=>{
 const data=Object.fromEntries(new FormData($('edit')));
 const fields=$('edit').elements;
 data.mode=fields.policy.value;data.record=data.mode==='continuous';data.id=editing||null;
 const masks=fields.masks.value.trim();
 data.motion={pre:Number(fields.pre.value),post:Number(fields.post.value),sensitivity:Number(fields.sensitivity.value),
              substream:fields.substream.value,preview:fields.eventPreview.checked,
              masks:masks?masks.split(/\n/).map(line=>line.trim().split(/[ ,]+/).map(Number)):[]};
 for(const k of ['pre','post','sensitivity','substream','eventPreview','masks','policy'])delete data[k];
 if($('saveCamera').disabled)return;
 const revision=statusRequest;
 $('saveCamera').disabled=true;
 try{
  const result=await api('cameras',data);
  if(revision===statusRequest && !$('management').hidden){
   selected=result.id;editing=result.id;
  }
  await loadCameras();
  $('cameraSelect').value=selected;
  if(revision!==statusRequest || $('management').hidden)return;
  edit(cameras.find(c=>c.id===selected),false);
  $('saveStatus').textContent=data.id?'Camera settings saved.':'Camera added.';
 }catch(error){if(revision===statusRequest){$('saveStatus').textContent=error.message;$('saveCamera').textContent='Retry save';}}
 finally{$('saveCamera').disabled=false;}
});
$('test').onclick=run(async()=>{
 const revision=statusRequest;
 $('testResult').textContent='Testing saved connection…';$('test').disabled=true;
 try{
  const result=await api('cameras/'+editing+'/test',{});
  if(revision===statusRequest)$('testResult').textContent='RTSP: '+result.rtsp+'. Snapshot: '+result.snapshot+'.';
 }catch(error){if(revision===statusRequest)$('testResult').textContent=error.message;}
 finally{if(revision===statusRequest)$('test').disabled=false;}
});
$('testDetector').onclick=run(async()=>{
 const camera=editing;await api('cameras/'+camera+'/detector-test',{});
 if(editing===camera){$('detectorResult').textContent='Detector test active for 90 seconds. Move through the scene and check Last motion above.';await adminStatus(cameras.find(c=>c.id===camera));}
});
let polling=false;
setInterval(async()=>{
 if(!user||document.hidden||polling)return;
 polling=true;const g=generation;
 try{
  if(!$('management').hidden && !$('cameraAdmin').hidden && editing)await adminStatus(cameras.find(c=>c.id===editing));
  else if(!$('watch').hidden && selected && !reviewing){
   const state=await api('cameras/'+selected+'/status');
   if(g===generation&&!reviewing){$('recordState').textContent=statusText(state)||policyText(cameras.find(c=>c.id===selected));$('checked').textContent='Checked '+new Date().toLocaleTimeString();if(!$('video').querySelector('img'))$('state').textContent=state.source==='Receiving'?'Live':state.source;}
  }
 }catch{if(g===generation)$('recordState').textContent='Status unavailable';}
 finally{polling=false;}
},4000);
let accounts = [], grantCameras = [], activeAccount = null;
const accountForm = $('accountForm');
function showUserSection(open) {
 $('cameraAdmin').hidden = open;
 $('userAdmin').hidden = !open;
 $('cameraTab').setAttribute('aria-pressed', String(!open));
 $('usersTab').setAttribute('aria-pressed', String(open));
}
function editAccount(account) {
 activeAccount = account;
 const owner = account?.role === 'owner';
 const fields = accountForm.elements;
 accountForm.reset();
 accountForm.hidden = false;
 fields.name.value = account?.name ?? '';
 fields.name.readOnly = !!account;
 fields.password.required = !account;
 fields.enabled.checked = account?.enabled ?? true;
 $('enabledLabel').hidden = !account || owner;
 $('accountPasswordLabel').hidden = owner;
 $('accountPasswordText').textContent = account ? 'Reset password (optional)' : 'Password';
 $('accountTitle').textContent = account ? account.name : 'New viewer';
 $('saveUser').hidden = owner;
 $('accountHelp').textContent = owner ? 'Owner · All cameras and administration' :
   'Selected cameras allow live view, recordings and export. Disabling access or resetting the password signs this viewer out.';
 $('grants').replaceChildren();
 for (const camera of grantCameras) {
   const label = node('label', '');
   label.className = 'check';
   const box = document.createElement('input');
   box.type = 'checkbox'; box.value = camera.id;
   box.checked = owner || !!account?.cameras.includes(camera.id); box.disabled = owner;
   label.append(box, document.createTextNode(camera.name)); $('grants').append(label);
 }
 if (!grantCameras.length) $('grants').textContent = 'No cameras configured.';
 for (const button of $('accounts').children) button.setAttribute('aria-pressed', String(button.dataset.name === account?.name));
 $('accountStatus').textContent = ''; $('reloadUsers').hidden = true;
}
async function loadAccounts(name) {
 $('userAdmin').inert = true;
 try {
   accounts = await api('users');
   grantCameras = await api('cameras');
   $('accounts').replaceChildren();
   for (const account of accounts) {
     const pick = action(account.name, () => editAccount(account));
     pick.dataset.name = account.name;
     pick.append(node('small', account.role === 'owner' ? 'Owner' : account.enabled ? 'Viewer · Enabled' : 'Viewer · Disabled'));
     $('accounts').append(pick);
   }
   editAccount(accounts.find(a => a.name === name) ?? accounts[0]);
   return true;
 } catch (error) {
   $('accountStatus').textContent = error.message;
   $('reloadUsers').hidden = false;
   return false;
 } finally { $('userAdmin').inert = false; }
}
$('cameraTab').onclick = () => showUserSection(false);
$('usersTab').onclick = async () => { if (!$('userAdmin').hidden && $('userAdmin').inert) return; showUserSection(true); await loadAccounts(activeAccount?.name); };
$('reloadUsers').onclick = () => loadAccounts(activeAccount?.name);
$('addUser').onclick = () => { editAccount(null); accountForm.elements.name.focus(); };
accountForm.onsubmit = async event => {
 event.preventDefault();
 const fields = accountForm.elements;
 const data = {name: fields.name.value.trim(), cameras: [...$('grants').querySelectorAll('input:checked')].map(box => box.value)};
 if (fields.password.value) data.password = fields.password.value;
 if (activeAccount) Object.assign(data, {revision: activeAccount.revision, enabled: fields.enabled.checked});
 $('userAdmin').inert = true;
 try {
   await api(activeAccount ? 'users/update' : 'viewers', data);
   fields.password.value = '';
   if (await loadAccounts(data.name)) $('accountStatus').textContent = 'Viewer saved.';
 } catch (error) {
   $('accountStatus').textContent = error.message;
   $('reloadUsers').hidden = false;
 } finally { $('userAdmin').inert = false; $('saveUser').focus(); }
};
$('identity').onclick = () => $('passwordDialog').showModal();
$('closePassword').onclick = () => $('passwordDialog').close();
$('passwordDialog').onclose = () => { $('ownPassword').reset(); $('passwordStatus').textContent = ''; $('identity').focus(); };
$('ownPassword').onsubmit = async event => {
 event.preventDefault();
 try {
   await api('password', Object.fromEntries(new FormData($('ownPassword'))));
   location.reload();
 } catch (error) { $('passwordStatus').textContent = error.message; }
};
run(session)();

const discoveryForm=$('discover');
function clearDiscovery(){
 $('discovered').replaceChildren();
 $('import').hidden=true;
 $('searchStatus').textContent='';
}
discoveryForm.oninput=clearDiscovery;
discoveryForm.onsubmit=run(async()=>{
 clearDiscovery();
 const query=Object.fromEntries(new FormData(discoveryForm));
 const inputs=[...discoveryForm.elements];
 inputs.forEach(input=>input.disabled=true);
 $('searchStatus').textContent='Searching the selected addresses…';
 try{
  const found=await api('discover',query);
  for(const camera of found){
   const known=cameras.some(c=>c.host===camera.host && c.port===554 && c.channel==='101');
   const label=node('label','');label.className='check';
   const box=document.createElement('input');box.type='checkbox';
   const rejected=camera.status==='wrong_credentials';
   box.disabled=known||rejected;
   box.value=camera.host;box.dataset.name=camera.name;
   label.append(box,document.createTextNode([camera.name,camera.host,camera.model,known?'Already added':''].filter(Boolean).join(' · ')));
   if(rejected){const badge=node('span','Wrong credentials');badge.className='credentialWarning';label.append(badge);}
   if(camera.status==='stream_path_required' && !known){
    box.disabled=true;
    label.append(document.createTextNode('Stream path required'));
    const configure=action('Configure stream',()=>{
     edit(null);
     const fields=$('edit').elements;
     fields.name.value=camera.name;fields.host.value=camera.host;
     fields.username.value=discoveryForm.elements.username.value;
     fields.password.value=discoveryForm.elements.password.value;
     fields.stream_path.required=true;fields.stream_path.focus();
    });
    $('discovered').append(label,configure);
   }else $('discovered').append(label);
  }
  $('searchStatus').textContent=found.length?found.length+' found.'+(found.some(c=>c.status==='wrong_credentials')?' Update the login and search again for flagged addresses.':''):'No cameras responded. Check the IP range, ONVIF discovery setting and network interface.';
  $('import').hidden=!$('discovered').querySelector('input:enabled');
 }catch(error){$('searchStatus').textContent=error.message;}
 finally{inputs.forEach(input=>input.disabled=false);}
});
$('import').onclick=run(async()=>{
 const chosen=[...$('discovered').querySelectorAll('input:checked:enabled')];
 if(!chosen.length){$('searchStatus').textContent='Select at least one camera.';return;}
 const {username,password}=Object.fromEntries(new FormData(discoveryForm));
 const controls=[...discoveryForm.elements,...$('discovered').querySelectorAll('input:enabled'),$('import')];
 controls.forEach(input=>input.disabled=true);
 let count=0;
 const failures=[];
 for(const box of chosen){
  try{
   await api('cameras',{name:box.dataset.name,host:box.value,username,password,port:554,channel:'101',days:1,record:false});
   box.checked=false;box.dataset.added='true';box.parentNode.append(' · Imported');count++;
  }catch(error){failures.push(box.value+' — '+error.message);}
 }
 controls.forEach(input=>input.disabled=input.dataset.added==='true');
 $('import').hidden=!$('discovered').querySelector('input:enabled');
 $('searchStatus').textContent=count+' imported. '+failures.join(' ');
 if($('import').hidden)discoveryForm.elements.password.value='';
 await loadCameras();if(!editing && count)edit(cameras.find(c=>c.id===selected),false);
});
