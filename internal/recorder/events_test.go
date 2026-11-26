package recorder

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// An unrelated profile fails GetStreamUri. The second camera channel must still
// subscribe, and only notifications belonging to its video source may trigger.
func TestONVIFSourceSelection(t *testing.T) {
	const base = "http://127.0.0.1"
	const note = "<NotificationMessage><Topic>Rule/Motion</Topic><Message><Source><SimpleItem Name='VideoSourceToken' Value='%SOURCE%'/></Source><Data><SimpleItem Name='IsMotion' Value='%STATE%'/></Data></Message></NotificationMessage>"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		body := string(b)
		switch {
		case strings.Contains(body, "<d:Category>Events"):
			io.WriteString(w, "<Events><XAddr>"+base+"/events</XAddr></Events>")
		case strings.Contains(body, "<d:Category>Media"):
			io.WriteString(w, "<Media><XAddr>"+base+"/media</XAddr></Media>")
		case strings.Contains(body, "<GetProfiles "):
			io.WriteString(w, "<Result><Profiles token='bad'><VideoSourceConfiguration/></Profiles><Profiles token='cam2'><VideoSourceConfiguration token='cfg'><SourceToken>right</SourceToken></VideoSourceConfiguration></Profiles></Result>")
		case strings.Contains(body, "<ProfileToken>bad"):
			http.Error(w, "offline profile", 503)
		case strings.Contains(body, "<ProfileToken>cam2"):
			io.WriteString(w, "<Result><Uri>rtsp://127.0.0.1/selected</Uri></Result>")
		case strings.Contains(body, "<e:CreatePullPointSubscription>"):
			io.WriteString(w, "<SubscriptionReference><Address>"+base+"/pull</Address></SubscriptionReference>")
		case strings.Contains(body, "<e:PullMessages>"):
			io.WriteString(w, "<Response>"+strings.NewReplacer("%SOURCE%", "other", "%STATE%", "true").Replace(note)+strings.NewReplacer("%SOURCE%", "right", "%STATE%", "true").Replace(note)+strings.NewReplacer("%SOURCE%", "right", "%STATE%", "false").Replace(note)+"</Response>")
		case strings.Contains(body, "<n:Unsubscribe"):
			io.WriteString(w, "<Response/>")
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	addr, _ := url.Parse(server.URL)
	old := cameraTransport
	cameraTransport = &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		var dial net.Dialer
		return dial.DialContext(ctx, network, addr.Host)
	}}
	defer func() { cameraTransport.CloseIdleConnections(); cameraTransport = old }()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	j := &motionJob{ctx: ctx, c: object{"host": "127.0.0.1", "stream_path": "/selected", "username": "fixture", "password": "fixture"}, events: make(chan observation, 8)}
	done := make(chan struct{})
	go func() { defer close(done); j.pullEvents() }()
	defer func() { cancel(); <-done }()
	for _, want := range []observation{{source: "Camera · ONVIF"}, {source: "Camera · ONVIF", motion: true, held: true}, {source: "Camera · ONVIF", motion: true, clear: true}} {
		select {
		case got := <-j.events:
			if got != want {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		case <-ctx.Done():
			t.Fatal("missing source-matched ONVIF observations")
		}
	}
}
