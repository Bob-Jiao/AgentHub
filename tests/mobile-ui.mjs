import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(5500)
  const files={'/':'scripts/mobile/index.html','/mobile.js':'scripts/mobile/mobile.js','/mobile.css':'scripts/mobile/mobile.css','/marked.js':'public/vendor/marked.esm.js'}
  const hosts=['win','lab','dev','gpu','train','a100'].map(name=>({name,status:name==='a100'?'offline':'online'}))
  const sessions=['基准测试与架构对比','演示项目进度','八卡评测 · 数据核对','整理实验对照表','检查论文图表','训练环境自检'].map((title,i)=>({id:'test'+i,title,name:hosts[(i+1)%6].name,provider:i===1?'agy':'codex',status:['working','running','ready','ready','ready','disconnected'][i],updated:Date.now()-i*560000,terminal:i===1}))
  let logged=false,n=0
  await page.route('**/*',async route=>{
    const request=route.request(),p=new URL(request.url()).pathname
    if(new URL(request.url()).host!=='fixture.test')return route.abort()
    if(files[p])return route.fulfill({path:files[p]})
    const body=request.postDataJSON()
    if(p==='/login')logged=true
    if(!logged)return route.fulfill({status:401,json:{error:'login'}})
    if(p==='/overview')return route.fulfill({json:{hosts,sessions}})
    if(p==='/session')return route.fulfill({json:{...sessions[0],messages:[{role:'user',text:'检查一下进度'},{role:'assistant',text:'### 运行进度\n\n**第 2 轮** 已完成，正在复核。\n\n| 设备 | 状态 |\n|---|---|\n| lab | 在线 |\n\n<img src=x onerror="alert(1)">'}]}})
    if(p==='/preview')return route.fulfill({json:{target:'lab · 新任务',prompt:body.prompt,nonce:'example'}})
    if(p==='/send'){n++;return route.fulfill({json:{id:'test0'}})}
    return route.fulfill({json:{}})
  })
  await page.goto('https://fixture.test/')
  await page.fill('#code','123456789');await page.click('#auth button')
  await page.waitForSelector('.row')
  const capture=async name=>{
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.PREVIEW_DIR)await page.screenshot({path:process.env.PREVIEW_DIR+'/'+name+'.png'})
  }
  await capture('mobile-home')
  await page.click('#hosts button:has-text("lab")')
  assert.equal(await page.locator('.row').count(),1)
  await page.click('.row');await page.waitForSelector('table')
  assert.equal(await page.locator('.msg img').count(),0)
  await capture('mobile-chat')
  await page.click('#back');await page.click('#create')
  assert.equal(await page.inputValue('#machine'),'lab')
  await page.fill('#prompt','只读检查日志\n不重启');await page.click('#preview')
  await page.waitForSelector('#confirm[open]')
  assert.equal(n,0)
  await page.click('#send');await page.waitForSelector('table')
  assert.equal(n,1)
  await page.setViewportSize({width:320,height:680})
  await capture('mobile-small')
  assert.deepEqual(errors,[])
  console.log('OK: login, host filter, markdown, inert HTML, task preview, one send, 390/320px')
}finally{await browser.close()}
