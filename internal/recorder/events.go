package recorder

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

func (x *element) all(name string) []*element {
	var out []*element
	if x == nil {
		return out
	}
	if x.XMLName.Local == name {
		out = append(out, x)
	}
	for i := range x.Children {
		out = append(out, x.Children[i].all(name)...)
	}
	return out
}
func (x *element) attr(k string) string {
	for _, a := range x.Attrs {
		if a.Name.Local == k {
			return a.Value
		}
	}
	return ""
}
func esc(s string) string { var b bytes.Buffer; xml.EscapeText(&b, []byte(s)); return b.String() }
func (x element) MarshalXML(enc *xml.Encoder, _ xml.StartElement) error {
	start := xml.StartElement{Name: x.XMLName}
	for _, a := range x.Attrs {
		if a.Name.Space != "xmlns" && a.Name.Local != "xmlns" {
			start.Attr = append(start.Attr, a)
		}
	}
	if e := enc.EncodeToken(start); e != nil {
		return e
	}
	if e := enc.EncodeToken(xml.CharData(x.Text)); e != nil {
		return e
	}
	for _, child := range x.Children {
		if e := enc.Encode(child); e != nil {
			return e
		}
	}
	return enc.EncodeToken(start.End())
}

var hikChannel = regexp.MustCompile(`(?i)^/Streaming/Channels/([1-9][0-9]*)0[12]$`)

