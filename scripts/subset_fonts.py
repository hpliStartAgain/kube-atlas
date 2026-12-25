#!/usr/bin/env python3
"""Subset OFL font sources supplied outside the repository.

Requires fonttools and brotli. Usage: python3 scripts/subset_fonts.py --source /path/to/fonts
The source directory contains NotoSerifSC.ttf and IBMPlexMono-{Regular,Medium}.ttf.
"""
import argparse
import json
from pathlib import Path
import re
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT=Path(__file__).resolve().parent.parent

def titles(value):
    if isinstance(value, dict):
        for key, child in value.items():
            if key in ('title', 'label', 'question') and isinstance(child, str):
                yield child
            yield from titles(child)
    elif isinstance(value, list):
        for child in value:
            yield from titles(child)

def build(source, output):
    content=''.join(''.join(titles(json.loads(p.read_text()))) for p in sorted((ROOT/'content').rglob('*.json')))
    ui=''.join(p.read_text() for directory in ('ui','figures') for p in sorted((ROOT/'web'/directory).glob('*.js')))
    chars=''.join(sorted(set(content+ui)))
    output.mkdir(parents=True, exist_ok=True)
    for filename, target, family, weight in [
        ('NotoSerifSC.ttf','title.woff2','Atlas Serif',600),
        ('IBMPlexMono-Regular.ttf','mono-Regular.woff2','Atlas Mono',400),
        ('IBMPlexMono-Medium.ttf','mono-Medium.woff2','Atlas Mono',500),
    ]:
        font=TTFont(source/filename, recalcTimestamp=False)
        if 'fvar' in font:
            font=instantiateVariableFont(font, {'wght': weight}, inplace=True)
        options=subset.Options()
        options.flavor='woff2';options.recalc_timestamp=False
        options.name_IDs=['*'];options.name_languages=['*'];options.name_legacy=True
        sub=subset.Subsetter(options=options)
        text=chars if weight==600 else ''.join(chr(i) for i in range(32,127))+'→←×÷≈≠≤≥…·'
        sub.populate(text=text);sub.subset(font)
        style='SemiBold' if weight==600 else 'Medium' if weight==500 else 'Regular'
        for record in font['name'].names:
            replacements={1:family,2:style,4:family+' '+style,6:family.replace(' ','')+'-'+style,16:family,17:style}
            if record.nameID in replacements:
                record.string=replacements[record.nameID].encode(record.getEncoding(),errors='replace')
        font.flavor='woff2';font.save(output/target)
        license_name='OFL-NotoSerifSC.txt' if weight==600 else 'OFL-IBMPlexMono.txt'
        (output/license_name).write_bytes((source/license_name).read_bytes())
        print(target, (output/target).stat().st_size)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,required=True)
    parser.add_argument('--output',type=Path,default=ROOT/'web/fonts')
    args=parser.parse_args();build(args.source,args.output)
