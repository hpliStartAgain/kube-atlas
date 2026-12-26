#!/usr/bin/env python3
"""Keep every native ES module on the same asset revision."""
import argparse
import json
from pathlib import Path
import re
ROOT=Path(__file__).resolve().parent.parent

def rendered():
    paths=sorted((ROOT/'web').rglob('*.js'))
    return json.dumps({'imports':{'./'+str(p.relative_to(ROOT/'web')):'./'+str(p.relative_to(ROOT/'web'))+'?v=5' for p in paths}},ensure_ascii=False,indent=2)

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--check',action='store_true');args=parser.parse_args()
    p=ROOT/'web/index.html';source=p.read_text();expected=re.sub(r'(<script type="importmap">).*?(</script>)',lambda m:m[1]+rendered()+m[2],source,flags=re.S)
    if args.check:
        if source!=expected:raise SystemExit('ES module cache map is stale: run scripts/update_cache_map.py')
    else:p.write_text(expected)
if __name__=='__main__':main()
