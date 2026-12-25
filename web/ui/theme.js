// SPDX-License-Identifier: MIT
const root=document.documentElement, toggle=document.querySelector('#theme-toggle');
const key=`kube-atlas:appearance:v1:${new URL('.',location.href).pathname}`;
function paint(theme) {
 root.dataset.theme=theme;root.style.colorScheme=theme;
 toggle.textContent=theme==='dark'?'亮色':'夜间';toggle.setAttribute('aria-label',theme==='dark'?'切换到亮色':'切换到夜间');
 document.querySelector('meta[name="theme-color"]').content=theme==='dark'?'#0b1820':'#fbfbf7';
}
paint(root.dataset.theme==='light'?'light':'dark');
toggle.addEventListener('click',()=>{const theme=root.dataset.theme==='dark'?'light':'dark';paint(theme);try{localStorage.setItem(key,theme)}catch{}});
const menu=document.querySelector('#mobile-nav-toggle'),nav=document.querySelector('#primary-navigation');
menu.onclick=()=>{const open=menu.getAttribute('aria-expanded')!=='true';menu.setAttribute('aria-expanded',String(open));nav.classList.toggle('open',open)};
nav.addEventListener('click',()=>{nav.classList.remove('open');menu.setAttribute('aria-expanded','false')});
