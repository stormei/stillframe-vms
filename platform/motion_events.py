"""Read delivered camera events. Each reader belongs to one configured camera."""
import base64
import datetime
import hashlib
import os
import re
import time
import uuid
import urllib.parse as url
import urllib.request as http
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

from discovery import NoRedirect, SingleDigestAttempt


def client(camera):
    origin = "http://" + camera["host"]
    passwords = http.HTTPPasswordMgrWithDefaultRealm()
    passwords.add_password(None, origin, camera["username"], camera["password"])
    return http.build_opener(http.ProxyHandler({}), NoRedirect(), SingleDigestAttempt(passwords))


def hikvision(camera, stop, trigger, heartbeat, set_active):
    path = camera["stream_path"] or "/Streaming/Channels/"+camera["channel"]
    match = re.fullmatch(r"/Streaming/Channels/([1-9][0-9]*)0[12]",path,re.I)
    if not match:
        return
    address = "http://" + camera["host"] + "/ISAPI/Event/notification/alertStream"
    with client(camera).open(address, timeout=35) as response:
        buffer = b""
        while not stop.is_set():
            block = response.read1(8192)
            if not block:
                return
            buffer = (buffer + block)[-65536:]
            while b"</EventNotificationAlert>" in buffer:
                entry, buffer = buffer.split(b"</EventNotificationAlert>", 1)
                begin = entry.rfind(b"<EventNotificationAlert")
                if begin == -1:
                    continue
                root = ET.fromstring(entry[begin:] + b"</EventNotificationAlert>")
                heartbeat("Camera · Hikvision")
                channel = root.findtext("{*}channelID") or root.findtext("{*}dynChannelID")
                if (channel == match.group(1)
                        and root.findtext("{*}eventType", "").lower() in ("vmd", "videomotion")
                        and root.findtext("{*}eventState", "").lower() == "active"):
                    trigger("Camera · Hikvision")


