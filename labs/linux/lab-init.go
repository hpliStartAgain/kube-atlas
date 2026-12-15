package main

import (
 "encoding/json"
 "fmt"
 "os"
 "runtime"
 "strings"
 "time"
)

// A fixed short-lived workload: no listener, child process or writable payload.
func main() {
 status := map[string]any{"pid":os.Getpid(),"ppid":os.Getppid(),"go":runtime.Version(),"phase":"started"}
 if b,err:=os.ReadFile("/proc/self/status");err==nil {
  for _,line:=range strings.Split(string(b),"\n") {
   for _,key:=range []string{"NSpid:","CapEff:","NoNewPrivs:","Seccomp:"} {
    if strings.HasPrefix(line,key) {status[strings.TrimSuffix(key,":")]=strings.TrimSpace(strings.TrimPrefix(line,key))}
   }
  }
 }
 b,_:=json.Marshal(status);fmt.Println(string(b))
 time.Sleep(3*time.Second)
 fmt.Println(`{"phase":"exiting","exitCode":0}`)
}
