#!/usr/bin/env python3
"""The course line, every article page, and revision 1 records of rewritten lessons."""
import argparse,json,re,subprocess
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright
from fontTools.ttLib import TTFont
from ui_night_chart import ROOT,CHROME,server,item,lesson_ids,no_overflow

KEY='kube-atlas:v1:/'
OUTLINE=json.loads((ROOT/'web/data/syllabus.json').read_text())
INDEX={i['id']:i for i in json.loads((ROOT/'web/data/index.json').read_text())}
PLANNED=[x['id'] for p in OUTLINE for x in p['lessons']]
SIZES=[(1440,900),(390,844),(360,740)]
# Three states a reader may have left a revision 1 lesson in.
OLD_ARCHIVE='''
import fs from 'node:fs';import {newAttempt,appendEvent,emptyArchive} from './web/state.js';
const i=JSON.parse(fs.readFileSync(`web/data/revision-1/${process.argv[1]}.json`)),add=(a,t,d)=>appendEvent(a,i,t,d,()=>true);
const read=(a,n)=>{for(let k=0;k<n;k++){if(i.steps[k].predict)a=add(a,'predict',{index:k,choice:i.steps[k].predict.answer});a=add(a,'execute',{index:k})}return a};
let doing=read(newAttempt(i),2),done=add(read(newAttempt(i),i.steps.length),'quiz',{choice:i.quiz.answer}),noted=add(read(newAttempt(i),1),...(i.contrast?['compare',{cell:1,base:0}]:['model',{values:{},text:'旧图中的一次观察'}]));
noted.notes='旧版写下的笔记 <b>原样</b>';
console.log(JSON.stringify({...emptyArchive(),attempts:[doing,done,noted],active:{[i.id]:noted.id},lastRoute:'#/learn/'+i.id}));
'''

def text(nodes):
    return ''.join(n if isinstance(n,str) else n['code'] if 'code' in n else text(n['strong']) for n in nodes)
def blocks(data):
    return [*data['intro'],*(b for s in data['sections'] for b in s['blocks'])]
def attempts(page):
    return page.evaluate('key=>JSON.parse(localStorage.getItem(key)).attempts',KEY)
def theme(page,value):
    if page.locator('html').get_attribute('data-theme')!=value:page.locator('#theme-toggle').click()
def executed(page,identifier):
    return sorted(e['data']['index'] for a in attempts(page) if a['itemId']==identifier for e in a['events'] if e['type']=='execute')

def rendered(page,data):
    """Everything the parser produced is on the page, as text."""
    got=page.evaluate('''()=>({title:document.querySelector('h1').textContent,lead:document.querySelector('.open .prose').textContent,
      code:[...document.querySelectorAll('.article>section>pre')].map(e=>e.textContent),
      heads:[...document.querySelectorAll('.article>section[id^=section-]>h2')].map(e=>e.textContent),
      text:[...document.querySelectorAll('.article>section[id^=section-]>p,.article>section#opening>p')].map(e=>e.textContent),
      cells:[...document.querySelectorAll('.table-scroll :is(th,td)')].map(e=>e.textContent),
      figures:[...document.querySelectorAll('.fig')].map(e=>e.dataset.figure),
      choices:[...document.querySelectorAll('.prediction')].map(p=>[...p.querySelectorAll('.choice')].map(e=>e.textContent)),
      links:[...document.querySelectorAll('#sources li a')].map(e=>e.href)})''')
    every=blocks(data)
    assert got['title']==data['title'] and got['lead']==text(data['lead'])
    assert got['code']==[b['text'] for b in every if b['type']=='code']
    assert got['heads']==[text(s['title']) for s in data['sections']]
    assert got['text']==[text(b['text']) for b in every if b['type']=='text']
    assert got['cells']==[text(c) for b in every if b['type']=='table' for row in [b['head'],*b['rows']] for c in row]
    assert got['figures']==[b['id'] for b in every if b['type']=='figure']
    assert got['choices']==[[text(c) for c in q['choices']] for q in [*data['predictions'],data['quiz']]]
    assert got['links']==[s['url'] for s in data['sources']]

