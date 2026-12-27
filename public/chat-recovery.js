const recoverable=status=>status==='disconnected'||status==='interrupted';

// Restores the transport only. Prompt submission is deliberately not a dependency.
export function createReconnectScheduler({getStatus,isPending=()=>false,check,reconnect,onChange=()=>{},delays=[2000,5000,15000],setTimer=setTimeout,clearTimer=clearTimeout}){
  let disposed=false,active=false,generation=0,timer=null,attempts=0,phase='idle';
  const snapshot=()=>({phase,attempts,maxAttempts:delays.length});
  function cancel(){if(timer!==null)clearTimer(timer);timer=null;active=false;generation++;attempts=0;phase='idle';}
  function current(epoch){return !disposed&&active&&epoch===generation&&recoverable(getStatus());}
  function schedule(delay){const epoch=generation;timer=setTimer(()=>run(epoch),delay);}
  function sync(){
    if(disposed)return snapshot();
    if(!recoverable(getStatus())){if(active)cancel();}
    else if(!active){active=true;generation++;attempts=0;phase='waiting';schedule(delays[0]);}
    return snapshot();
  }
  function next(){
    if(attempts>=delays.length)phase='exhausted';
    else{phase='waiting';schedule(delays[attempts]);}
    onChange(snapshot());
  }
  function waitForSubmission(){phase='waiting_submission';schedule(1000);onChange(snapshot());}
  async function run(epoch){
    timer=null;
    if(!current(epoch)){sync();return;}
    if(isPending()){waitForSubmission();return;}
    attempts++;phase='checking';onChange(snapshot());
    try{
      const diagnosis=await check();
      if(!current(epoch)){sync();return;}
      // A submission could have begun while the diagnostic was in flight.
      if(isPending()){attempts--;waitForSubmission();return;}
      if(diagnosis?.canReconnect){
        phase='reconnecting';onChange(snapshot());
        if(!current(epoch)||isPending())return;
        await reconnect();
      }
    }catch{/* A failed diagnostic/reconnect consumes this bounded attempt. */}
    finally{
      if(current(epoch)&&timer===null)next();
      else sync();
    }
  }
  return {sync,snapshot,dispose(){disposed=true;cancel();}};
}
