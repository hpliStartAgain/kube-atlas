#!/usr/bin/env python3
"""Clicks through every mechanism figure and measures it after each click.

Run: python3 -B tests/ui_figures.py --artifacts /outside/repo/output [--ids informer raft] [--skip rollout]
Every figure is walked with a fixed seed at 1440, 1080, 900, 740 and 390 px. After each click the probe
(tests/helpers/figure_probe.js) checks script errors, NaN or negative geometry, where every
animation passes, and text that leaves the canvas or overlaps. Each problem is reported with the
shortest click sequence that still shows it and a screenshot. --root points at another checkout.
"""
import argparse
import json
from pathlib import Path
import sys
import time
from playwright.sync_api import sync_playwright
import ui_night_chart as site

PROBE=(Path(__file__).resolve().parent/'helpers/figure_probe.js').read_text()
WIDTHS=((1440,900),(1080,900),(900,900),(740,900),(390,844))

def figures():
    """Every figure on the site, as (lesson, figure, has the new article page)."""
    rows=[]
    for part in json.loads((site.ROOT/'web/data/syllabus.json').read_text()):
        for lesson in part['lessons']:
            path=site.ROOT/'web/data/items'/f"{lesson['id']}.json"
            if not path.is_file():continue
            data=json.loads(path.read_text())
            if 'sections' not in data:rows.append((data['id'],data['id'],False));continue
            blocks=[b for s in data['sections'] for b in s['blocks']]
            rows+=[(data['id'],b['id'],True) for b in blocks if b['type']=='figure']
    return rows

def steps(clicks):
    if not clicks:return '(刚打开)'
    return ' → '.join(clicks) if len(clicks)<=16 else f"{len(clicks)} 次点击，见 summary.json；最后几次 "+' → '.join(clicks[-4:])

def main():
    parser=argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--artifacts',required=True,type=Path)
    parser.add_argument('--ids',nargs='+',default=[],help='lesson or figure ids; default all')
    parser.add_argument('--skip',nargs='+',default=[],help='lesson or figure ids to leave out')
    parser.add_argument('--clicks',type=int,default=400);parser.add_argument('--seed',type=int,default=20261226)
    parser.add_argument('--root',type=Path,help='another copy of the project whose web/ is tested')
    args=parser.parse_args();out=args.artifacts.resolve()
    if out==site.ROOT or site.ROOT in out.parents:parser.error('--artifacts must be outside the repository')
    if args.root:site.ROOT=args.root.resolve()
    out.mkdir(parents=True,exist_ok=True);every=figures();known={x for r in every for x in r[:2]}
    unknown=set(args.ids+args.skip)-known
    if unknown:parser.error('no such lesson or figure: '+' '.join(sorted(unknown)))
    rows=[r for r in every if (not args.ids or set(r[:2])&set(args.ids)) and not set(r[:2])&set(args.skip)]
    results=[];problems=[]
    with site.server() as origin,sync_playwright() as p:
        browser=p.chromium.launch(executable_path=site.CHROME)
        for width,height in WIDTHS:
            for lesson,figure,article in rows:
                started=time.monotonic();context=browser.new_context(viewport={'width':width,'height':height},reduced_motion='no-preference');context.add_init_script(PROBE);page=context.new_page();logged=[]
                page.on('pageerror',lambda e:logged.append(str(e)));page.on('console',lambda m:logged.append(m.text) if m.type=='error' else None)
                row={'lesson':lesson,'figure':figure,'width':width};results.append(row)
                try:
                    page.goto(f'{origin}/#/learn/{lesson}');host=page.locator(f'.fig[data-figure="{figure}"]' if article else '.fig');host.first.wait_for(state='attached')
                    # The page itself must bring the figure up before the probe takes it over.
                    host.first.scroll_into_view_if_needed();page.wait_for_function('e=>e.dataset.ready==="true"',arg=host.first.element_handle(),timeout=15000)
                    context_data={} if article else {'item':site.item(lesson),'step':0,'executed':[]}
                    host.first.evaluate('(e,[id,ctx])=>figureProbe.mount(id,e,ctx)',[figure,context_data])
                    walk=page.evaluate('([s,n])=>figureProbe.walk(s,n)',[args.seed,args.clicks]);row.update(clicks=walk['clicks'],states=walk['states'],untried=walk['left'],unused=walk['unused'])
                    for n,f in enumerate(walk['found']):
                        # Measured again after every font has arrived; what does not come back was never there.
                        page.evaluate('document.fonts.ready.then(()=>true)');problem={**{k:row[k] for k in ('lesson','figure','width')},**{k:f.get(k) for k in ('kind','text','px','when')},'times':f.get('times',1)}
                        path=page.evaluate('([p,k])=>figureProbe.shrink(p,k)',[f['path'],f['key']]) if f['kind']!='控件被盖住' else f['path'][-1:]
                        if path is None:row['unstable']=row.get('unstable',0)+1;continue
                        problem['clicks']=[label+('' if value is None else f'={value}') for label,value in path];clip=page.evaluate('([p,k])=>figureProbe.pose(p,k)',[path,f['key']])
                        if clip:
                            problem['shot']=f'{figure}-{width}-{n+1}.png';page.screenshot(path=str(out/problem['shot']),clip=clip,full_page=True)
                        problems.append(problem)
                except Exception as error:problems.append({**row,'kind':'没有跑完','text':str(error).splitlines()[0],'clicks':[]})
                for text in dict.fromkeys(logged):problems.append({'lesson':lesson,'figure':figure,'width':width,'kind':'控制台错误','text':text,'clicks':[]})
                mine=[x for x in problems if (x['figure'],x['width'])==(figure,width)];row['problems']=len(mine);row['seconds']=round(time.monotonic()-started,1)
                print(('FAIL' if mine else 'ok  '),width,figure,f"{row.get('clicks',0)} clicks {row.get('states',0)} states {row['seconds']}s",flush=True)
                for x in mine:print('     ',x['kind'],x['text'],f"{x.get('px') or ''}",'←',steps(x['clicks']),flush=True)
                context.close();(out/'summary.json').write_text(json.dumps({'status':'fail' if problems else 'pass','seed':args.seed,'skipped':args.skip,'figures':results,'problems':problems},ensure_ascii=False,indent=1))
        browser.close()
    print(f'{"FAIL" if problems else "PASS"} {len(rows)} figures, {len(problems)} problems');return 1 if problems else 0
if __name__=='__main__':sys.exit(main())