func (j *motionJob) mainPath() string {
	p := str(j.c["stream_path"])
	if p == "" {
		return "/Streaming/Channels/" + str(j.c["channel"])
	}
	return p
}
func (j *motionJob) hikReader() {
	channel := hikChannel.FindStringSubmatch(j.mainPath())
	if channel == nil {
		return
	}
	const source = "Camera · Hikvision"
	for j.ctx.Err() == nil {
		func() {
			ctx, cancel := context.WithCancel(j.ctx)
			defer cancel()
			watch := time.AfterFunc(35*time.Second, cancel)
			defer watch.Stop()
			req, e := http.NewRequestWithContext(ctx, "GET", "http://"+str(j.c["host"])+"/ISAPI/Event/notification/alertStream", nil)
			if e != nil {
				return
			}
			resp, e := cameraHTTP(j.c, 0).Do(req)
			if e != nil {
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != 200 {
				return
			}
			var pending []byte
			b := make([]byte, 8192)
			end := []byte("</EventNotificationAlert>")
			for {
				n, e := resp.Body.Read(b)
				if n > 0 {
					watch.Reset(35 * time.Second)
					pending = append(pending, b[:n]...)
					if len(pending) > 65536 {
						pending = pending[len(pending)-65536:]
					}
					for {
						idx := bytes.Index(pending, end)
						if idx < 0 {
							break
						}
						packet := pending[:idx+len(end)]
						pending = pending[idx+len(end):]
						start := bytes.LastIndex(packet, []byte("<EventNotificationAlert"))
						if start < 0 {
							continue
						}
						var x element
						if xml.Unmarshal(packet[start:], &x) != nil {
							continue
						}
						ch := x.value("channelID")
						if ch == "" {
							ch = x.value("dynChannelID")
						}
						kind := strings.ToLower(x.value("eventType"))
						j.send(observation{source: source, motion: ch == channel[1] && (kind == "vmd" || kind == "videomotion") && strings.EqualFold(x.value("eventState"), "active")})
					}
				}
				if e != nil {
					return
				}
			}
		}()
		j.send(observation{source: source, disconnect: true})
		if !wait(j.ctx, 15*time.Second) {
			return
		}
	}
}

const addrNS = "http://www.w3.org/2005/08/addressing"
const devNS = "http://www.onvif.org/ver10/device/wsdl"
const eventsNS = "http://www.onvif.org/ver10/events/wsdl"
const mediaNS = "http://www.onvif.org/ver10/media/wsdl"

func (j *motionJob) soap(client *http.Client, address, action, body, reference string) (*element, error) {
	u, e := url.Parse(address)
	if e != nil || u.Scheme != "http" || u.Hostname() != str(j.c["host"]) || u.User != nil {
		return nil, errors.New("invalid camera event address")
	}
	var nonce [20]byte
	rand.Read(nonce[:])
	stamp := time.Now().UTC().Format("2006-01-02T15:04:05Z")
	h := sha1.New()
	h.Write(nonce[:])
	io.WriteString(h, stamp)
	io.WriteString(h, str(j.c["password"]))
	const ws = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-"
	payload := `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="` + addrNS + `" xmlns:d="` + devNS + `" xmlns:e="` + eventsNS + `" xmlns:w="` + ws + `wssecurity-secext-1.0.xsd" xmlns:u="` + ws + `wssecurity-utility-1.0.xsd" xmlns:n="http://docs.oasis-open.org/wsn/b-2"><s:Header>` + reference + `<a:MessageID>urn:uuid:` + uuid() + `</a:MessageID><a:ReplyTo><a:Address>` + addrNS + `/anonymous</a:Address></a:ReplyTo><a:Action>` + esc(action) + `</a:Action><a:To>` + esc(address) + `</a:To><w:Security><w:UsernameToken><w:Username>` + esc(str(j.c["username"])) + `</w:Username><w:Password Type="` + ws + `username-token-profile-1.0#PasswordDigest">` + base64.StdEncoding.EncodeToString(h.Sum(nil)) + `</w:Password><w:Nonce EncodingType="` + ws + `soap-message-security-1.0#Base64Binary">` + base64.StdEncoding.EncodeToString(nonce[:]) + `</w:Nonce><u:Created>` + stamp + `</u:Created></w:UsernameToken></w:Security></s:Header><s:Body>` + body + `</s:Body></s:Envelope>`
	req, e := http.NewRequestWithContext(j.ctx, "POST", address, strings.NewReader(payload))
	if e != nil {
		return nil, e
	}
	req.Header.Set("Content-Type", `application/soap+xml; charset=utf-8; action="`+action+`"`)
	resp, e := client.Do(req)
	if e != nil {
		return nil, e
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errors.New("camera refused request")
	}
	x, e := xmlBody(resp.Body, 262144)
	if e != nil {
		return nil, e
	}
	if x.find("Fault") != nil {
		return nil, errors.New("camera returned a SOAP fault")
	}
	return x, nil
}
func (j *motionJob) onvifReader() {
	for j.ctx.Err() == nil {
		j.pullEvents()
		j.send(observation{source: "Camera · ONVIF", disconnect: true})
		if !wait(j.ctx, 15*time.Second) {
			return
		}
	}
}
func (j *motionJob) pullEvents() {
	client := cameraHTTP(j.c, 7*time.Second)
	caps := func(category string) string {
		x, e := j.soap(client, "http://"+str(j.c["host"])+"/onvif/device_service", devNS+"/GetCapabilities", "<d:GetCapabilities><d:Category>"+category+"</d:Category></d:GetCapabilities>", "")
		if e != nil {
			return ""
		}
		return x.find(category).value("XAddr")
	}
	events := caps("Events")
	if events == "" {
		return
	}
	media := caps("Media")
	if media == "" {
		return
	}
	profiles, e := j.soap(client, media, mediaNS+"/GetProfiles", `<GetProfiles xmlns="`+mediaNS+`"/>`, "")
	if e != nil {
		return
	}
	tokens := map[string]map[string]bool{"Source": {}, "VideoSourceToken": {}, "VideoSourceConfigurationToken": {}}
	for i, p := range profiles.all("Profiles") {
		if i >= 24 {
			break
		}
		c := p.find("VideoSourceConfiguration")
		if c == nil {
			continue
		}
		x, e := j.soap(client, media, mediaNS+"/GetStreamUri", `<GetStreamUri xmlns="`+mediaNS+`"><StreamSetup xmlns:t="http://www.onvif.org/ver10/schema"><t:Stream>RTP-Unicast</t:Stream><t:Transport><t:Protocol>RTSP</t:Protocol></t:Transport></StreamSetup><ProfileToken>`+esc(p.attr("token"))+`</ProfileToken></GetStreamUri>`, "")
		if e != nil {
			continue
		}
		uri, e := url.Parse(x.value("Uri"))
		if e == nil && uri.RequestURI() == j.mainPath() {
			for name, set := range tokens {
				v := c.value("SourceToken")
				if name == "VideoSourceConfigurationToken" {
					v = c.attr("token")
				}
				if v != "" {
					set[v] = true
				}
			}
		}
	}
	if len(tokens["Source"])+len(tokens["VideoSourceConfigurationToken"]) == 0 {
		return
	}
	sub, e := j.soap(client, events, eventsNS+"/EventPortType/CreatePullPointSubscriptionRequest", "<e:CreatePullPointSubscription><e:InitialTerminationTime>PT2M</e:InitialTerminationTime></e:CreatePullPointSubscription>", "")
	if e != nil {
		return
	}
	ref := sub.find("SubscriptionReference")
	endpoint := ref.value("Address")
	reference := ""
	if params := ref.find("ReferenceParameters"); params != nil {
		for _, child := range params.Children {
			child.Attrs = append(child.Attrs, xml.Attr{Name: xml.Name{Space: addrNS, Local: "IsReferenceParameter"}, Value: "true"})
			b, e := xml.Marshal(child)
			if e != nil {
				return
			}
			reference += string(b)
		}
	}
	defer j.soap(client, endpoint, "http://docs.oasis-open.org/wsn/bw-2/SubscriptionManager/UnsubscribeRequest", "<n:Unsubscribe/>", reference)
	active := false
	expires := time.Now().Add(105 * time.Second)
	for j.ctx.Err() == nil && time.Now().Before(expires) {
		x, e := j.soap(client, endpoint, eventsNS+"/PullPointSubscription/PullMessagesRequest", "<e:PullMessages><e:Timeout>PT3S</e:Timeout><e:MessageLimit>32</e:MessageLimit></e:PullMessages>", reference)
		if e != nil {
			return
		}
		j.send(observation{source: "Camera · ONVIF"})
		for _, note := range x.all("NotificationMessage") {
			if !strings.Contains(strings.ToLower(note.value("Topic")), "motion") {
				continue
			}
			match := false
			for _, item := range note.find("Source").all("SimpleItem") {
				if tokens[item.attr("Name")][item.attr("Value")] {
					match = true
				}
			}
			if !match {
				continue
			}
			for _, item := range note.find("Data").all("SimpleItem") {
				switch strings.ToLower(item.attr("Name")) {
				case "ismotion", "state", "motion":
				default:
					continue
				}
				switch strings.ToLower(item.attr("Value")) {
				case "true", "1":
					active = true
					j.send(observation{source: "Camera · ONVIF", motion: true, held: true})
				case "false", "0":
					j.send(observation{source: "Camera · ONVIF", motion: active, clear: true})
					active = false
				}
			}
		}
		if !wait(j.ctx, 100*time.Millisecond) {
			return
		}
	}
}