def onvif(camera, stop, trigger, heartbeat, set_active):
    """PullPoint with HTTP Digest and WS-Security. Pin every endpoint to this camera."""
    opener = client(camera)
    host = camera["host"]
    def call(address, action, body, reference=""):
        target = url.urlsplit(address)
        if target.scheme != "http" or target.hostname != host or target.username or target.password:
            raise ValueError("Invalid camera event endpoint")
        nonce = os.urandom(20)
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        digest = base64.b64encode(hashlib.sha1(nonce + stamp.encode() + camera["password"].encode()).digest()).decode()
        ws = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-"
        xml = f"""<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"
          xmlns:a="http://www.w3.org/2005/08/addressing" xmlns:d="http://www.onvif.org/ver10/device/wsdl"
          xmlns:e="http://www.onvif.org/ver10/events/wsdl" xmlns:w="{ws}wssecurity-secext-1.0.xsd"
          xmlns:u="{ws}wssecurity-utility-1.0.xsd" xmlns:n="http://docs.oasis-open.org/wsn/b-2">
          <s:Header>{reference}<a:MessageID>urn:uuid:{uuid.uuid4()}</a:MessageID><a:ReplyTo><a:Address>http://www.w3.org/2005/08/addressing/anonymous</a:Address></a:ReplyTo><a:Action>{action}</a:Action><a:To>{escape(address)}</a:To>
          <w:Security><w:UsernameToken><w:Username>{escape(camera['username'])}</w:Username>
          <w:Password Type="{ws}username-token-profile-1.0#PasswordDigest">{digest}</w:Password>
          <w:Nonce EncodingType="{ws}soap-message-security-1.0#Base64Binary">{base64.b64encode(nonce).decode()}</w:Nonce>
          <u:Created>{stamp}</u:Created></w:UsernameToken></w:Security></s:Header>
          <s:Body>{body}</s:Body></s:Envelope>"""
        req = http.Request(address, xml.encode(), {"Content-Type":f'application/soap+xml; charset=utf-8; action="{action}"'})
        with opener.open(req, timeout=7) as response:
            data = response.read(262145)
        if len(data) > 262144:
            raise ValueError("Oversized event response")
        root = ET.fromstring(data)
        if root.find(".//{*}Fault") is not None:
            raise ValueError("Camera refused event subscription")
        return root

    service = "http://www.onvif.org/ver10/"
    caps = call("http://" + host + "/onvif/device_service", service+"device/wsdl/GetCapabilities",
                "<d:GetCapabilities><d:Category>Events</d:Category></d:GetCapabilities>")
    address = caps.findtext(".//{*}Events/{*}XAddr", "")
    # A multi-input recorder may report motion from other video sources.
    # Resolve the configured RTSP URI to its ONVIF video-source token.
    media = call("http://"+host+"/onvif/device_service", service+"device/wsdl/GetCapabilities",
                 "<d:GetCapabilities><d:Category>Media</d:Category></d:GetCapabilities>")
    media_url = media.findtext(".//{*}Media/{*}XAddr", "")
    profiles = call(media_url, service+"media/wsdl/GetProfiles",
                    '<GetProfiles xmlns="http://www.onvif.org/ver10/media/wsdl"/>')
    expected = camera["stream_path"] or "/Streaming/Channels/"+camera["channel"]
    tokens = {"VideoSourceToken":set(),"VideoSourceConfigurationToken":set(),"Source":set()}
    for profile in profiles.findall(".//{*}Profiles")[:24]:
        if stop.is_set():
            return
        config = profile.find("{*}VideoSourceConfiguration")
        if config is None:
            continue
        response = call(media_url, service+"media/wsdl/GetStreamUri",
            '<GetStreamUri xmlns="http://www.onvif.org/ver10/media/wsdl"><StreamSetup xmlns:t="http://www.onvif.org/ver10/schema"><t:Stream>RTP-Unicast</t:Stream><t:Transport><t:Protocol>RTSP</t:Protocol></t:Transport></StreamSetup><ProfileToken>'
            +escape(profile.get("token",""))+'</ProfileToken></GetStreamUri>')
        uri = url.urlsplit(response.findtext(".//{*}Uri",""))
        if uri.path + ("?"+uri.query if uri.query else "") == expected:
            tokens["VideoSourceToken"].add(config.findtext("{*}SourceToken",""))
            tokens["VideoSourceConfigurationToken"].add(config.get("token",""))
            tokens["Source"].add(config.findtext("{*}SourceToken",""))
    if not any(tokens.values()):
        return
    events = service + "events/wsdl/"
    sub = call(address, events+"EventPortType/CreatePullPointSubscriptionRequest",
               "<e:CreatePullPointSubscription><e:InitialTerminationTime>PT2M</e:InitialTerminationTime></e:CreatePullPointSubscription>")
    endpoint = sub.findtext(".//{*}SubscriptionReference/{*}Address", "")
    params=sub.find(".//{*}SubscriptionReference/{*}ReferenceParameters")
    reference=""
    if params is not None:
        for child in params:
            child.set("{http://www.w3.org/2005/08/addressing}IsReferenceParameter","true")
            reference+=ET.tostring(child,encoding="unicode")
    active = False
    expires = time.monotonic()+105
    try:
        while not stop.is_set() and time.monotonic()<expires:
            data = call(endpoint,events+"PullPointSubscription/PullMessagesRequest",
                        "<e:PullMessages><e:Timeout>PT3S</e:Timeout><e:MessageLimit>32</e:MessageLimit></e:PullMessages>",reference)
            heartbeat("Camera · ONVIF")
            for note in data.findall(".//{*}NotificationMessage"):
                topic = note.findtext("{*}Topic","").lower()
                source = note.findall(".//{*}Source/{*}SimpleItem")
                if "motion" not in topic or not any(i.get("Value") and i.get("Value") in tokens.get(i.get("Name"),()) for i in source):
                    continue
                for item in note.findall(".//{*}Data/{*}SimpleItem"):
                    if item.get("Name","").lower() in ("ismotion","state","motion"):
                        value=item.get("Value","").lower()
                        if value in ("true","1","false","0"):
                            if active or value in ("true","1"):
                                trigger("Camera · ONVIF")
                            active=value in ("true","1")
                            set_active("Camera · ONVIF",active)
            stop.wait(.1)
    finally:
        call(endpoint, "http://docs.oasis-open.org/wsn/bw-2/SubscriptionManager/UnsubscribeRequest", "<n:Unsubscribe/>",reference)
