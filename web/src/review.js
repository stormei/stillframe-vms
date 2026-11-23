// The same controller runs in the SvelteKit route and the portable offline page.
export function mountReview(demoURL, initialSource) {
  const el = id => document.getElementById(id);
  const player = el('player'), surface = el('surface');
  const sources = [initialSource ?? {name:'Workshop bench', url:demoURL, demo:true}];
  const cleanups = [];
  const listen = (node, type, fn) => {
    node.addEventListener(type, fn);
    cleanups.push(() => node.removeEventListener(type, fn));
  };
  let selected, region, drag, run, loading = false;
  const format = t => new Date(Math.max(0,t || 0)*1000).toISOString().slice(t>=3600?11:14,19);
  const clamp = n => Math.max(0, Math.min(1,n));
  const say = message => { el('status').textContent = message; };
  const defaultRegion = () => selected?.demo ? [.36,.55,.28,.26] : [.25,.25,.5,.5];
  try {
    const lead=localStorage.getItem('stillframe.lead');
    if(['1','2','5'].includes(lead))el('lead').value=lead;
  } catch { /* The standalone viewer also works with storage disabled. */ }
  listen(el('lead'),'change',()=>{
    try {localStorage.setItem('stillframe.lead',el('lead').value);el('prefsStatus').textContent='Saved for this browser.';}
    catch {el('prefsStatus').textContent='Applied for this session.';}
  });
  const fields = ['Left','Top','Width','Height'].map((label,i) => {
    const wrapper=document.createElement('label'), input=document.createElement('input');
    wrapper.textContent=label+' (%)';input.type='number';input.min='0';input.max='100';
    wrapper.append(input);el('coords').append(wrapper);
    listen(input,'change',()=>{cancel();region[i]=clamp(Number(input.value)/100);draw();clearResults();});
    return input;
  });
  function draw() {
    region[0]=Math.min(.98,region[0]);region[1]=Math.min(.98,region[1]);
    region[2]=Math.max(.02,Math.min(1-region[0],region[2]));
    region[3]=Math.max(.02,Math.min(1-region[1],region[3]));
    ['left','top','width','height'].forEach((key,i)=>{
      el('rect').style[key]=(region[i]*100)+'%';fields[i].value=String(Math.round(region[i]*100));
    });
  }
  function fit() {
    if(!player.videoWidth)return;
    const box=surface.parentElement.getBoundingClientRect();
    const ratio=Math.min(box.width/player.videoWidth,box.height/player.videoHeight);
    surface.style.width=player.videoWidth*ratio+'px';surface.style.height=player.videoHeight*ratio+'px';
  }
  const observer=new ResizeObserver(fit);observer.observe(surface.parentElement);
  function workspace(admin) {
    el('view').hidden=admin;el('manage').hidden=!admin;
    el('sources').setAttribute('aria-selected',String(admin));el('viewer').setAttribute('aria-selected',String(!admin));
    if(admin)player.pause();else requestAnimationFrame(fit);
  }
  function clearResults(){el('cards').textContent='Select a region and run a search to see before-and-after frames.';el('count').textContent='';}
  function cancel(){run?.abort();}
  function open(source) {
    cancel();selected=source;loading=true;player.pause();player.src=source.url;
    region=defaultRegion();draw();clearResults();workspace(false);
    el('title').textContent=source.name;el('tag').textContent=source.demo?'DEMO RECORDING':'LOCAL RECORDING';
    el('search').disabled=true;say('Loading recording…');player.load();
  }
  function catalog() {
    el('catalog').replaceChildren();
    sources.forEach(s=>{
      const row=document.createElement('div'),name=document.createElement('span'),button=document.createElement('button');
      row.className='source';name.textContent=s.name;button.textContent='Review';button.onclick=()=>open(s);
      row.append(name,button);el('catalog').append(row);
    });
  }
  listen(player,'loadedmetadata',()=>{
    if(!Number.isFinite(player.duration)){say('This recording has no seekable duration. Open a finalized video file.');return;}
    fit();el('time').max=String(player.duration);el('length').textContent=format(player.duration);
    el('details').textContent=player.videoWidth+' × '+player.videoHeight+'  ·  '+(selected.demo?'Generated workshop fixture':'Local file');
    player.currentTime=selected.demo?15:Math.max(0,player.duration-.15);
  });
  listen(player,'loadeddata',()=>{if(loading && Number.isFinite(player.duration)){loading=false;el('search').disabled=false;say('Reference is the current frame.');}});
  listen(player,'error',()=>{cancel();el('search').disabled=true;say('The browser could not decode this recording. Try H.264 MP4 or VP9 WebM.');});
  listen(player,'timeupdate',()=>{el('clock').textContent=format(player.currentTime);el('time').value=String(player.currentTime);});
  listen(player,'play',()=>{el('play').textContent='Ⅱ Pause';});
  listen(player,'pause',()=>{el('play').textContent='▶ Play';});
  listen(el('play'),'click',()=>{if(player.paused)player.play().catch(()=>say('Playback unavailable.'));else player.pause();});
  listen(el('time'),'input',()=>{player.pause();player.currentTime=Number(el('time').value);});
  listen(el('sources'),'click',()=>workspace(true));listen(el('viewer'),'click',()=>workspace(false));
  for(const id of ['import','import2'])listen(el(id),'click',()=>el('file').click());
  listen(el('file'),'change',()=>{
    const file=el('file').files[0];if(!file)return;
    const source={name:file.name,url:URL.createObjectURL(file),demo:false};
    sources.push(source);catalog();open(source);el('file').value='';
  });
  const point=e=>{const r=surface.getBoundingClientRect();return [clamp((e.clientX-r.left)/r.width),clamp((e.clientY-r.top)/r.height)];};
  listen(surface,'pointerdown',e=>{if(e.button!==0)return;player.pause();cancel();drag=point(e);surface.setPointerCapture(e.pointerId);});
  listen(surface,'pointermove',e=>{if(!drag)return;const [x,y]=point(e);region=[Math.min(x,drag[0]),Math.min(y,drag[1]),Math.abs(x-drag[0]),Math.abs(y-drag[1])];draw();clearResults();});
  for(const type of ['pointerup','pointercancel','lostpointercapture'])listen(surface,type,()=>{drag=null;});
  listen(el('reset'),'click',()=>{cancel();region=defaultRegion();draw();clearResults();});
  listen(el('cancel'),'click',cancel);
  function waitMedia(v,event,signal,action) {
    return new Promise((resolve,reject)=>{
      const finish=error=>{clearTimeout(timer);v.removeEventListener(event,ok);v.removeEventListener('error',bad);signal.removeEventListener('abort',abort);error?reject(error):resolve();};
      const ok=()=>finish(),bad=()=>finish(new Error('Could not decode frame.')),abort=()=>finish(new DOMException('Cancelled','AbortError'));
      const timer=setTimeout(bad,10000);
      v.addEventListener(event,ok);v.addEventListener('error',bad);signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)abort();else action();
    });
  }
  async function search() {
    if(run)return;player.pause();const ref=player.currentTime, span=Number(el('range').value),start=span?Math.max(0,ref-span):0;
    if(ref-start<3){say('Choose a reference at least three seconds into the recording.');return;}
    const job=new AbortController();run=job;
    const v=document.createElement('video');v.muted=true;v.preload='auto';
    const box=[...region],canvas=document.createElement('canvas');canvas.width=32;canvas.height=24;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    async function seek(t){
      if(job.signal.aborted)throw new DOMException('Cancelled','AbortError');
      if(v.readyState>=2 && Math.abs(v.currentTime-t)<.001)return;
      await waitMedia(v,'seeked',job.signal,()=>{v.currentTime=t;});
    }
    function pixels(){ctx.drawImage(v,box[0]*v.videoWidth,box[1]*v.videoHeight,box[2]*v.videoWidth,box[3]*v.videoHeight,0,0,32,24);return ctx.getImageData(0,0,32,24).data;}
    async function thumb(t){await seek(t);const c=document.createElement('canvas');c.width=240;c.height=Math.round(240*v.videoHeight/v.videoWidth);const g=c.getContext('2d');g.drawImage(v,0,0,c.width,c.height);g.strokeStyle='#d0f597';g.strokeRect(box[0]*c.width,box[1]*c.height,box[2]*c.width,box[3]*c.height);return c.toDataURL('image/jpeg',.75);}
    el('cancel').hidden=false;el('search').disabled=true;el('progress').hidden=false;el('progress').value=0;
    el('cards').textContent='Reviewing the selected region…';el('count').textContent='';say('Comparing decoded frames…');
    try {
      await waitMedia(v,'loadeddata',job.signal,()=>{v.src=selected.url;v.load();});
      await seek(ref);const target=pixels();const samples=[];
      const step=Math.max(.5,(ref-start)/480);
      for(let t=start;t<=ref+.001;t+=step){
        await seek(t);const frame=pixels();let diff=0;
        for(let i=0;i<frame.length;i+=4)diff+=Math.abs(frame[i]-target[i])+Math.abs(frame[i+1]-target[i+1])+Math.abs(frame[i+2]-target[i+2]);
        samples.push({t,d:diff/(32*24*3)});el('progress').value=(t-start)/(ref-start);
      }
      const ranked=rankChanges(samples,step);
      const cards=[];
      for(const hit of ranked){
        const row=document.createElement('article');
        for(const [label,t] of [['Before',Math.max(start,hit.t-step)],['After',Math.min(ref,hit.t+step)]]){
          const fig=document.createElement('figure'),img=document.createElement('img'),cap=document.createElement('figcaption');
          img.src=await thumb(t);img.alt=label+' frame';cap.textContent=label+' · '+format(t);fig.append(img,cap);row.append(fig);
        }
        const b=document.createElement('button');b.textContent='▶ Review '+format(hit.t);b.onclick=()=>{player.currentTime=Math.max(0,hit.t-Number(el('lead').value));player.play().catch(()=>{});};row.append(b);cards.push(row);
      }
      el('cards').replaceChildren(...cards);if(!cards.length)el('cards').textContent='No lasting match found in this region and time range.';
      el('count').textContent=String(cards.length);say('Search complete · '+samples.length+' frames compared.');
    }catch(e){if(!loading){say(e.name==='AbortError'?'Search cancelled.':e.message);clearResults();}}
    finally{v.removeAttribute('src');v.load();run=null;el('search').disabled=loading||!!player.error;el('cancel').hidden=true;el('progress').hidden=true;}
  }
  listen(el('search'),'click',search);catalog();open(sources[0]);
  return ()=>{cancel();observer.disconnect();cleanups.forEach(f=>f());sources.filter(s=>!s.demo).forEach(s=>URL.revokeObjectURL(s.url));};
}

export function rankChanges(samples,step){
  const result=[];
  for(let i=3;i+2<samples.length;i++){
    const before=samples.slice(i-3,i).map(s=>s.d);
    const after=samples.slice(i,i+3).map(s=>s.d);
    const improvement=Math.min(...before)-Math.max(...after);
    if(improvement>10 && Math.max(...after)<22)result.push({t:samples[i].t,score:improvement});
  }
  const chosen=[];
  for(const item of result.sort((a,b)=>b.score-a.score)){
    if(chosen.every(c=>Math.abs(c.t-item.t)>3*step))chosen.push(item);
    if(chosen.length===3)break;
  }
  return chosen;
}
