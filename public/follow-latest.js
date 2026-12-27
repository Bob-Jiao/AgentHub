export function followLatest(view,body){
  let following=true,frame,closed=false,last=0;
  const listeners=new AbortController();
  const listen=(event,fn)=>view.addEventListener(event,fn,{passive:true,signal:listeners.signal});
  const pause=()=>{following=false;cancelAnimationFrame(frame)};
  const pin=()=>{
    if(closed||!following)return;
    view.scrollTop=view.scrollHeight;
    last=view.scrollTop;
  };
  function jump(){
    if(closed)return;
    following=true;
    cancelAnimationFrame(frame);
    pin();
    frame=requestAnimationFrame(()=>{pin();frame=requestAnimationFrame(pin)});
  }
  listen('wheel',e=>{if(e.deltaY<0)pause()});
  listen('touchstart',pause);
  listen('keydown',e=>{if(['PageUp','ArrowUp','Home'].includes(e.key))pause()});
  listen('scroll',()=>{
    if(view.scrollHeight-view.clientHeight-view.scrollTop<=2)following=true;
    else if(view.scrollTop<last)pause();
    last=view.scrollTop;
  });
  const observer=new ResizeObserver(pin);
  observer.observe(view);
  observer.observe(body);
  return {jump,pause,get following(){return following},dispose(){
    closed=true;pause();listeners.abort();observer.disconnect();
  }};
}