def operate(page):
    """Press the enabled figure buttons in turn, so scenario pickers and step buttons are both covered."""
    for index in range(page.locator('.fig').count()):
        host=page.locator('.fig').nth(index);host.scroll_into_view_if_needed();page.wait_for_function("i=>document.querySelectorAll('.fig')[i].dataset.ready==='true'",arg=index)
        changed=False;before=host.inner_text()
        for step in range(16):
            buttons=host.locator('button:not([disabled]):visible');total=buttons.count()
            if not total:break
            buttons.nth(step%total).click();page.wait_for_timeout(20);no_overflow(page);changed=changed or host.inner_text()!=before
        hot=host.locator('svg [role=button]')
        if not changed and hot.count():hot.first.click(force=True);changed=host.inner_text()!=before
        ranges=host.locator('input[type=range]')
        if not changed and ranges.count():ranges.first.evaluate("e=>{e.value=e.max;e.dispatchEvent(new Event('input',{bubbles:true}))}");changed=host.inner_text()!=before
        assert changed,'figure does not respond'

def read(page,origin,identifier,data,out,label):
    figures=[];page.on('request',lambda r:figures.append(r.url) if '/figures/' in r.url and '/_' not in r.url else None)
    page.goto(origin+'/#/learn/'+identifier);page.wait_for_selector('.article');rendered(page,data)
    assert page.locator('.article script,.article iframe').count()==0
    distance=page.evaluate("Math.min(...[...document.querySelectorAll('.fig')].map(f=>f.getBoundingClientRect().top))-innerHeight")
    page.wait_for_timeout(150)
    if distance>900:assert not figures,'a figure loaded while far below the page'
    first=executed(page,identifier);assert len(first)<len(data['sections']),'opening a lesson must not record all of it'
    page.screenshot(path=str(out/f'{label}-open.png'))
    # Reading: predictions stay closed, and each section is recorded once it comes into view.
    assert page.locator('.answer-feedback p').count()==0
    while page.evaluate('scrollY+innerHeight<document.documentElement.scrollHeight-2'):
        page.mouse.wheel(0,page.viewport_size['height']*.7);page.wait_for_timeout(25)
    page.wait_for_function("([key,id,n])=>new Set(JSON.parse(localStorage.getItem(key)).attempts.filter(a=>a.itemId===id).flatMap(a=>a.events.filter(e=>e.type==='execute').map(e=>e.data.index))).size===n",arg=[KEY,identifier,len(data['sections'])])
    assert executed(page,identifier)==list(range(len(data['sections'])))
    assert page.locator('.completion').inner_text()==''
    operate(page);assert page.locator('.figure-error').count()==0
    for i,q in enumerate([*data['predictions'],data['quiz']]):
        box=page.locator('.prediction').nth(i);wrong=(q['answer']+1)%len(q['choices'])
        box.locator('.choice').nth(wrong).click();assert box.locator('.answer-feedback').inner_text().strip()==text(q['reason'])
        assert box.locator('.choice.chosen').inner_text()==text(q['choices'][wrong]);assert box.locator('.choice.right').inner_text()==text(q['choices'][q['answer']])
        box.scroll_into_view_if_needed();page.screenshot(path=str(out/f'{label}-question-{i}.png'))
        if i==len(data['predictions']):assert page.locator('.completion').inner_text()==''
        box.locator('.choice').nth(q['answer']).click();assert box.locator('.choice[aria-pressed=true]').count()==1
    assert '读完了' in page.locator('.completion').inner_text()
    page.get_by_label('这节课的笔记').fill('<i>笔记</i>');no_overflow(page)
    page.reload();page.wait_for_selector('.article');assert '读完了' in page.locator('.completion').inner_text();assert page.get_by_label('这节课的笔记').input_value()=='<i>笔记</i>'
    page.screenshot(path=str(out/f'{label}.png'),full_page=True)

def keyboard(page,origin,data):
    """Contents, code, questions and figure controls work without a pointer."""
    page.goto(origin+'/#/learn/'+data['id']);page.wait_for_selector('.article')
    jump=page.locator('.toc-link').nth(1);jump.focus();page.keyboard.press('Enter')
    assert abs(page.locator('#section-2').bounding_box()['y'])<=160
    page.locator('.toc-link').last.focus();toc=page.locator('.toc').bounding_box();last=page.locator('.toc-link').last.bounding_box();assert last['x']+last['width']<=toc['x']+toc['width']+1,'focused contents entry must scroll into the strip'
    choice=page.locator('.prediction .choice').first;choice.focus();page.keyboard.press('Space');assert choice.get_attribute('aria-pressed')=='true'
    page.keyboard.press('Tab');assert page.evaluate("document.activeElement.matches('.choice')")
    assert page.evaluate("getComputedStyle(document.activeElement).outlineStyle")!='none'
    assert page.locator('.article>section>pre:not([tabindex="0"])').count()==0

