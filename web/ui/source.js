// SPDX-License-Identifier: MIT
import {el,link,prose,disclosure} from './dom.js';
export const external=(title,url)=>link(title,url,'',{target:'_blank',rel:'noopener noreferrer'});
export function source(item,derived){return disclosure('来源、版本和适用范围',el('p',{},item.source.kind),prose(item.source.note),item.source.factDate?el('p',{},`${item.source.factDate} · ${item.source.testedEnvironment??''}`):null,item.evidence?prose(item.evidence):null,derived?prose(typeof derived==='string'?derived:JSON.stringify(derived)):null,el('ul',{},item.source.links.map(s=>el('li',{},external(s.title,s.url)))))}
export function itemLinks(ctx,ids){return el('div',{class:'related'},ids.map(id=>{const it=ctx.catalog.get(id);return it?link(it.title,ctx.routeFor(it)):null}))}
