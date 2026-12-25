#!/usr/bin/env python3
"""Execute offline read-only Python examples and list environment-bound examples."""
import argparse,json,re,subprocess,sys
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent
PAT=re.compile(r"python3?\s+-\s*<<\s*['\"]?(\w+)['\"]?\n(.*?)\n\1(?:\n|$)",re.S)
def strings(value,path=''):
 if isinstance(value,dict):
  for k,v in value.items():yield from strings(v,path+'/'+k)
 elif isinstance(value,list):
  for i,v in enumerate(value):yield from strings(v,path+'/'+str(i))
 elif isinstance(value,str):yield path,value

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--artifacts',required=True,type=Path);a=ap.parse_args();a.artifacts.mkdir(parents=True,exist_ok=True);rows=[];seen=set()
 inputs=[]
 for file in (ROOT/'content').rglob('*.json'):
  for path,text in strings(json.loads(file.read_text())):inputs.append((str(file.relative_to(ROOT))+path,text))
 for folder in ['labs','docs/curriculum']:
  for file in (ROOT/folder).rglob('*'):
   if file.is_file()and file.suffix in ['.md','.sh','.py']:inputs.append((str(file.relative_to(ROOT)),file.read_text()))
 for source,text in inputs:
  for m in PAT.finditer(text):
   code=m[2]
   if code in seen:continue
   seen.add(code);row={'source':source}
   if any(x in code for x in ['/proc','/sys','os.environ','ctypes','write_text','write_bytes','.open("w','os.chroot']):row.update(status='environment',reason='requires Linux, privileges, lab setup, or writes')
   else:
    r=subprocess.run([sys.executable,'-c',code],cwd=ROOT,capture_output=True,text=True,timeout=15);row.update(status='pass'if r.returncode==0 and r.stdout.strip()else'fail',code=r.returncode,output=r.stdout,error=r.stderr)
   rows.append(row)
 (a.artifacts/'summary.json').write_text(json.dumps({'status':'fail'if any(r['status']=='fail'for r in rows)else'pass','rows':rows,'scanned':len(inputs)},ensure_ascii=False,indent=2));print(json.dumps({'scanned':len(inputs),'offline':sum(r['status']=='pass'for r in rows),'environment':sum(r['status']=='environment'for r in rows),'failed':[r for r in rows if r['status']=='fail']},ensure_ascii=False))
 if any(r['status']=='fail'for r in rows):raise SystemExit(1)
if __name__=='__main__':main()