def course_page(page,origin,out,label):
    page.goto(origin+'/#/courses');page.wait_for_selector('.course-part');assert page.locator('.course-part').count()==len(OUTLINE)
    assert page.locator('.course-part h2').all_text_contents()==[p['title'] for p in OUTLINE]
    rows=page.locator('.course-part li');assert rows.count()==len(PLANNED)
    for i,identifier in enumerate(PLANNED):
        row=rows.nth(i);assert row.locator('.lesson-number').inner_text()==str(i+1)
        if identifier in INDEX:assert row.locator('a').get_attribute('href')=='#/learn/'+identifier and row.locator('a').inner_text()==INDEX[identifier]['title']
        else:assert row.locator('a').count()==0 and '正在写' in row.inner_text()
    intro=page.locator('.courses-open').inner_text();assert f'共 {len(PLANNED)} 课' in intro
    readable=sum(x in INDEX for x in PLANNED);assert (f'现在能读 {readable} 课' in intro)==(readable<len(PLANNED))
    assert [a.get_attribute('href') for a in page.locator('.part-cases a').all()]==['#/case/'+c for p in OUTLINE for c in p['cases']]
    summary=page.locator('.by-fault summary').first;summary.focus();page.keyboard.press('Enter');assert page.locator('.by-fault details').first.locator('a').first.is_visible()
    for a in page.locator('.by-fault a').all():assert a.get_attribute('href').split('/')[-1] in INDEX
    no_overflow(page);page.screenshot(path=str(out/f'courses-{label}.png'),full_page=True)

