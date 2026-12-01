package spec

import (
	"fmt"
	"net/url"
	"strings"
)

// Proxy is the proxy setting of a tool that reaches the network.
//
// ★ Four shapes, one key:
//
//	""      auto: HTTP_PROXY / HTTPS_PROXY / NO_PROXY decide
//	"auto"  the same explicit spelling of the default
//	"env"   a backwards-compatible alias for auto
//	"none"  no proxy: the tool dials the target itself
//	a URL   that proxy, and the environment is ignored
type Proxy struct {
	// Env asks for the environment's proxy instead of a named one.
	Env bool

	// None explicitly disables both the environment and a named proxy.
	None bool

	// URL is the proxy the file named. It is nil when Env is set.
	URL *url.URL
}

// ParseProxy reads the proxy setting of a tool that reaches the network.
//
// ★ Empty and "auto" follow the process environment. "none" is the explicit
// direct route for a tool that must not inherit a workstation or container
// proxy. "env" remains an alias so existing files keep working.
//
// ★ The schemes are the ones net/http's transport speaks. socks5 is one
//
//	of them — the transport carries its own SOCKS5 dialer — so a socks5
//	proxy needs no extra dependency and no second proxy program.
//
// ★ A wrong proxy is a **hard error**, not a notice: a request that cannot
//
//	leave the machine is not a degraded request, it is a failed one, and
//	the user has to fix the file before the next turn can mean anything.
func ParseProxy(raw string) (Proxy, error) {
	s := strings.TrimSpace(raw)
	switch {
	case s == "", strings.EqualFold(s, "auto"), strings.EqualFold(s, "env"):
		return Proxy{Env: true}, nil
	case strings.EqualFold(s, "none"):
		return Proxy{None: true}, nil
	}
	if !strings.Contains(s, "://") {
		return Proxy{}, fmt.Errorf(
			"proxy %q is not a URL: it must carry a scheme, e.g. http://127.0.0.1:7890", s)
	}
	u, err := url.Parse(s)
	if err != nil {
		return Proxy{}, fmt.Errorf("proxy %q is not a URL: %w", s, err)
	}
	switch u.Scheme {
	case "http", "https", "socks5", "socks5h":
	default:
		return Proxy{}, fmt.Errorf(
			"proxy %q uses the unsupported scheme %q (supported: http, https, socks5, socks5h)",
			s, u.Scheme)
	}
	if u.Host == "" {
		return Proxy{}, fmt.Errorf("proxy %q has no host", s)
	}
	return Proxy{URL: u}, nil
}
