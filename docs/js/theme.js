import { $, reduceMotion } from './dom.js';

/* light/dark switch; the saved choice is applied early by theme-init.js */
export function initTheme(){
const root=document.documentElement,mq=matchMedia('(prefers-color-scheme: dark)');
const isDark=()=>root.dataset.theme?root.dataset.theme=='dark':mq.matches;
const syncT=()=>{const d=isDark();root.classList.toggle('dk',d);$('tgl').setAttribute('aria-label',d?'Switch to light mode':'Switch to dark mode')};
$('tgl').addEventListener('click',e=>{const t=isDark()?'light':'dark';
  const apply=()=>{root.dataset.theme=t;try{localStorage.setItem('morphe-theme',t)}catch(err){}syncT()};
  if(reduceMotion){apply();return}
  if(document.startViewTransition){const r=$('tgl').getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,R=Math.hypot(Math.max(x,innerWidth-x),Math.max(y,innerHeight-y));
    document.startViewTransition(apply).ready.then(()=>root.animate({clipPath:[`circle(0 at ${x}px ${y}px)`,`circle(${R}px at ${x}px ${y}px)`]},{duration:650,easing:'cubic-bezier(.4,0,.2,1)',pseudoElement:'::view-transition-new(root)'})).catch(()=>{})}
  else{root.classList.add('fade');apply();setTimeout(()=>root.classList.remove('fade'),450)}});
mq.addEventListener('change',syncT);syncT();
}
