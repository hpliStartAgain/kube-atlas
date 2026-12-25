// SPDX-License-Identifier: MIT
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'value') node.value = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false)
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
export const button = (label, run, cls = 'quiet', attrs = {}) => el('button', {type:'button', class:cls, onclick:run, ...attrs}, label);
export const link = (label, href, cls = '', attrs = {}) => el('a', {href, class:cls, ...attrs}, label);
export const prose = text => el('div', {class:'prose'}, String(text ?? '').split(/\n\s*\n/).map(p=>el('p',{},p)));
export const disclosure = (title, ...content) => el('details', {}, el('summary', {}, title), ...content);
export function download(name, value, type = 'application/json;charset=utf-8') {
  const url=URL.createObjectURL(new Blob([value],{type})); const a=link(name,url);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export async function copy(value) {
 const text=String(value),previous=document.activeElement;
 if(navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(text);return true}catch{}}
 const field=el('textarea',{value:text,readonly:true,'aria-label':'待复制文本',style:'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0'});
 (document.querySelector('dialog[open]')??document.body).append(field);field.focus({preventScroll:true});field.select();
 let copied=false;try{copied=document.execCommand('copy')}catch{}field.remove();
 if(copied){if(previous?.isConnected)previous.focus({preventScroll:true});return true}
 const manual=el('textarea',{value:text,readonly:true,'aria-label':'待复制文本',rows:6});
 showDialog('手动复制',[el('p',{},'文本已选中。按 Ctrl+C 或 Command+C 复制；手机上可长按选择复制。'),manual]);manual.focus();manual.select();return false;
}
export function showDialog(title, content, actions=[]) {
  const previous=document.activeElement;
  const dialog=el('dialog', {'aria-label':title});
  const close=()=>dialog.close();
  dialog.append(el('div',{class:'dialog-heading'},el('h2',{},title),button('关闭',close)),...content,
    el('div',{class:'actions'},actions.map(a=>button(a.label,()=>a.run(close),a.class??(a.primary?'primary':'quiet')))));
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.isComposing&&event.keyCode!==229){event.preventDefault();close()}});
  dialog.addEventListener('close',()=>{dialog.remove();if(previous?.isConnected)previous.focus()},{once:true});
  document.body.append(dialog);dialog.showModal();return {dialog,close};
}
