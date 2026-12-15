package main

import (
 "context"
 "encoding/json"
 "fmt"
 "io"
 "net"
 "net/http"
 "os"
 "os/signal"
 "runtime"
 "strings"
 "sync/atomic"
 "syscall"
 "time"
)

const address = "192.0.2.2:8080"
const expectedMarker = "copy-up-marker"

func fields() map[string]string {
 result := map[string]string{}
 b, err := os.ReadFile("/proc/self/status")
 if err != nil { return result }
 for _, line := range strings.Split(string(b), "\n") {
  pair := strings.SplitN(line, ":", 2)
  if len(pair) == 2 { result[pair[0]] = strings.TrimSpace(pair[1]) }
 }
 return result
}

func readOnly(target string) bool {
 b, err := os.ReadFile("/proc/self/mountinfo")
 if err != nil { return false }
 for _, line := range strings.Split(string(b), "\n") {
  parts := strings.Fields(line)
  if len(parts) > 5 && parts[4] == target {
   for _, option := range strings.Split(parts[5], ",") {
    if option == "ro" { return true }
   }
  }
 }
 return false
}

func state() (map[string]any, error) {
 f := fields()
 marker, err := os.ReadFile("/state/marker.txt")
 if err != nil { return nil, err }
 limits := map[string]string{}
 for _, name := range []string{"cpu.max", "memory.max", "memory.swap.max", "pids.max"} {
  b, err := os.ReadFile("/sys/fs/cgroup/" + name)
  if err != nil { return nil, err }
  limits[name] = strings.TrimSpace(string(b))
 }
 return map[string]any{
  "marker": strings.TrimSpace(string(marker)), "pid": os.Getpid(), "ppid": os.Getppid(),
  "uid": os.Getuid(), "gid": os.Getgid(), "noNewPrivs": f["NoNewPrivs"],
  "capEff": f["CapEff"], "seccomp": f["Seccomp"],
  "rootReadOnly": readOnly("/"), "cgroupReadOnly": readOnly("/sys/fs/cgroup"),
  "cgroupLimits": limits, "go": runtime.Version(),
 }, nil
}

func serve() int {
 initial, err := state()
 if err != nil { fmt.Fprintln(os.Stderr, "fixed state unavailable:", err); return 2 }
 if os.Getpid() != 1 || os.Getuid() != 65534 || os.Getgid() != 65534 ||
  initial["noNewPrivs"] != "1" || initial["capEff"] != "0000000000000000" ||
  initial["rootReadOnly"] != true || initial["cgroupReadOnly"] != true || initial["marker"] != expectedMarker {
  fmt.Fprintln(os.Stderr, "fixed container preconditions failed"); return 2
 }
 listener, err := net.Listen("tcp4", address)
 if err != nil { fmt.Fprintln(os.Stderr, "fixed listen failed:", err); return 2 }
 ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
 defer stop()
 ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
 defer cancel()
 var requests atomic.Int32
 server := &http.Server{
  ReadHeaderTimeout: time.Second, WriteTimeout: time.Second, IdleTimeout: time.Second,
  MaxHeaderBytes: 1024,
  Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
   if r.Method != "GET" || r.URL.Path != "/state" || requests.Add(1) > 5 {
    http.Error(w, "fixed request only", http.StatusBadRequest); return
   }
   s, err := state()
   if err != nil { http.Error(w, "state unavailable", http.StatusInternalServerError); return }
   w.Header().Set("Content-Type", "application/json")
   _ = json.NewEncoder(w).Encode(s)
  }),
 }
 fmt.Println(`{"phase":"server-ready"}`)
 done := make(chan error, 1)
 go func() { done <- server.Serve(listener) }()
 select {
 case <-ctx.Done():
  shutdown, close := context.WithTimeout(context.Background(), time.Second)
  defer close()
  _ = server.Shutdown(shutdown)
  <-done
 case err := <-done:
  if err != http.ErrServerClosed { fmt.Fprintln(os.Stderr, "fixed server failed:", err); return 2 }
 }
 fmt.Println(`{"phase":"server-stopped"}`)
 return 0
}

func client() int {
 f := fields()
 if os.Getuid() != 65534 || os.Getgid() != 65534 || f["NoNewPrivs"] != "1" || f["CapEff"] != "0000000000000000" {
  fmt.Fprintln(os.Stderr, "fixed client identity failed"); return 2
 }
 result := map[string]any{"clientUid": os.Getuid(), "clientGid": os.Getgid(), "clientNoNewPrivs": f["NoNewPrivs"],
  "clientCapEff": f["CapEff"], "connected": false, "httpStatus": 0}
 dialer := &net.Dialer{Timeout: 500*time.Millisecond}
 transport := &http.Transport{Proxy: nil, DialContext: dialer.DialContext, DisableKeepAlives: true, ResponseHeaderTimeout: time.Second}
 defer transport.CloseIdleConnections()
 c := &http.Client{Timeout: 1500*time.Millisecond, Transport: transport,
  CheckRedirect: func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }}
 response, err := c.Get("http://"+address+"/state")
 code := 2
 if err != nil {
  result["error"] = err.Error()
 } else {
  defer response.Body.Close()
  result["connected"] = true; result["httpStatus"] = response.StatusCode
  var body map[string]any
  if err := json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&body); err == nil {
   result["response"] = body
   if response.StatusCode == 200 && body["marker"] == expectedMarker { code = 0 }
  } else { result["error"] = "fixed JSON response unavailable" }
 }
 _ = json.NewEncoder(os.Stdout).Encode(result)
 return code
}

func main() {
 if len(os.Args) != 2 { fmt.Fprintln(os.Stderr, "choose fixed mode serve or client"); os.Exit(2) }
 switch os.Args[1] {
 case "serve": os.Exit(serve())
 case "client": os.Exit(client())
 default: os.Exit(2)
 }
}
