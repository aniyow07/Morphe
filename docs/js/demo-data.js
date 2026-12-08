/* the scripted agent session the hero player plays back */
const L=(o,n,t,c)=>`<div class="ln ${t||''}"><span>${o}</span><span>${n}</span><span>${t=='a'?'+':t=='d'?'−':' '}</span><span>${c}</span></div>`;
export const files={
 watch:{g:'M',dir:'src-tauri/src/',n:'watcher.rs',p:4,m:1,diff:`<div class="hk">@@ -31,6 +31,9 @@ pub fn watch(repo: &amp;Path, tx: Sender&lt;Event&gt;) {</div>`+
  L(31,31,'','    <span class="k">let</span> mut debouncer = new_debouncer(')+
  L(32,'','d','        Duration::from_millis(<span class="wd"><span class="nm">20</span></span>),')+
  L('',32,'a','        Duration::from_millis(<span class="wa"><span class="nm">75</span></span>),')+
  L('',33,'a','        <span class="cm">// batch editor save bursts into one refresh</span>')+
  L('',34,'a','        <span class="k">move</span> |res| batch::push(&amp;tx, res),')+
  L('',35,'a','    )?;')+
  L(33,36,'','    debouncer.watch(repo, RecursiveMode::Recursive)?;')},
 batch:{g:'A',dir:'src-tauri/src/',n:'batch.rs',p:21,m:0,diff:`<div class="hk">@@ -0,0 +1,21 @@</div>`+
  L('',1,'a','<span class="cm">//! Collapse many file events into one changed-paths set</span>')+
  L('',2,'a','<span class="k">use</span> std::collections::HashSet;')+
  L('',3,'a','')+
  L('',4,'a','<span class="k">pub fn</span> push(tx: &amp;Sender&lt;Event&gt;, res: DebounceResult) {')+
  L('',5,'a','    <span class="k">let</span> paths: HashSet&lt;_&gt; = res.into_iter().flat_map(|e| e.paths).collect();')+
  L('',6,'a','    <span class="k">if</span> !paths.is_empty() { tx.send(Event::Changed(paths)).ok(); }')+
  L('',7,'a','}')},
 row:{g:'M',dir:'src/ui/',n:'fileRow.ts',p:6,m:2,diff:`<div class="hk">@@ -58,4 +58,8 @@ export function markUpdated(row: HTMLElement) {</div>`+
  L(58,58,'','  row.classList.remove(<span class="s">"trace"</span>);')+
  L(59,'','d','  row.classList.add(<span class="s">"trace"</span>);')+
  L('',59,'a','  <span class="cm">// restart the 1.5s trace even if it is mid-fade</span>')+
  L('',60,'a','  void row.offsetWidth;')+
  L('',61,'a','  row.classList.add(<span class="s">"trace"</span>, <span class="wa"><span class="s">"updated"</span></span>);')+
  L(60,62,'','}')}
};
/* each step: terminal line, files present (in order written), caption; Morphe follows the newest file */
export const steps=[
 {t:'',f:[],cap:'Working tree clean'},
 {t:'<div class="you">the file list flickers when I save a lot of files at once</div>',f:[],cap:'You ask'},
 {t:'<div class="act">Reading <b>src-tauri/src/watcher.rs</b></div>',f:[],cap:'Agent reads'},
 {t:'<div class="act">Edited <b>src-tauri/src/watcher.rs</b></div>',f:['watch'],cap:'watcher.rs changed'},
 {t:'<div class="act">Created <b>src-tauri/src/batch.rs</b></div>',f:['watch','batch'],cap:'New file appears'},
 {t:'<div class="act">Edited <b>src/ui/fileRow.ts</b></div>',f:['watch','batch','row'],cap:'UI updated'},
 {t:'<div class="act">Ran <b>cargo test</b></div><div class="ok">  31 passed in 2.7s</div>',f:['watch','batch','row'],cap:'Tests pass'},
 {t:'<div>Done. 3 files changed.</div>',f:['watch','batch','row'],cap:'Ready to review'}
];
