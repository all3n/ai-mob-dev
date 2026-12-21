package server

import (
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
)

const DefaultAgentAddr = "127.0.0.1:12545"

type API struct {
	store     *Store
	token     string
	agentAddr string
	proxy     *PreviewProxy
}

func NewAPI(store *Store, token string) *API {
	return NewAPIWithAgent(store, token, DefaultAgentAddr)
}

// NewAPIWithDSH is kept as a compatibility alias. The address now points at the unified agent
// gateway, which still accepts the canonical /api/v1/dsh/* routes.
func NewAPIWithDSH(store *Store, token string, dshAddr string) *API {
	return NewAPIWithAgent(store, token, dshAddr)
}

func NewAPIWithAgent(store *Store, token string, agentAddr string) *API {
	if strings.TrimSpace(agentAddr) == "" {
		agentAddr = DefaultAgentAddr
	}
	return &API{
		store:     store,
		token:     token,
		agentAddr: agentAddr,
		proxy:     NewPreviewProxy(store),
	}
}

func (api *API) Handler() http.Handler {
	return http.HandlerFunc(api.serveHTTP)
}

func (api *API) serveHTTP(writer http.ResponseWriter, request *http.Request) {
	if request.URL.Path == "/healthz" {
		if request.Method != http.MethodGet {
			methodNotAllowed(writer, http.MethodGet)
			return
		}
		writeJSON(writer, http.StatusOK, map[string]any{"status": "ok"})
		return
	}
	if !authorized(request, api.token) {
		writeError(writer, http.StatusUnauthorized, "missing or invalid bearer token")
		return
	}
	if isAgentPath(request.URL.Path) {
		api.serveAgent(writer, request)
		return
	}
	if strings.HasPrefix(request.URL.Path, "/api/v1/") || request.URL.Path == "/api/v1" {
		api.serveAPI(writer, request)
		return
	}
	api.proxy.ServeHTTP(writer, request)
}

func isAgentPath(path string) bool {
	for _, prefix := range []string{"/api/v1/dsh", "/api/v1/workbuddy", "/api/v1/doubao", "/api/v1/agent"} {
		if path == prefix || strings.HasPrefix(path, prefix+"/") {
			return true
		}
	}
	return false
}

func (api *API) serveAgent(writer http.ResponseWriter, request *http.Request) {
	api.serveUpstream(writer, request, api.agentAddr, "agent gateway", "agent API gateway")
}

func (api *API) serveUpstream(writer http.ResponseWriter, request *http.Request, addr string, label string, description string) {
	targetURL := addr
	if !strings.Contains(targetURL, "://") {
		targetURL = "http://" + targetURL
	}
	target, err := url.Parse(targetURL)
	if err != nil {
		writeError(writer, http.StatusBadGateway, fmt.Sprintf("invalid %s upstream address: %v", label, err))
		return
	}
	reverseProxy := httputil.NewSingleHostReverseProxy(target)
	reverseProxy.FlushInterval = -1
	originalDirector := reverseProxy.Director
	reverseProxy.Director = func(req *http.Request) {
		originalDirector(req)
		req.Host = target.Host
	}
	reverseProxy.ErrorHandler = func(writer http.ResponseWriter, _ *http.Request, err error) {
		writeError(writer, http.StatusBadGateway, fmt.Sprintf("%s unavailable on %s: %v", description, addr, err))
	}
	reverseProxy.ServeHTTP(writer, request)
}

func (api *API) serveAPI(writer http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodGet {
		methodNotAllowed(writer, http.MethodGet)
		return
	}
	path := strings.TrimPrefix(request.URL.Path, "/api/v1")
	path = strings.TrimPrefix(path, "/")
	switch {
	case path == "" || path == "snapshot":
		writeJSON(writer, http.StatusOK, api.store.Snapshot(queryLimit(request, 50)))
	case path == "apps":
		writeJSON(writer, http.StatusOK, map[string]any{"apps": api.store.ListApps()})
	case path == "events":
		writeJSON(writer, http.StatusOK, map[string]any{
			"events": api.store.Events(request.URL.Query().Get("app_name"), request.URL.Query().Get("after"), queryLimit(request, 50)),
		})
	case strings.HasPrefix(path, "apps/"):
		api.serveApp(writer, request, strings.TrimPrefix(path, "apps/"))
	default:
		writeError(writer, http.StatusNotFound, "api route not found")
	}
}

func (api *API) serveApp(writer http.ResponseWriter, request *http.Request, path string) {
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		writeError(writer, http.StatusBadRequest, "app name is required")
		return
	}
	appName := parts[0]
	limit := queryLimit(request, 50)
	if len(parts) == 1 {
		snapshot, exists := api.store.AppSnapshot(appName, limit)
		if !exists {
			writeError(writer, http.StatusNotFound, "app not found")
			return
		}
		writeJSON(writer, http.StatusOK, snapshot)
		return
	}
	if len(parts) != 2 {
		writeError(writer, http.StatusNotFound, "app route not found")
		return
	}
	switch parts[1] {
	case "logs":
		snapshot, exists := api.store.AppSnapshot(appName, limit)
		if !exists {
			writeError(writer, http.StatusNotFound, "app not found")
			return
		}
		writeJSON(writer, http.StatusOK, map[string]any{"logs": snapshot.Logs})
	case "artifacts":
		snapshot, exists := api.store.AppSnapshot(appName, limit)
		if !exists {
			writeError(writer, http.StatusNotFound, "app not found")
			return
		}
		writeJSON(writer, http.StatusOK, map[string]any{"artifacts": snapshot.Artifacts})
	case "previews":
		snapshot, exists := api.store.AppSnapshot(appName, limit)
		if !exists {
			writeError(writer, http.StatusNotFound, "app not found")
			return
		}
		writeJSON(writer, http.StatusOK, map[string]any{"previews": snapshot.Previews})
	default:
		writeError(writer, http.StatusNotFound, "app route not found")
	}
}

func queryLimit(request *http.Request, fallback int) int {
	value, err := strconv.Atoi(request.URL.Query().Get("limit"))
	if err != nil {
		return fallback
	}
	return normalizeLimit(value, fallback, 200)
}
