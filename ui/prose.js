// SPDX-License-Identifier: MIT
// Turns the parsed lesson text into nodes. Text only ever becomes text nodes.
import {el} from './dom.js';
export const inline=nodes=>nodes.map(n=>typeof n==='string'?n:'code'in n?el('code',{},n.code):el('strong',{},inline(n.strong)));
export const plain=nodes=>nodes.map(n=>typeof n==='string'?n:'code'in n?n.code:plain(n.strong)).join('');
export function codeBlock({language,text}){
 const consoleText=language==='console',pre=el('pre',{class:`code${consoleText?' console':''}`,tabindex:0});
 let command=false;
 text.split('\n').forEach((line,i)=>{
  if(i)pre.append('\n');
  // A command continues on the next line after a trailing backslash.
  command=consoleText&&(/^[$#] /.test(line)||command);
  pre.append(command?el('span',{class:'cmd'},line):line);
  command=command&&line.endsWith('\\');
 });
 return pre;
}
export function table({head,rows}){
 return el('div',{class:'table-scroll',tabindex:0,role:'group','aria-label':'对照表'},el('table',{},
  el('thead',{},el('tr',{},head.map(c=>el('th',{scope:'col'},inline(c))))),
  el('tbody',{},rows.map(row=>el('tr',{},row.map(c=>el('td',{},inline(c))))))));
}
export function block(b){
 if(b.type==='code')return codeBlock(b);
 if(b.type==='note')return el('blockquote',{},b.items.map(x=>el('p',{},inline(x))));
 if(b.type==='list')return el('ul',{},b.items.map(x=>el('li',{},inline(x))));
 if(b.type==='table')return table(b);
 return el('p',{},inline(b.text));
}
