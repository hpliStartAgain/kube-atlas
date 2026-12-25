#!/usr/bin/env python3
"""Rebuild site assets, then optionally run all JavaScript and UI checks."""
import argparse,json,os,subprocess,sys
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--font-source',type=Path);ap.add_argument('--artifacts',required=True,type=Path);ap.add_argument('--regress',action='store_true');ap.add_argument('--skip-build',action='store_true',help='check committed assets and run tests without rebuilding fonts or data');a=ap.parse_args();
 if not a.skip_build and not a.font_source:ap.error('--font-source is required for rebuilding; use --skip-build to test existing assets')
 out=a.artifacts.resolve();assert out!=ROOT and ROOT not in out.parents;out.mkdir(parents=True,exist_ok=True);rows=[]
 def run(name,cmd,required=True):
  print('RUN',name,flush=True)
  with(out/(name+'.log')).open('w')as log:r=subprocess.run([str(c)for c in cmd],cwd=ROOT,env=dict(os.environ,PYTHONDONTWRITEBYTECODE='1'),stdout=log,stderr=subprocess.STDOUT)
  rows.append({'name':name,'status':'pass'if r.returncode==0 else'fail'});(out/'summary.json').write_text(json.dumps(rows,indent=2));print(rows[-1],flush=True)
  if r.returncode and required:raise SystemExit(r.returncode)
 if not a.skip_build:
  run('build',[sys.executable,'-B','scripts/build.py']);run('cache-map',[sys.executable,'-B','scripts/update_cache_map.py']);run('fonts',[sys.executable,'-B','scripts/subset_fonts.py','--source',a.font_source])
 run('build-check',[sys.executable,'-B','scripts/build.py','--check']);run('check',[sys.executable,'-B','scripts/check.py','--artifacts',out/'checks'],False)
 if a.regress:
  for file in sorted((ROOT/'tests').glob('*.mjs')):
   if file.name.endswith('.test.mjs'):continue
   run('node-'+file.stem,(['node',file,'--artifacts',out/('node-'+file.stem)] if file.name.startswith('sim') else ['node',file]),False)
  for file in sorted((ROOT/'tests').glob('ui_*.py')):run(file.stem,[sys.executable,'-B',file,'--artifacts',out/file.stem],False)
 if any(r['status']=='fail'for r in rows):raise SystemExit(1)
if __name__=='__main__':main()
