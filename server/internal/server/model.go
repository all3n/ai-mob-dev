package server

import (
	"fmt"
	"strings"
	"time"
)

type App struct {
	Name        string    `json:"name"`
	DisplayName string    `json:"display_name"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type AppSummary struct {
	App
	PreviewCount  int `json:"preview_count"`
	LogCount      int `json:"log_count"`
	ArtifactCount int `json:"artifact_count"`
}

type Preview struct {
	AppName   string    `json:"app_name"`
	Port      int       `json:"port"`
	Protocol  string    `json:"protocol"`
	Title     string    `json:"title,omitempty"`
	URLPath   string    `json:"url_path"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type LogEntry struct {
	ID        string         `json:"id"`
	AppName   string         `json:"app_name"`
	Level     string         `json:"level"`
	Message   string         `json:"message"`
	Fields    map[string]any `json:"fields,omitempty"`
	CreatedAt time.Time      `json:"created_at"`
}

type Artifact struct {
	ID        string            `json:"id"`
	AppName   string            `json:"app_name"`
	Name      string            `json:"name"`
	Kind      string            `json:"kind,omitempty"`
	Path      string            `json:"path,omitempty"`
	URL       string            `json:"url,omitempty"`
	Metadata  map[string]string `json:"metadata,omitempty"`
	CreatedAt time.Time         `json:"created_at"`
}

type Event struct {
	ID        string         `json:"id"`
	AppName   string         `json:"app_name"`
	Type      string         `json:"type"`
	Data      map[string]any `json:"data,omitempty"`
	CreatedAt time.Time      `json:"created_at"`
}

type AppSnapshot struct {
	App       App        `json:"app"`
	Previews  []Preview  `json:"previews"`
	Logs      []LogEntry `json:"logs"`
	Artifacts []Artifact `json:"artifacts"`
}

type ServerSnapshot struct {
	Apps   []AppSummary `json:"apps"`
	Events []Event      `json:"events"`
}

type StoreLimits struct {
	MaxEvents    int
	MaxLogs      int
	MaxArtifacts int
}

func normalizeAppName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if len(name) == 0 || len(name) > 64 {
		return "", fmt.Errorf("app_name must be 1-64 characters")
	}
	for index, character := range name {
		valid := character >= 'a' && character <= 'z' ||
			character >= 'A' && character <= 'Z' ||
			character >= '0' && character <= '9'
		if index > 0 {
			valid = valid || character == '_' || character == '-' || character == '.'
		}
		if !valid {
			return "", fmt.Errorf("app_name contains unsupported character %q", character)
		}
	}
	return name, nil
}

func normalizeLevel(level string) string {
	level = strings.ToLower(strings.TrimSpace(level))
	if level == "" {
		return "info"
	}
	return level
}

func validateLevel(level string) error {
	switch level {
	case "debug", "info", "warn", "error":
		return nil
	default:
		return fmt.Errorf("level must be one of debug, info, warn, error")
	}
}

func validatePort(port int) error {
	if port < 1 || port > 65535 {
		return fmt.Errorf("port must be between 1 and 65535")
	}
	return nil
}

func normalizeProtocol(protocol string) (string, error) {
	protocol = strings.ToLower(strings.TrimSpace(protocol))
	if protocol == "" {
		protocol = "http"
	}
	if protocol != "http" {
		return "", fmt.Errorf("protocol %q is not supported; only http is supported", protocol)
	}
	return protocol, nil
}

func normalizeLimit(limit, fallback, maximum int) int {
	if limit <= 0 {
		limit = fallback
	}
	if limit > maximum {
		return maximum
	}
	return limit
}
