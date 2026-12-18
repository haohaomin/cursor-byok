#!/bin/sh
# The server parses a numeric SocketAddr, e.g. 0.0.0.0:3000 or [::1]:3100.
set -eu
listen=${CURSOR_LISTEN_ADDR-127.0.0.1:3000}
host=${listen%:*}
port=${listen##*:}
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
