const defaultTimeouts={get:30000,diagnostics:45000,post:90000};

// A timed-out submission may still have reached the server. Never replay it.
export function createApi({fetchImpl=globalThis.fetch,timeouts={}}={}){
  const limits={...defaultTimeouts,...timeouts};
  return async function api(url,body){
    const mutation=body!==undefined,controller=new AbortController();
    const timeout=mutation?limits.post:/\/(?:diagnostics|check)(?:[?#]|$)/.test(url)?limits.diagnostics:limits.get;
    const timeoutError=Object.assign(new Error(mutation
      ?'提交等待超时，结果尚未确认。草稿仍保留，请先检查会话状态，勿重复提交。'
      :'读取工作台超时，请检查连接后重试。'),{code:'REQUEST_TIMEOUT',resultUnknown:mutation});
    let timer;
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{reject(timeoutError);controller.abort();},timeout);});
    async function request(path,options={}){return fetchImpl(path,{...options,signal:controller.signal});}
    async function perform(retries=2){
      let response=await request(url,{method:mutation?'POST':'GET',headers:mutation?{'Content-Type':'application/json','X-AgentHub-Request':'1'}:{},body:mutation?JSON.stringify(body):undefined});
      if(response.status===401){
        const home=await request('/',{cache:'no-store'});
        if(!home.ok)throw new Error('无法刷新工作台登录状态，请重新打开工作台首页。');
        if(mutation)throw new Error('服务已更新，连接凭据已刷新。请再次提交，草稿仍保留。');
        response=await request(url,{method:'GET'});
      }
      let value;
      try{value=await response.json();}
      catch(cause){
        if(controller.signal.aborted)throw timeoutError;
        if(!mutation && retries && (response.ok || response.status>=500)){
          await new Promise(resolve=>setTimeout(resolve,retries===2?250:750));
          if(controller.signal.aborted)throw timeoutError;
          return perform(retries-1);
        }
        throw Object.assign(new Error(mutation
          ?'工作台返回不完整，提交结果待确认。请先核对会话，勿重复提交。'
          :`工作台返回的数据不完整（HTTP ${response.status}），请重试读取。`,{cause}),
          {code:'INVALID_RESPONSE',resultUnknown:mutation});
      }
      if(!response.ok)throw new Error(value.error||'请求失败');
      return value;
    }
    try{return await Promise.race([perform(),deadline]);}
    finally{clearTimeout(timer);}
  };
}
