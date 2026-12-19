#!/bin/sh
# The server parses a numeric SocketAddr, e.g. 0.0.0.0:3000 or [::1]:3100.
set -eu
listen=${CURSOR_LISTEN_ADDR-127.0.0.1:3000}
host=${listen%:*}
port=${listen##*:}
# A Docker probe needs a fixed, nonzero decimal port. Check without octal
# interpretation or integer overflow, but keep the original URL spelling.
case "$port" in
    ''|*[!0123456789]*) exit 1 ;;
esac
port_number=${port#"${port%%[!0]*}"}
if [ -z "$port_number" ] || [ "${#port_number}" -gt 5 ] || [ "$port_number" -gt 65535 ]; then
    exit 1
fi
case "$host" in
    0.0.0.0) host=127.0.0.1 ;;
    \[*\])
        ipv6=${host#\[}
        ipv6=${ipv6%\]}
        case "$ipv6" in
            *%*) host="[${ipv6%%%*}%25${ipv6#*%}]" ;; # RFC 6874 zone in a URL
            *[!0:]*) ;; # A specific IPv6 bind: probe that address, not ::1.
            *) host='[::1]' ;; # All spellings of the unspecified address.
        esac
        ;;
esac
# Health is local to this container. Never send the probe via an HTTP proxy.
curl --globoff --noproxy '*' --fail --silent --show-error --max-time 2 \
    --output /dev/null "http://$host:$port/__byok-api__/healthz" || exit 1
