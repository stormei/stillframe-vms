"""Discover compatible cameras on an explicitly selected private IPv4 range."""
from concurrent.futures import ThreadPoolExecutor
import errno
import ipaddress
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

PRIVATE = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))


def addresses(start, end):
    first, last = map(ipaddress.IPv4Address, (start, end))
    if not any(first in network and last in network for network in PRIVATE):
        raise ValueError("Choose a range within one private LAN.")
    count = int(last) - int(first) + 1
    if not 1 <= count <= 256:
        raise ValueError("Choose 1–256 addresses in ascending order.")
    return [str(first + offset) for offset in range(count)]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class SingleDigestAttempt(urllib.request.HTTPDigestAuthHandler):
    def http_error_401(self, req, fp, code, msg, headers):
        if req.has_header("Authorization"):
            return None
        return super().http_error_401(req, fp, code, msg, headers)


def probe(host, username, password):
    endpoint = f"http://{host}/ISAPI/System/deviceInfo"
    credentials = urllib.request.HTTPPasswordMgrWithDefaultRealm()
    credentials.add_password(None, endpoint, username, password)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect(),
                                         SingleDigestAttempt(credentials))
    try:
        request = urllib.request.Request(endpoint)
        with opener.open(request, timeout=1.5) as response:
            payload = response.read(32769)
        if len(payload) > 32768:
            return None
        root = ET.fromstring(payload)
        if root.tag.split("}")[-1] != "DeviceInfo":
            return None
        fields = {child.tag.split("}")[-1]: (child.text or "").strip() for child in root}
        if not fields.get("model"):
            return None
        return dict(host=host, name=(fields.get("deviceName") or host)[:80], model=fields["model"])
    except urllib.error.HTTPError as error:
        with error:
            if error.code == 401 and request.has_header("Authorization"):
                return dict(host=host, name="Possible camera", model="", status="wrong_credentials")
        return None
    except (OSError, ET.ParseError, ValueError) as error:
        reason = getattr(error, "reason", error)
        if getattr(reason, "errno", None) in (errno.EPERM, errno.EACCES):
            raise PermissionError("Local network access denied") from error
        return None


def discover(hosts, username, password):
    with ThreadPoolExecutor(max_workers=12) as pool:
        multicast = pool.submit(onvif_cameras, hosts)
        identified = [item for item in pool.map(lambda host: probe(host, username, password), hosts) if item]
        try:
            results = multicast.result()
        except OSError:
            results = {}
        for item in identified:
            host = item["host"]
            if host in results and item.get("status") == "wrong_credentials":
                item.update(name=results[host]["name"], model="ONVIF")
            results[host] = item
        return [results[host] for host in hosts if host in results]


def onvif_cameras(hosts):
    import socket
    import time
    import uuid
    from urllib.parse import unquote

    discovery = "http://schemas.xmlsoap.org/ws/2005/04/discovery"
    message_id = "uuid:" + str(uuid.uuid4())
    message = f"""<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"
      xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="{discovery}"
      xmlns:n="http://www.onvif.org/ver10/network/wsdl"><s:Header>
      <a:MessageID>{message_id}</a:MessageID><a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To>
      <a:Action>{discovery}/Probe</a:Action></s:Header><s:Body><d:Probe>
      <d:Types>n:NetworkVideoTransmitter</d:Types></d:Probe></s:Body></s:Envelope>"""
    found = {}
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        # Select the interface that routes to the requested camera range.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as route:
            route.connect((hosts[0], 3702))
            interface = route.getsockname()[0]
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(interface))
        sock.bind((interface, 0))
        sock.sendto(message.encode(), ("239.255.255.250", 3702))
        deadline = time.monotonic() + 2.5
        while time.monotonic() < deadline:
            sock.settimeout(max(0.001, deadline - time.monotonic()))
            try:
                packet, (host, _) = sock.recvfrom(65535)
            except socket.timeout:
                break
            if host not in hosts:
                continue
            try:
                root = ET.fromstring(packet)
            except ET.ParseError:
                continue
            if root.findtext(".//{*}RelatesTo", "").strip() != message_id:
                continue
            match = root.find(".//{%s}ProbeMatch" % discovery)
            if match is None:
                continue
            scopes = match.findtext("{*}Scopes", "").split()
            name = next((unquote(v.split("/name/", 1)[1]) for v in scopes if v.startswith("onvif://www.onvif.org/name/")), "ONVIF camera")
            found[host] = dict(host=host, name=name[:80], model="ONVIF", status="stream_path_required")
    return found
