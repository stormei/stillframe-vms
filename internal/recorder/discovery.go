package recorder

import (
	"context"
	"crypto/rand"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

type element struct {
	XMLName  xml.Name
	Attrs    []xml.Attr `xml:",any,attr"`
	Text     string     `xml:",chardata"`
	Children []element  `xml:",any"`
}

func (x *element) find(name string) *element {
	if x == nil {
		return nil
	}
	if x.XMLName.Local == name {
		return x
	}
	for i := range x.Children {
		if y := x.Children[i].find(name); y != nil {
			return y
		}
	}
	return nil
}
func (x *element) value(name string) string {
	if v := x.find(name); v != nil {
		return strings.TrimSpace(v.Text)
	}
	return ""
}
func uuid() string {
	var b [16]byte
	rand.Read(b[:])
	b[6] = (b[6] & 15) | 64
	b[8] = (b[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func xmlBody(r io.Reader, limit int64) (*element, error) {
	b, e := io.ReadAll(io.LimitReader(r, limit+1))
	if e != nil {
		return nil, e
	}
	if int64(len(b)) > limit {
		return nil, errors.New("XML document too large")
	}
	var x element
	e = xml.Unmarshal(b, &x)
	return &x, e
}
func privateRange(start, end string) ([]netip.Addr, error) {
	a, e := netip.ParseAddr(start)
	b, f := netip.ParseAddr(end)
	if e != nil || f != nil || !a.Is4() || !b.Is4() || !a.IsPrivate() || !b.IsPrivate() || a.Compare(b) > 0 {
		return nil, bad("Choose an ascending private LAN range.")
	}
	var hosts []netip.Addr
	for ip := a; ; ip = ip.Next() {
		if len(hosts) == 256 || !ip.IsPrivate() {
			return nil, bad("Choose 1–256 addresses on one private LAN.")
		}
		hosts = append(hosts, ip)
		if ip == b {
			break
		}
	}
	return hosts, nil
}
func probe(ctx context.Context, c object) (object, error) {
	host := str(c["host"])
	req, e := http.NewRequestWithContext(ctx, "GET", "http://"+host+"/ISAPI/System/deviceInfo", nil)
	if e != nil {
		return nil, e
	}
	res, e := cameraHTTP(c, 1500*time.Millisecond).Do(req)
	if e != nil {
		if errors.Is(e, syscall.EACCES) || errors.Is(e, syscall.EPERM) {
			return nil, problem{503, "Local network access denied."}
		}
		return nil, nil
	}
	defer res.Body.Close()
	if res.StatusCode == 401 && res.Request.Header.Get("Authorization") != "" {
		return object{"name": "Possible camera", "host": host, "model": "", "status": "wrong_credentials"}, nil
	}
	if res.StatusCode != 200 {
		return nil, nil
	}
	x, e := xmlBody(res.Body, 32768)
	if e != nil || x.XMLName.Local != "DeviceInfo" || x.value("model") == "" {
		return nil, nil
	}
	name := x.value("deviceName")
	if name == "" {
		name = host
	}
	return object{"name": name, "host": host, "model": x.value("model")}, nil
}
func multicast(hosts []netip.Addr) map[string]object {
	out := map[string]object{}
	allowed := map[string]bool{}
	for _, h := range hosts {
		allowed[h.String()] = true
	}
	route, e := net.DialUDP("udp4", nil, &net.UDPAddr{IP: hosts[0].AsSlice(), Port: 3702})
	if e != nil {
		return out
	}
	ip := route.LocalAddr().(*net.UDPAddr).IP
	route.Close()
	sock, e := net.ListenUDP("udp4", &net.UDPAddr{IP: ip})
	if e != nil {
		return out
	}
	defer sock.Close()
	raw, e := sock.SyscallConn()
	if e != nil {
		return out
	}
	var optErr error
	var iface [4]byte
	copy(iface[:], ip.To4())
	if e = raw.Control(func(fd uintptr) {
		optErr = syscall.SetsockoptInet4Addr(int(fd), syscall.IPPROTO_IP, syscall.IP_MULTICAST_IF, iface)
	}); e != nil || optErr != nil {
		return out
	}
	message := "uuid:" + uuid()
	const ns = "http://schemas.xmlsoap.org/ws/2005/04/discovery"
	payload := `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="` + ns + `" xmlns:n="http://www.onvif.org/ver10/network/wsdl"><s:Header><a:MessageID>` + message + `</a:MessageID><a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To><a:Action>` + ns + `/Probe</a:Action></s:Header><s:Body><d:Probe><d:Types>n:NetworkVideoTransmitter</d:Types></d:Probe></s:Body></s:Envelope>`
	if _, e = sock.WriteToUDP([]byte(payload), &net.UDPAddr{IP: net.IPv4(239, 255, 255, 250), Port: 3702}); e != nil {
		return out
	}
	sock.SetReadDeadline(time.Now().Add(2500 * time.Millisecond))
	b := make([]byte, 65535)
	for {
		n, addr, e := sock.ReadFromUDP(b)
		if e != nil {
			return out
		}
		host := addr.IP.String()
		if !allowed[host] {
			continue
		}
		var x element
		if xml.Unmarshal(b[:n], &x) != nil || x.value("RelatesTo") != message {
			continue
		}
		match := x.find("ProbeMatch")
		if match == nil || match.XMLName.Space != ns {
			continue
		}
		name := "ONVIF camera"
		for _, s := range strings.Fields(match.value("Scopes")) {
			if v, ok := strings.CutPrefix(s, "onvif://www.onvif.org/name/"); ok {
				if decoded, e := url.PathUnescape(v); e == nil {
					name = decoded
				}
				break
			}
		}
		out[host] = object{"host": host, "name": name, "model": "ONVIF", "status": "stream_path_required"}
	}
}
func (s *Server) discover(w http.ResponseWriter, r *http.Request, d object, u *principal) error {
	if !u.admin() {
		return denied
	}
	if r.Method != "POST" {
		return problem{405, "Unsupported method."}
	}
	hosts, e := privateRange(str(d["start"]), str(d["end"]))
	if e != nil {
		return e
	}
	user, e := required(d["username"], 80)
	if e != nil {
		return e
	}
	pw := str(d["password"])
	if pw == "" || len([]rune(pw)) > 256 {
		return bad("Enter the camera password.")
	}
	if !s.discovery.TryLock() {
		return problem{409, "A camera search is already running."}
	}
	defer s.discovery.Unlock()
	ch := make(chan map[string]object, 1)
	go func() { ch <- multicast(hosts) }()
	results := make([]object, len(hosts))
	jobs := make(chan int, len(hosts))
	for i := range hosts {
		jobs <- i
	}
	close(jobs)
	var wg sync.WaitGroup
	var deniedNetwork bool
	var mu sync.Mutex
	for j := 0; j < min(12, len(hosts)); j++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				if r.Context().Err() != nil {
					return
				}
				found, e := probe(r.Context(), object{"host": hosts[i].String(), "username": user, "password": pw})
				if e != nil {
					mu.Lock()
					deniedNetwork = true
					mu.Unlock()
				}
				results[i] = found
			}
		}()
	}
	wg.Wait()
	found := <-ch
	if deniedNetwork {
		return problem{503, "Local network access denied."}
	}
	for _, v := range results {
		if v == nil {
			continue
		}
		host := str(v["host"])
		if previous := found[host]; previous != nil && v["status"] == "wrong_credentials" {
			v["name"] = previous["name"]
			v["model"] = "ONVIF"
		}
		found[host] = v
	}
	out := []object{}
	for _, v := range found {
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool {
		return netip.MustParseAddr(str(out[i]["host"])).Less(netip.MustParseAddr(str(out[j]["host"])))
	})
	return respond(w, 200, out)
}
