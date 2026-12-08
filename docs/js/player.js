import { $, reduceMotion } from './dom.js';
import { files, steps } from './demo-data.js';

export function initPlayer(){
const reduce=reduceMotion;let i=0,playing=!reduce,timer=null,lastCur=null;
const icon=p=>p?'<svg viewBox="0 0 16 16" fill="currentColor"><rect x="3" y="2" width="3.5" height="12" rx="1"/><rect x="9.5" y="2" width="3.5" height="12" rx="1"/></svg>':'<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5v11l9.5-5.5z"/></svg>';
const counts=f=>(f.p?'<span class="p">+'+f.p+'</span>':'')+(f.m?' <span class="m">−'+f.m+'</span>':'');
function render(k,animate){
  const s=steps[k],prev=k?steps[k-1].f:[];
  $('tl').innerHTML=steps.slice(0,k+1).map((x,j)=>animate&&j==k&&x.t?'<div class="new">'+x.t+'</div>':x.t).join('')+'<span class="cur"></span>';
  const cur=s.f[s.f.length-1];
  $('rows').innerHTML=s.f.length?s.f.map(id=>{const f=files[id],isNew=animate&&!prev.includes(id);
    return `<div class="row${id==cur?' sel':''}${isNew?' tr in':''}"><span class="g g${f.g}">${f.g}</span><span class="n">${f.n}</span><span class="c">${counts(f)}</span></div>`}).join(''):'<div class="empty">No changes yet</div>';
  const m=$('main');m.classList.remove('swap');if(animate&&cur!==lastCur){void m.offsetWidth;m.classList.add('swap')}lastCur=cur;
  if(cur){const f=files[cur];$('main').innerHTML=`<div class="fh"><span class="g g${f.g}">${f.g}</span><span><span class="d">${f.dir}</span>${f.n}</span><span class="c">${counts(f)}</span></div><div class="code">${f.diff}</div>`}
  else $('main').innerHTML='<div class="clean"><b>Working tree clean</b>Changes show up here as they\'re written</div>';
  const P=s.f.reduce((a,id)=>a+files[id].p,0),M=s.f.reduce((a,id)=>a+files[id].m,0);
  $('sf').textContent=s.f.length+(s.f.length==1?' file':' files');
  $('sc').innerHTML=s.f.length?`<span class="p">+${P}</span> <span class="m">−${M}</span>`:'';
  if(animate&&s.f.length>prev.length){const lv=$('live');lv.classList.remove('tick');void lv.offsetWidth;lv.classList.add('tick')}
  $('sc2').value=k;$('cap').textContent=s.cap;
}
function setPlay(p){playing=p;$('pp').innerHTML=icon(p);$('pp').setAttribute('aria-label',p?'Pause':'Play');clearInterval(timer);if(p)timer=setInterval(()=>{i=(i+1)%steps.length;render(i,true)},2100)}
$('pp').addEventListener('click',()=>{if(!playing&&i==steps.length-1){i=0;render(0,false)}setPlay(!playing)});
$('sc2').addEventListener('input',e=>{const k=+e.target.value;setPlay(false);render(k,k==i+1);i=k});
if(playing){render(0,false);setPlay(true)}else{i=steps.length-1;render(i,false);setPlay(false)}
}
