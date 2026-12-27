// Per-tab cache only. A stale snapshot can still be read during an SSH outage.
const recent=new Map();
export function terminalSnapshots(key,load,now=Date.now){
  let inFlight=null, next=0;
  function read(){
    return inFlight??=load().then(({text})=>{
      if(!text)throw Error('远端没有返回历史画面');
      const entry={text,at:now()};
      recent.delete(key);
      if(text.length<=2_000_000)recent.set(key,entry);
      if(recent.size>3)recent.delete(recent.keys().next().value);
      return entry;
    }).finally(()=>{inFlight=null;});
  }
  function peek(){
    const entry=recent.get(key);
    if(entry&&now()-entry.at<1800000)return entry;
  }
  function warm(){
    if(now()<next||now()-(peek()?.at??-Infinity)<30000)return;
    next=now()+30000;
    void read().catch(()=>{});
  }
  return {read,peek,warm};
}

// AGY history is a browser snapshot. A cache miss must never send the
// same gesture to xterm, even if a previous snapshot is still loading.
export function bindLocalScroll(surface,{selected,show,cancel}){
  surface.addEventListener('wheel',event=>{
    if(!event.deltaY)return;
    event.stopImmediatePropagation();
    if(event.ctrlKey||event.metaKey)return; // keep browser zoom
    event.preventDefault();
    if(event.deltaY<0||selected())show(Math.sign(event.deltaY));
    else cancel();
  },{capture:true,passive:false});
  surface.addEventListener('keydown',event=>{
    if(cancel()&&event.key==='Escape'){
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },true);
  surface.addEventListener('pointerdown',()=>cancel(),true);
  surface.addEventListener('paste',()=>cancel(),true);
}
