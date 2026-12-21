package server

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestPreviewProxyRewritesRegisteredLocalPort(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/assets/index.html" {
			t.Errorf("upstream path = %q, want /assets/index.html", request.URL.Path)
		}
		if request.URL.Query().Get("cache") != "no" {
			t.Errorf("upstream query = %q, want cache=no", request.URL.RawQuery)
		}
		if !strings.HasPrefix(request.Host, "127.0.0.1:") {
			t.Errorf("upstream host = %q, want loopback", request.Host)
		}
		writer.WriteHeader(http.StatusCreated)
		_, _ = writer.Write([]byte("preview works"))
	}))
	defer upstream.Close()

	parsed, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	var port int
	if _, err := fmt.Sscanf(parsed.Host, "127.0.0.1:%d", &port); err != nil {
		t.Fatal(err)
	}
	store := NewStore(StoreLimits{})
	if _, err := store.RegisterPreview("test_app", port, "http", "Web"); err != nil {
		t.Fatal(err)
	}

	request := httptest.NewRequest(http.MethodGet, "/test_app/"+fmt.Sprint(port)+"/assets/index.html?cache=no", nil)
	recorder := httptest.NewRecorder()
	NewAPI(store, "").Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d; body = %s", recorder.Code, http.StatusCreated, recorder.Body.String())
	}
	if recorder.Body.String() != "preview works" {
		t.Fatalf("body = %q, want preview works", recorder.Body.String())
	}
}

func TestPreviewProxyRejectsUnregisteredPort(t *testing.T) {
	store := NewStore(StoreLimits{})
	request := httptest.NewRequest(http.MethodGet, "/test_app/31234/", nil)
	recorder := httptest.NewRecorder()
	NewAPI(store, "").Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNotFound)
	}
}

func TestMCPRegistersPreviewAndReportsData(t *testing.T) {
	store := NewStore(StoreLimits{})
	mcp := NewMCP(store, "secret")

	initialize := callMCP(t, mcp, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": "2025-11-25",
		},
	})
	result := initialize["result"].(map[string]any)
	if result["protocolVersion"] != "2025-11-25" {
		t.Fatalf("protocol version = %v", result["protocolVersion"])
	}

	callMCP(t, mcp, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "register_preview",
			"arguments": map[string]any{
				"app_name": "test_app",
				"port":     31234,
			},
		},
	})
	callMCP(t, mcp, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "report_log",
			"arguments": map[string]any{
				"app_name": "test_app",
				"level":    "info",
				"message":  "dev server ready",
			},
		},
	})
	callMCP(t, mcp, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "report_artifact",
			"arguments": map[string]any{
				"app_name": "test_app",
				"name":     "app-debug.apk",
				"kind":     "apk",
			},
		},
	})

	snapshot := store.Snapshot(20)
	if len(snapshot.Apps) != 1 || snapshot.Apps[0].Name != "test_app" {
		t.Fatalf("apps = %#v", snapshot.Apps)
	}
	if len(snapshot.Events) < 4 {
		t.Fatalf("events = %#v", snapshot.Events)
	}
	app, exists := store.AppSnapshot("test_app", 20)
	if !exists || len(app.Previews) != 1 || len(app.Logs) != 1 || len(app.Artifacts) != 1 {
		t.Fatalf("app snapshot = %#v", app)
	}
}

func callMCP(t *testing.T, mcp *MCP, payload map[string]any) map[string]any {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(string(body)))
	request.Header.Set("Authorization", "Bearer secret")
	recorder := httptest.NewRecorder()
	mcp.Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("MCP status = %d; body = %s", recorder.Code, recorder.Body.String())
	}
	var response map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response["error"] != nil {
		t.Fatalf("MCP error = %v", response["error"])
	}
	return response
}

func TestAPIRequiresBearerTokenWhenConfigured(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/v1/apps", nil)
	recorder := httptest.NewRecorder()
	NewAPI(NewStore(StoreLimits{}), "secret").Handler().ServeHTTP(recorder, request)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusUnauthorized)
	}
}

func TestAPIProxiesDSHPluginRoutes(t *testing.T) {
	dshUpstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/api/v1/dsh/projects" {
			t.Errorf("dsh path = %q, want /api/v1/dsh/projects", request.URL.Path)
		}
		writer.Header().Set("Content-Type", "application/json")
		writer.WriteHeader(http.StatusOK)
		_, _ = writer.Write([]byte(`{"projects":[{"id":"ws1","title":"ai-mob-dev"}]}`))
	}))
	defer dshUpstream.Close()

	request := httptest.NewRequest(http.MethodGet, "/api/v1/dsh/projects", nil)
	recorder := httptest.NewRecorder()
	NewAPIWithDSH(NewStore(StoreLimits{}), "", dshUpstream.URL).Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body = %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), `"title":"ai-mob-dev"`) {
		t.Fatalf("body = %q, want project title", recorder.Body.String())
	}
}

