package server

import (
	"encoding/json"
	"fmt"
	"net/http"
)

const (
	serverName    = "aidevmob-server"
	serverVersion = "0.1.0"
)

type MCP struct {
	store *Store
	token string
}

func NewMCP(store *Store, token string) *MCP {
	return &MCP{store: store, token: token}
}

func (mcp *MCP) Handler() http.Handler {
	return http.HandlerFunc(mcp.serveHTTP)
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

type toolDefinition struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

type toolContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

func (mcp *MCP) serveHTTP(writer http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		methodNotAllowed(writer, http.MethodPost)
		return
	}
	if !authorized(request, mcp.token) {
		writeError(writer, http.StatusUnauthorized, "missing or invalid bearer token")
		return
	}

	var rpc rpcRequest
	if err := json.NewDecoder(http.MaxBytesReader(writer, request.Body, 2<<20)).Decode(&rpc); err != nil {
		writeRPCError(writer, nil, -32700, "invalid JSON", nil)
		return
	}
	if rpc.JSONRPC != "2.0" || rpc.Method == "" {
		writeRPCError(writer, rpc.ID, -32600, "invalid JSON-RPC request", nil)
		return
	}
	if len(rpc.ID) == 0 {
		if err := mcp.handleNotification(rpc); err != nil {
			writeRPCError(writer, nil, -32602, err.Error(), nil)
			return
		}
		writer.WriteHeader(http.StatusNoContent)
		return
	}

	result, rpcErr := mcp.handleRequest(rpc)
	if rpcErr != nil {
		writeRPCError(writer, rpc.ID, rpcErr.Code, rpcErr.Message, rpcErr.Data)
		return
	}
	writeJSON(writer, http.StatusOK, rpcResponse{JSONRPC: "2.0", ID: rpc.ID, Result: result})
}

func (mcp *MCP) handleNotification(rpc rpcRequest) error {
	switch rpc.Method {
	case "notifications/initialized", "notifications/cancelled":
		return nil
	default:
		return nil
	}
}

func (mcp *MCP) handleRequest(rpc rpcRequest) (any, *rpcError) {
	switch rpc.Method {
	case "initialize":
		return mcp.initialize(rpc.Params)
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		return map[string]any{"tools": toolDefinitions()}, nil
	case "tools/call":
		return mcp.callTool(rpc.Params)
	default:
		return nil, &rpcError{Code: -32601, Message: "method not found"}
	}
}

func (mcp *MCP) initialize(raw json.RawMessage) (any, *rpcError) {
	var params struct {
		ProtocolVersion string `json:"protocolVersion"`
		ClientInfo      any    `json:"clientInfo"`
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &params); err != nil {
			return nil, &rpcError{Code: -32602, Message: "invalid initialize params", Data: err.Error()}
		}
	}
	protocolVersion := params.ProtocolVersion
	if protocolVersion == "" {
		protocolVersion = "2025-11-25"
	}
	return map[string]any{
		"protocolVersion": protocolVersion,
		"capabilities": map[string]any{
			"tools": map[string]any{},
		},
		"serverInfo": map[string]any{
			"name":    serverName,
			"version": serverVersion,
		},
		"instructions": "Use register_preview after a local web server starts. The API exposes the registered preview at /{app_name}/{port}/.",
	}, nil
}

func (mcp *MCP) callTool(raw json.RawMessage) (any, *rpcError) {
	var params struct {
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	if err := json.Unmarshal(raw, &params); err != nil || params.Name == "" {
		return nil, &rpcError{Code: -32602, Message: "tools/call requires a tool name"}
	}
	if params.Arguments == nil {
		params.Arguments = map[string]any{}
	}

	var result any
	var err error
	switch params.Name {
	case "register_app":
		var args struct {
			AppName     string `json:"app_name"`
			DisplayName string `json:"display_name"`
		}
		err = decodeArguments(params.Arguments, &args)
		if err == nil {
			result, err = mcp.store.RegisterApp(args.AppName, args.DisplayName)
		}
	case "report_log":
		var args struct {
			AppName string         `json:"app_name"`
			Level   string         `json:"level"`
			Message string         `json:"message"`
			Fields  map[string]any `json:"fields"`
		}
		err = decodeArguments(params.Arguments, &args)
		if err == nil {
			result, err = mcp.store.RecordLog(args.AppName, args.Level, args.Message, args.Fields)
		}
	case "report_artifact":
		var args struct {
			AppName  string            `json:"app_name"`
			Name     string            `json:"name"`
			Kind     string            `json:"kind"`
			Path     string            `json:"path"`
			URL      string            `json:"url"`
			Metadata map[string]string `json:"metadata"`
		}
		err = decodeArguments(params.Arguments, &args)
		if err == nil {
			result, err = mcp.store.RecordArtifact(args.AppName, args.Name, args.Kind, args.Path, args.URL, args.Metadata)
		}
	case "report_event":
		var args struct {
			AppName string         `json:"app_name"`
			Type    string         `json:"type"`
			Data    map[string]any `json:"data"`
		}
		err = decodeArguments(params.Arguments, &args)
		if err == nil {
			result, err = mcp.store.RecordEvent(args.AppName, args.Type, args.Data)
		}
	case "register_preview":
		var args struct {
			AppName  string `json:"app_name"`
			Port     int    `json:"port"`
			Protocol string `json:"protocol"`
			Title    string `json:"title"`
		}
		err = decodeArguments(params.Arguments, &args)
		if err == nil {
			result, err = mcp.store.RegisterPreview(args.AppName, args.Port, args.Protocol, args.Title)
		}
	case "unregister_preview":
		var args struct {
			AppName string `json:"app_name"`
			Port    int    `json:"port"`
		}
		err = decodeArguments(params.Arguments, &args)
		if err == nil {
			err = mcp.store.UnregisterPreview(args.AppName, args.Port)
			result = map[string]any{"app_name": args.AppName, "port": args.Port, "removed": err == nil}
		}
	case "get_snapshot":
		var args struct {
			AppName string `json:"app_name"`
			Limit   int    `json:"limit"`
		}
		err = decodeArguments(params.Arguments, &args)
		if err == nil && args.AppName != "" {
			var exists bool
			result, exists = mcp.store.AppSnapshot(args.AppName, args.Limit)
			if !exists {
				err = fmt.Errorf("app not found")
			}
		} else if err == nil {
			result = mcp.store.Snapshot(args.Limit)
		}
	default:
		return nil, &rpcError{Code: -32601, Message: "tool not found"}
	}
	if err != nil {
		return toolError(err), nil
	}
	return toolResult(result, false), nil
}

func decodeArguments(arguments map[string]any, output any) error {
	data, err := json.Marshal(arguments)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, output)
}

