/* runs in <head>, before first paint, so a saved theme never flashes the wrong colours */
try{const t=localStorage.getItem('morphe-theme');if(t)document.documentElement.dataset.theme=t}catch(e){}
