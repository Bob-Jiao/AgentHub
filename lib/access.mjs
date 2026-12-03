import {isIP} from 'node:net';
export function remoteSettings(value) {
  if(!value)return null;
  const url=new URL(value.origin);
  if(url.protocol!=='https:'||!url.hostname.endsWith('.ts.net')||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('Remote origin must be an exact Tailscale HTTPS origin');
  const users=Array.isArray(value.users)?value.users.map(x=>String(x).toLowerCase().trim()).filter(Boolean):[];
  if(!users.length)throw new Error('Remote access requires an explicit Tailscale user allowlist');
  const port=Number(value.port||4320);if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('Invalid remote backend port');
  const clientIPs=value.clientIPs;
  if(clientIPs!==undefined&&(!Array.isArray(clientIPs)||!clientIPs.length||clientIPs.some(ip=>!isIP(ip))))throw new Error('clientIPs must contain explicit device IPs');
  return {origin:url.origin,host:url.host,users,port,clientIPs};
}
export function accessContext(req,localOrigin,remote) {
  const isRemote=!!remote&&req.socket.localPort===remote.port;
  const origin=isRemote?remote.origin:localOrigin;
  const host=new URL(origin).host;
  const loopback=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  const identity=String(req.headers['tailscale-user-login']||'').toLowerCase();
  // Tailscale Serve appends the real peer address to X-Forwarded-For. Never trust its first item.
  const clientIP=String(req.headers['x-forwarded-for']||'').split(',').at(-1).trim().replace(/^::ffff:/,'');
  const deviceAllowed=!isRemote||!remote.clientIPs||remote.clientIPs.includes(clientIP);
  const allowed=deviceAllowed&&loopback&&req.headers.host===host&&(!isRemote||remote.users.includes(identity));
  return {allowed,origin,isRemote,cookieName:isRemote?'__Host-agenthub':'agenthub'};
}
export function peerDevices(status,hosts=[]) {
  return Object.values(status.Peer||{}).filter(p=>!p.ShareeNode&&p.OS==='linux').map(p=>{
    const address=(p.TailscaleIPs||[]).find(ip=>!ip.includes(':'));
    const existing=hosts.find(h=>h.hostname===address||h.alias===p.HostName||h.hostname===p.DNSName?.replace(/\.$/,''));
    return {id:p.ID,name:p.HostName,address,online:!!p.Online,os:p.OS,hostId:existing?.id||null};
  }).filter(p=>p.address).sort((a,b)=>Number(b.online)-Number(a.online)||a.name.localeCompare(b.name));
}