func toolResult(value any, isError bool) map[string]any {
	payload, err := json.Marshal(value)
	if err != nil {
		payload = []byte(fmt.Sprintf("%v", value))
	}
	return map[string]any{
		"content":           []toolContent{{Type: "text", Text: string(payload)}},
		"isError":           isError,
		"structuredContent": value,
	}
}

func toolError(err error) map[string]any {
	return toolResult(map[string]any{"error": err.Error()}, true)
}

func writeRPCError(writer http.ResponseWriter, id json.RawMessage, code int, message string, data any) {
	if len(id) == 0 {
		id = json.RawMessage("null")
	}
	writeJSON(writer, http.StatusOK, rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error:   &rpcError{Code: code, Message: message, Data: data},
	})
}

func toolDefinitions() []toolDefinition {
	stringProperty := func(description string) map[string]any {
		return map[string]any{"type": "string", "description": description}
	}
	return []toolDefinition{
		{
			Name:        "register_app",
			Description: "Register an application that will send development events.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"app_name"},
				"properties": map[string]any{
					"app_name":     stringProperty("Stable application name, for example test_app."),
					"display_name": stringProperty("Optional human-readable application name."),
				},
			},
		},
		{
			Name:        "report_log",
			Description: "Report a development log line for the mobile client to display.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"app_name", "message"},
				"properties": map[string]any{
					"app_name": stringProperty("Application name."),
					"level":    map[string]any{"type": "string", "enum": []string{"debug", "info", "warn", "error"}},
					"message":  stringProperty("Log message."),
					"fields":   map[string]any{"type": "object", "additionalProperties": true},
				},
			},
		},
		{
			Name:        "report_artifact",
			Description: "Report a build artifact or generated file.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"app_name", "name"},
				"properties": map[string]any{
					"app_name": stringProperty("Application name."),
					"name":     stringProperty("Artifact name."),
					"kind":     stringProperty("Artifact kind, such as apk, report, or log."),
					"path":     stringProperty("Path on the development machine."),
					"url":      stringProperty("Optional URL for the artifact."),
					"metadata": map[string]any{"type": "object", "additionalProperties": stringProperty("Metadata value.")},
				},
			},
		},
		{
			Name:        "report_event",
			Description: "Report a structured development event.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"app_name", "type"},
				"properties": map[string]any{
					"app_name": stringProperty("Application name."),
					"type":     stringProperty("Event type, such as build.started or build.finished."),
					"data":     map[string]any{"type": "object", "additionalProperties": true},
				},
			},
		},
		{
			Name:        "register_preview",
			Description: "Register a local HTTP development server for mobile preview through the API service.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"app_name", "port"},
				"properties": map[string]any{
					"app_name": stringProperty("Application name used in the preview URL."),
					"port":     map[string]any{"type": "integer", "minimum": 1, "maximum": 65535},
					"protocol": map[string]any{"type": "string", "enum": []string{"http"}},
					"title":    stringProperty("Optional preview title."),
				},
			},
		},
		{
			Name:        "unregister_preview",
			Description: "Remove a local HTTP development server registration.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"app_name", "port"},
				"properties": map[string]any{
					"app_name": stringProperty("Application name."),
					"port":     map[string]any{"type": "integer", "minimum": 1, "maximum": 65535},
				},
			},
		},
		{
			Name:        "get_snapshot",
			Description: "Read registered apps, previews, logs, artifacts, and recent events.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"app_name": stringProperty("Optional application name for a focused snapshot."),
					"limit":    map[string]any{"type": "integer", "minimum": 1, "maximum": 200},
				},
			},
		},
	}
}
