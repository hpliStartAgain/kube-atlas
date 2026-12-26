#!/usr/bin/env python3
"""Subset OFL font sources supplied outside the repository.

Requires fonttools and brotli. Usage: python3 scripts/subset_fonts.py --source /path/to/fonts
The source directory contains NotoSerifSC.ttf and IBMPlexMono-{Regular,Medium}.ttf.
Run scripts/build.py first: headings are read from web/data.
"""
import argparse
import json
from pathlib import Path
import re
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT=Path(__file__).resolve().parent.parent

def heading_text(value):
    """Titles are strings, or inline nodes in course lessons."""
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return heading_text(value.get('code') or value.get('strong') or '')
    return ''.join(heading_text(x) for x in value)

def titles(value):
    if isinstance(value, dict):
        for key, child in value.items():
            if key in ('title', 'label', 'question') and isinstance(child, (str, list)):
                yield heading_text(child)
            yield from titles(child)
    elif isinstance(value, list):
        for child in value:
            yield from titles(child)

def characters():
    """Characters of the first pages, then the ones only an opened lesson, case or figure needs."""
    data=ROOT/'web/data'
    def read(*paths):
        return ''.join(''.join(titles(json.loads(p.read_text()))) for p in paths)
    def scripts(directory):
        return ''.join(p.read_text() for p in sorted((ROOT/'web'/directory).glob('*.js')))
    first=set(read(data/'index.json', data/'syllabus.json')+scripts('ui')+''.join(map(chr,range(32,127))))
    more=set(read(data/'observations.json', *sorted((data/'items').glob('*.json')))+scripts('figures'))-first
    return first, more

def unicode_range(codepoints):
    runs=[]
    for c in sorted(codepoints):
        if runs and c==runs[-1][1]+1:
            runs[-1][1]=c
        else:
            runs.append([c,c])
    return ','.join(f'U+{a:X}' if a==b else f'U+{a:X}-{b:X}' for a,b in runs)

def build(source, output, css):
    first,more=characters()
    latin=set(map(chr,range(32,127)))|set('→←×÷≈≠≤≥…·')
    output.mkdir(parents=True, exist_ok=True)
    faces=[]
    for filename, target, family, weight, chars in [
        ('NotoSerifSC.ttf','title.woff2','Atlas Serif',600,first),
        ('NotoSerifSC.ttf','title-more.woff2','Atlas Serif',600,more),
        ('IBMPlexMono-Regular.ttf','mono-Regular.woff2','Atlas Mono',400,latin),
        ('IBMPlexMono-Medium.ttf','mono-Medium.woff2','Atlas Mono',500,latin),
    ]:
        font=TTFont(source/filename, recalcTimestamp=False)
        if weight==600:
            faces.append((target,unicode_range(set(map(ord,chars))&font.getBestCmap().keys())))
        if 'fvar' in font:
            font=instantiateVariableFont(font, {'wght': weight}, inplace=True)
        options=subset.Options()
        options.flavor='woff2';options.recalc_timestamp=False
        options.name_IDs=['*'];options.name_languages=['*'];options.name_legacy=True
        sub=subset.Subsetter(options=options)
        sub.populate(text=''.join(sorted(chars)));sub.subset(font)
        style='SemiBold' if weight==600 else 'Medium' if weight==500 else 'Regular'
        for record in font['name'].names:
            replacements={1:family,2:style,4:family+' '+style,6:family.replace(' ','')+'-'+style,16:family,17:style}
            if record.nameID in replacements:
                record.string=replacements[record.nameID].encode(record.getEncoding(),errors='replace')
        font.flavor='woff2';font.save(output/target)
        license_name='OFL-NotoSerifSC.txt' if weight==600 else 'OFL-IBMPlexMono.txt'
        (output/license_name).write_bytes((source/license_name).read_bytes())
        print(target, (output/target).stat().st_size)
    # The browser fetches the second file only on pages that use one of its characters.
    rules='\n'.join(f'@font-face{{font-family:"Atlas Serif";src:url(fonts/{t}?v=5) format("woff2");font-weight:600;font-display:swap;unicode-range:{r}}}' for t,r in faces)
    text=re.sub(r'(?:@font-face\{font-family:"Atlas Serif"[^}]*\}\n)+', lambda _: rules+'\n', css.read_text(), count=1)
    css.write_text(text)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,required=True)
    parser.add_argument('--output',type=Path,default=ROOT/'web/fonts')
    parser.add_argument('--css',type=Path,default=ROOT/'web/chart.css')
    args=parser.parse_args();build(args.source,args.output,args.css)
