// SPDX-License-Identifier: MIT
import {el,link,showDialog} from './dom.js';
import {json} from '../data.js';
let fullText;
export async function openFind(ctx){
 const input=el('input',{type:'search','aria-label':'搜索课程、故障和实测',placeholder:'标题、命令，或一个不明白的词'}),results=el('div',{class:'search-results',role:'status'});
 const {close}=showDialog('找一处想弄明白的地方',[input,results]);
 // Lessons about the word come before lessons that merely mention it; the list stops at 30.
 const rank=(it,q)=>it.title.toLocaleLowerCase().includes(q)?0:`${it.summary} ${it.tags.join(' ')}`.toLocaleLowerCase().includes(q)?1:2;
 const search=()=>{const q=input.value.trim().toLocaleLowerCase();const rows=q?[...ctx.catalog.values()].filter(it=>(fullText?.find(x=>x.id===it.id)?.text??`${it.title} ${it.summary} ${it.tags.join(' ')}`).toLocaleLowerCase().includes(q)).sort((a,b)=>rank(a,q)-rank(b,q)):[];results.replaceChildren(...rows.slice(0,30).map(it=>link(it.title,ctx.routeFor(it),'search-result',{onclick:close})));if(q&&!rows.length)results.textContent='还没找到，换个词试试。';if(!q)results.textContent='可以试试 selector、copy-up，或者一条命令。'};
 input.onkeydown=event=>{if(event.isComposing)return;if(['ArrowDown','ArrowUp'].includes(event.key)){const links=[...results.querySelectorAll('a')];if(links.length){event.preventDefault();links[event.key==='ArrowDown'?0:links.length-1].focus()}}};
 results.onkeydown=event=>{if(event.isComposing)return;const links=[...results.querySelectorAll('a')],at=links.indexOf(document.activeElement);if(['ArrowDown','ArrowUp'].includes(event.key)&&at>=0){event.preventDefault();links[(at+(event.key==='ArrowDown'?1:links.length-1))%links.length].focus()}};
 input.oninput=search;input.focus();search();
 fullText??=await json('./data/search.json?v=5');if(input.isConnected)search();
}
