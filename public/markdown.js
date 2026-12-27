import {Marked} from './vendor/marked.esm.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function safeURL(href){try{const url=new URL(href);return ['http:','https:','mailto:'].includes(url.protocol)?url.href:null;}catch{return null;}}
const parser=new Marked({gfm:true,breaks:true,renderer:{
  html({text}){return esc(text);},
  link({href,tokens}){const label=this.parser.parseInline(tokens),url=safeURL(href);return url?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`:label;},
  image({href,text}){const url=safeURL(href);return url?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">图片：${esc(text||'打开图片')}</a>`:esc(text);},
  code({text,lang}){return `<div class="chat-code"><div class="code-toolbar"><span>${esc(lang?.split(/\s/)[0]||'code')}</span><button type="button" class="copy-code">复制代码</button></div><pre><code>${esc(text)}</code></pre></div>`;},
  table(token){const cell=c=>`<${c.header?'th':'td'}>${this.parser.parseInline(c.tokens)}</${c.header?'th':'td'}>`;return `<div class="markdown-table"><table><thead><tr>${token.header.map(cell).join('')}</tr></thead><tbody>${token.rows.map(row=>`<tr>${row.map(cell).join('')}</tr>`).join('')}</tbody></table></div>`;}
}});
export function markdown(value){return parser.parse(String(value||''));}