def coverage(page,seen):
    """Heading characters must come from the shipped fonts, not from a system fallback."""
    for c in page.evaluate('''()=>{let out='';const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);for(let n;n=w.nextNode();)if(n.parentElement.getClientRects().length&&getComputedStyle(n.parentElement).fontFamily.includes('Atlas Serif'))out+=n.textContent;return out}'''):seen.add(c)

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--artifacts',type=Path,required=True);ap.add_argument('--ids');a=ap.parse_args();out=a.artifacts;out.mkdir(parents=True,exist_ok=True)
    articles=[i for i in lesson_ids(rewritten=True) if not a.ids or i in a.ids.split(',')];errors=[];checks=[];serif=set()
    def note(name):checks.append(name);print('PASS',name,flush=True)
    with server() as origin,sync_playwright() as p:
        browser=p.chromium.launch(executable_path=CHROME,headless=True)
        def fresh(width,height):
            context=browser.new_context(viewport={'width':width,'height':height},reduced_motion='reduce');page=context.new_page()
            page.on('pageerror',lambda e:errors.append(str(e)));page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None);return context,page
        for width,height in SIZES:
            for value in ['dark','light']:
                context,page=fresh(width,height);page.goto(origin+'/#/courses');page.wait_for_selector('main h1');theme(page,value);course_page(page,origin,out,f'{width}-{value}');coverage(page,serif)
                page.goto(origin+'/');page.wait_for_selector('.route-detail');coverage(page,serif);no_overflow(page)
                for identifier in articles:
                    data=item(identifier);label=f'{identifier}-{width}-{value}'
                    if (width,value) in [(1440,'dark'),(390,'light')]:read(page,origin,identifier,data,out,label)
                    else:
                        page.goto(origin+'/#/learn/'+identifier);page.wait_for_selector('.article');operate(page);page.screenshot(path=str(out/f'{label}.png'),full_page=True)
                    coverage(page,serif);no_overflow(page);note(label)
                context.close()
        if articles:
            context,page=fresh(1440,900);keyboard(page,origin,item(articles[0]));context.close();note('keyboard')
            # Progress on the course page, and the way back into the text.
            context,page=fresh(1440,900);identifier=articles[-1];data=item(identifier);total=len(data['sections'])
            page.goto(origin+'/#/courses');page.wait_for_selector('.continue');assert '从第一课开始' in page.locator('.continue').inner_text();assert page.locator('.continue a').get_attribute('href')=='#/learn/'+PLANNED[0]
            page.goto(origin+f'/#/learn/{identifier}/2');page.wait_for_selector('.article');page.wait_for_function("([key,id])=>JSON.parse(localStorage.getItem(key)).attempts.some(a=>a.itemId===id&&a.events.some(e=>e.data.index===1))",arg=[KEY,identifier])
            assert abs(page.locator('#section-2').bounding_box()['y'])<=160
            last=max(executed(page,identifier))+1
            page.goto(origin+'/#/courses');page.wait_for_selector('.continue');row=page.locator(f'.course-part li:has(a[href="#/learn/{identifier}"])');assert f'读到 {last}/{total}' in row.inner_text(),row.inner_text()
            go=page.locator('.continue a');assert go.inner_text()=='从上次读到的地方继续' and go.get_attribute('href')==f'#/learn/{identifier}/{last}'
            page.screenshot(path=str(out/'courses-continue.png'));go.click();page.wait_for_selector('.article');assert abs(page.locator(f'#section-{last}').bounding_box()['y'])<=160
            page.goto(origin+'/');assert page.locator('.resume a').get_attribute('href')==f'#/learn/{identifier}/{last}'
            context.close();note('progress and continue')
            # Finishing leads on to the next lesson that can be read.
            context,page=fresh(1440,900);page.goto(origin+'/#/learn/'+identifier);page.wait_for_selector('.article')
            for i in range(total):page.locator(f'#section-{i+1}').evaluate('e=>e.scrollIntoView()');page.wait_for_timeout(60)
            page.locator('#quiz .choice').nth(data['quiz']['answer']).click();page.goto(origin+'/#/courses');page.wait_for_selector('.continue');assert '读完了' in page.locator(f'.course-part li:has(a[href="#/learn/{identifier}"])').inner_text()
            later=[x for x in PLANNED[PLANNED.index(identifier)+1:] if x in INDEX]
            assert page.locator('.continue a').get_attribute('href')=='#/learn/'+(later[0] if later else identifier);context.close();note('finished lesson leads on')
        # Every planned address answers: neighbours in reading order, unwritten lessons say so.
        context,page=fresh(390,844)
        for i,identifier in enumerate(PLANNED):
            if identifier in INDEX and identifier not in articles[:2]:continue
            page.goto(origin+'/#/learn/'+identifier);page.wait_for_selector('.next')
            if identifier not in INDEX:assert '正在写' in page.locator('main').inner_text()
            nav=page.locator('.next');expected=['#/learn/'+x for x in PLANNED[max(0,i-1):i]+PLANNED[i+1:i+2] if x in INDEX];assert [x.get_attribute('href') for x in nav.locator('a').all()]==expected or i==len(PLANNED)-1;no_overflow(page)
        context.close();note('neighbours and unwritten lessons')
        # Revision 1 records: import, merge beside a new attempt, review, and reload from storage.
        for identifier in [i for i in articles if (ROOT/f'web/data/revision-1/{i}.json').exists()][:6]:
            old=out/f'revision-1-{identifier}.json';old.write_text(subprocess.check_output(['node','--input-type=module','-e',OLD_ARCHIVE,identifier],cwd=ROOT,text=True))
            context,page=fresh(1440,900);requested=[];page.on('request',lambda r:requested.append(urlsplit(r.url).path))
            page.goto(origin+'/#/learn/'+identifier);page.wait_for_selector('.article');page.get_by_label('这节课的笔记').fill('新版笔记')
            assert not any('/revision-1/' in r for r in requested),'replay data is fetched only for old records'
            page.goto(origin+'/#/records');page.wait_for_selector('.records');page.locator('input[type=file]').set_input_files(old);page.get_by_role('button',name='合并记录',exact=True).click();page.wait_for_selector('dialog',state='detached')
            saved=attempts(page);assert [x['revision'] for x in saved]==[2,1,1,1];assert saved[1:]==json.loads(old.read_text())['attempts']
            page.reload();page.wait_for_selector('.record-item');assert page.locator('.record-error').count()==0 and page.locator('#storage-warning').is_hidden()
            page.locator('.record-item details').evaluate_all('rows=>rows.forEach(d=>d.open=true)')
            states=page.locator('.record-round>div:first-child>span').all_inner_texts();assert sorted(states)==sorted(['旧版课文 · 进行中','旧版课文 · 已完成','旧版课文 · 进行中','进行中']),states
            assert page.get_by_role('link',name='读新版',exact=True).count()==3 and page.get_by_role('button',name='接着做',exact=True).count()==1
            page.screenshot(path=str(out/f'{identifier}-old-records.png'),full_page=True)
            page.locator('.record-round',has_text='已完成').get_by_role('button',name='回看').click();steps=json.loads((ROOT/f'web/data/revision-1/{identifier}.json').read_text())['steps']
            assert page.locator('.record-review pre').all_text_contents()==[x for s in steps for x in (s['command'],s['output'])]
            # The old active attempt must not capture new reading, nor lose anything itself.
            page.goto(origin+'/#/learn/'+identifier);page.wait_for_selector('.article');assert page.get_by_label('这节课的笔记').input_value()=='新版笔记'
            page.locator('#section-1').evaluate('e=>e.scrollIntoView()');page.wait_for_timeout(120);now=attempts(page);assert len(now)==4 and now[1:]==saved[1:] and now[0]['events']
            page.get_by_role('link',name='打开旧版记录',exact=True).click();page.wait_for_selector('.record-review h2');assert '旧版写下的笔记 <b>原样</b>' in page.locator('.record-review').inner_text() and page.locator('.record-review b').count()==0
            context.close()
            # A returning reader whose storage only holds revision 1.
            context,page=fresh(390,844);page.goto(origin+'/#/cases');page.wait_for_selector('main h1');page.evaluate('([k,v])=>localStorage.setItem(k,v)',[KEY,old.read_text()]);page.goto('about:blank')
            page.goto(origin+'/#/courses');page.wait_for_selector('.course-part');assert '读过旧版' in page.locator(f'.course-part li:has(a[href="#/learn/{identifier}"])').inner_text()
            page.locator(f'.course-part a[href="#/learn/{identifier}"]').click();page.wait_for_selector('.article');assert page.locator('.completion').inner_text()=='';page.goto(origin+'/#/records');page.wait_for_selector('.record-item');assert page.locator('.record-error').count()==0
            assert not any(k for k in page.evaluate('Object.keys(localStorage)') if 'damaged' in k);assert len(attempts(page))==4;context.close();note(f'revision 1 records of {identifier}')
        # A closed case names the lessons whose front matter names it.
        case='oom-restart';context,page=fresh(1440,900);done=out/'closed-case.json'
        done.write_text(subprocess.check_output(['node','--input-type=module','-e',"import fs from 'node:fs';import {newAttempt,appendEvent,emptyArchive} from './web/state.js';const c=JSON.parse(fs.readFileSync(`web/data/items/${process.argv[1]}.json`));let a=newAttempt(c);const add=(t,d)=>{a=appendEvent(a,c,t,d,()=>true)};for(const id of c.required)add('probe',{id});add('hypothesis',{index:c.hypotheses.findIndex(h=>h.correct)});add('fix',{index:c.fixes.findIndex(f=>f.correct)});for(const id of c.verify)add('probe',{id});console.log(JSON.stringify({...emptyArchive(),attempts:[a],active:{[c.id]:a.id}}));",case],cwd=ROOT,text=True))
        page.goto(origin+'/#/records');page.wait_for_selector('.records');page.locator('input[type=file]').set_input_files(done);page.get_by_role('button',name='合并记录',exact=True).click();page.wait_for_selector('dialog',state='detached')
        page.goto(origin+'/#/case/'+case);page.wait_for_selector('.case-debrief:not([hidden])');used=[i for i in PLANNED if i in INDEX and case in INDEX[i]['cases']];assert used
        shown=page.evaluate("[...document.querySelectorAll('.case-debrief h3')].find(h=>h.textContent==='这起事故用到的课').nextElementSibling.querySelectorAll('a').length");hrefs=page.locator('.case-debrief .related').first.locator('a').evaluate_all("l=>l.map(a=>a.getAttribute('href'))")
        assert shown==len(used) and hrefs==['#/learn/'+i for i in used];page.locator('.case-debrief .related').first.scroll_into_view_if_needed();page.screenshot(path=str(out/'case-lessons.png'))
        for identifier in set(used)&set(articles):
            page.goto(origin+'/#/learn/'+identifier);page.wait_for_selector('.article');assert '#/case/'+case in page.locator('#cases a').evaluate_all("l=>l.map(a=>a.getAttribute('href'))")
        context.close();note('case and lesson links');browser.close()
    fonts=set().union(*(TTFont(ROOT/'web/fonts'/n).getBestCmap() for n in ('title.woff2','title-more.woff2')))
    ranges=re.findall(r'title(?:-more)?\.woff2\?v=5\)[^}]*unicode-range:([^}]*)\}',(ROOT/'web/chart.css').read_text());declared=set()
    for r in ','.join(ranges).split(','):
        lo,_,hi=r[2:].partition('-');declared.update(range(int(lo,16),int(hi or lo,16)+1))
    missing=''.join(sorted(c for c in serif if not c.isspace() and (ord(c) not in fonts or ord(c) not in declared)))
    assert not missing,'headings outside the shipped fonts, run scripts/subset_fonts.py: '+missing
    assert not errors,errors
    (out/'summary.json').write_text(json.dumps({'status':'pass','checks':checks,'heading_characters':len(serif),'errors':errors},ensure_ascii=False,indent=2));print('PASS',len(checks))
if __name__=='__main__':main()
