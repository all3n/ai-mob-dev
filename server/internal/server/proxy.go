package server

import (
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
)

type PreviewProxy struct {
	store *Store
}

func NewPreviewProxy(store *Store) *PreviewProxy {
	return &PreviewProxy{store: store}
}

func (proxy *PreviewProxy) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	appName, port, remainder, ok := parsePreviewPath(request.URL.Path)
	if !ok {
		writeError(writer, http.StatusNotFound, "preview route not found")
		return
	}
	preview, registered := proxy.store.GetPreview(appName, port)
	if !registered {
		writeError(writer, http.StatusNotFound, "preview is not registered")
		return
	}

	target := &url.URL{
		Scheme: preview.Protocol,
		Host:   "127.0.0.1:" + strconv.Itoa(preview.Port),
	}
	reverseProxy := httputil.NewSingleHostReverseProxy(target)
	originalDirector := reverseProxy.Director
	reverseProxy.Director = func(request *http.Request) {
		originalDirector(request)
		request.URL.Path = remainder
		request.URL.RawPath = ""
		request.Host = target.Host
		request.Header.Set("X-Forwarded-Prefix", preview.URLPath[:len(preview.URLPath)-1])
	}
	reverseProxy.ErrorHandler = func(writer http.ResponseWriter, _ *http.Request, err error) {
		writeError(writer, http.StatusBadGateway, fmt.Sprintf("preview upstream unavailable: %v", err))
	}
	reverseProxy.ServeHTTP(writer, request)
}

func parsePreviewPath(rawPath string) (string, int, string, bool) {
	trimmed := strings.TrimPrefix(rawPath, "/")
	parts := strings.SplitN(trimmed, "/", 3)
	if len(parts) < 2 || parts[0] == "" || parts[1] == "" {
		return "", 0, "", false
	}
	port, err := strconv.Atoi(parts[1])
	if err != nil || validatePort(port) != nil {
		return "", 0, "", false
	}
	if _, err := normalizeAppName(parts[0]); err != nil {
		return "", 0, "", false
	}
	remainder := "/"
	if len(parts) == 3 && parts[2] != "" {
		remainder += parts[2]
	}
	return parts[0], port, remainder, true
}