func TestAPIProxiesAgentGatewayRoutes(t *testing.T) {
	agentUpstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.URL.Path != "/api/v1/dsh/projects" {
			t.Errorf("agent path = %q, want /api/v1/dsh/projects", request.URL.Path)
		}
		writer.Header().Set("Content-Type", "application/json")
		writer.WriteHeader(http.StatusOK)
		_, _ = writer.Write([]byte(`{"projects":[{"id":"gw1","title":"agent gateway"}]}`))
	}))
	defer agentUpstream.Close()

	request := httptest.NewRequest(http.MethodGet, "/api/v1/dsh/projects", nil)
	recorder := httptest.NewRecorder()
	NewAPIWithAgent(NewStore(StoreLimits{}), "", agentUpstream.URL).Handler().ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body = %s", recorder.Code, http.StatusOK, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), `"title":"agent gateway"`) {
		t.Fatalf("body = %q, want agent gateway project title", recorder.Body.String())
	}
}

func TestAPIProxiesDSHPostAndStreamsSSEImmediately(t *testing.T) {
	releaseSecondEvent := make(chan struct{})
	dshUpstream := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch {
		case request.Method == http.MethodPost && request.URL.Path == "/api/v1/dsh/sessions/s1/question":
			if gotAuth := request.Header.Get("Authorization"); gotAuth != "Bearer mob-secret" {
				t.Errorf("upstream Authorization = %q, want Bearer mob-secret", gotAuth)
			}
			bodyBytes, err := io.ReadAll(request.Body)
			if err != nil {
				t.Errorf("read body: %v", err)
			}
			if !strings.Contains(string(bodyBytes), `"callId":"q1"`) {
				t.Errorf("upstream body = %q, want callId q1", string(bodyBytes))
			}
			writer.Header().Set("Content-Type", "application/json")
			writer.WriteHeader(http.StatusConflict)
			_, _ = writer.Write([]byte(`{"error":"Question has already settled"}`))

		case request.Method == http.MethodGet && request.URL.Path == "/api/v1/dsh/events":
			// Deliberately omit text/event-stream subtype parameters or test raw chunked SSE flushing
			writer.Header().Set("Content-Type", "application/octet-stream")
			writer.WriteHeader(http.StatusOK)
			flusher, ok := writer.(http.Flusher)
			if !ok {
				t.Fatal("upstream writer does not implement http.Flusher")
			}
			_, _ = writer.Write([]byte("data: {\"type\":\"ready\"}\n\n"))
			flusher.Flush()
			<-releaseSecondEvent
			_, _ = writer.Write([]byte("data: {\"type\":\"assistant_stream\"}\n\n"))
			flusher.Flush()

		default:
			http.NotFound(writer, request)
		}
	}))
	defer dshUpstream.Close()

	gateway := httptest.NewServer(NewAPIWithAgent(NewStore(StoreLimits{}), "mob-secret", dshUpstream.URL).Handler())
	defer gateway.Close()

	// 1. Verify POST body, auth header, and non-200 status/body passthrough
	postReq, err := http.NewRequest(
		http.MethodPost,
		gateway.URL+"/api/v1/dsh/sessions/s1/question",
		strings.NewReader(`{"callId":"q1","answers":[{"id":"m","selected":["Safe"]}]}`),
	)
	if err != nil {
		t.Fatal(err)
	}
	postReq.Header.Set("Authorization", "Bearer mob-secret")
	postReq.Header.Set("Content-Type", "application/json")

	postResp, err := http.DefaultClient.Do(postReq)
	if err != nil {
		t.Fatal(err)
	}
	defer postResp.Body.Close()
	postBody, _ := io.ReadAll(postResp.Body)
	if postResp.StatusCode != http.StatusConflict {
		t.Fatalf("POST status = %d, want %d; body = %s", postResp.StatusCode, http.StatusConflict, string(postBody))
	}
	if !strings.Contains(string(postBody), "Question has already settled") {
		t.Fatalf("POST body = %q, want error message", string(postBody))
	}

	// 2. Verify unbuffered streaming flush before upstream closes
	sseReq, err := http.NewRequest(http.MethodGet, gateway.URL+"/api/v1/dsh/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	sseReq.Header.Set("Authorization", "Bearer mob-secret")

	sseResp, err := http.DefaultClient.Do(sseReq)
	if err != nil {
		t.Fatal(err)
	}
	defer sseResp.Body.Close()

	lineCh := make(chan string, 4)
	go func() {
		scanner := bufio.NewScanner(sseResp.Body)
		for scanner.Scan() {
			text := scanner.Text()
			if text != "" {
				lineCh <- text
			}
		}
		close(lineCh)
	}()

	select {
	case first := <-lineCh:
		if first != `data: {"type":"ready"}` {
			t.Fatalf("first SSE frame = %q, want ready frame", first)
		}
	case <-time.After(500 * time.Millisecond):
		close(releaseSecondEvent)
		t.Fatal("timed out waiting for immediate proxy flush of first frame")
	}

	close(releaseSecondEvent)

	select {
	case second := <-lineCh:
		if second != `data: {"type":"assistant_stream"}` {
			t.Fatalf("second SSE frame = %q, want assistant_stream frame", second)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatal("timed out waiting for second SSE frame")
	}
}
