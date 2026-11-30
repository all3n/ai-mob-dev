package server

import (
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultMaxEvents    = 1000
	defaultMaxLogs      = 200
	defaultMaxArtifacts = 100
)

type Store struct {
	mu sync.RWMutex

	apps      map[string]App
	previews  map[string]map[int]Preview
	logs      map[string][]LogEntry
	artifacts map[string][]Artifact
	events    []Event
	limits    StoreLimits
}

var nextID atomic.Uint64

func NewStore(limits StoreLimits) *Store {
	if limits.MaxEvents <= 0 {
		limits.MaxEvents = defaultMaxEvents
	}
	if limits.MaxLogs <= 0 {
		limits.MaxLogs = defaultMaxLogs
	}
	if limits.MaxArtifacts <= 0 {
		limits.MaxArtifacts = defaultMaxArtifacts
	}
	return &Store{
		apps:      make(map[string]App),
		previews:  make(map[string]map[int]Preview),
		logs:      make(map[string][]LogEntry),
		artifacts: make(map[string][]Artifact),
		limits:    limits,
	}
}

func (s *Store) RegisterApp(name, displayName string) (App, error) {
	name, err := normalizeAppName(name)
	if err != nil {
		return App{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	app, exists := s.apps[name]
	if !exists {
		app = App{Name: name, CreatedAt: now}
		s.appendEventLocked(name, "app.registered", map[string]any{"name": name})
	}
	if displayName = trimText(displayName, 128); displayName != "" {
		app.DisplayName = displayName
	}
	app.UpdatedAt = now
	s.apps[name] = app
	return app, nil
}

func (s *Store) RecordLog(appName, level, message string, fields map[string]any) (LogEntry, error) {
	appName, err := normalizeAppName(appName)
	if err != nil {
		return LogEntry{}, err
	}
	message = trimText(message, 16*1024)
	if message == "" {
		return LogEntry{}, fmt.Errorf("message must not be empty")
	}
	level = normalizeLevel(level)
	if err := validateLevel(level); err != nil {
		return LogEntry{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureAppLocked(appName)
	now := time.Now().UTC()
	entry := LogEntry{
		ID:        newID("log"),
		AppName:   appName,
		Level:     level,
		Message:   message,
		Fields:    cloneAnyMap(fields),
		CreatedAt: now,
	}
	s.logs[appName] = appendBounded(s.logs[appName], entry, s.limits.MaxLogs)
	s.touchAppLocked(appName, now)
	s.appendEventLocked(appName, "log", map[string]any{
		"id":      entry.ID,
		"level":   entry.Level,
		"message": entry.Message,
		"fields":  cloneAnyMap(entry.Fields),
	})
	return entry, nil
}

func (s *Store) RecordArtifact(appName, name, kind, path, artifactURL string, metadata map[string]string) (Artifact, error) {
	appName, err := normalizeAppName(appName)
	if err != nil {
		return Artifact{}, err
	}
	name = trimText(name, 256)
	if name == "" {
		return Artifact{}, fmt.Errorf("name must not be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureAppLocked(appName)
	now := time.Now().UTC()
	artifact := Artifact{
		ID:        newID("artifact"),
		AppName:   appName,
		Name:      name,
		Kind:      trimText(kind, 64),
		Path:      trimText(path, 2048),
		URL:       trimText(artifactURL, 2048),
		Metadata:  cloneStringMap(metadata),
		CreatedAt: now,
	}
	s.artifacts[appName] = appendBounded(s.artifacts[appName], artifact, s.limits.MaxArtifacts)
	s.touchAppLocked(appName, now)
	s.appendEventLocked(appName, "artifact", map[string]any{
		"id":       artifact.ID,
		"name":     artifact.Name,
		"kind":     artifact.Kind,
		"path":     artifact.Path,
		"url":      artifact.URL,
		"metadata": cloneStringMap(artifact.Metadata),
	})
	return artifact, nil
}

func (s *Store) RecordEvent(appName, eventType string, data map[string]any) (Event, error) {
	appName, err := normalizeAppName(appName)
	if err != nil {
		return Event{}, err
	}
	eventType = trimText(eventType, 128)
	if eventType == "" {
		return Event{}, fmt.Errorf("type must not be empty")
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureAppLocked(appName)
	now := time.Now().UTC()
	event := s.appendEventLocked(appName, eventType, data)
	s.touchAppLocked(appName, now)
	return event, nil
}

func (s *Store) RegisterPreview(appName string, port int, protocol, title string) (Preview, error) {
	appName, err := normalizeAppName(appName)
	if err != nil {
		return Preview{}, err
	}
	if err := validatePort(port); err != nil {
		return Preview{}, err
	}
	protocol, err = normalizeProtocol(protocol)
	if err != nil {
		return Preview{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureAppLocked(appName)
	now := time.Now().UTC()
	if s.previews[appName] == nil {
		s.previews[appName] = make(map[int]Preview)
	}
	preview, exists := s.previews[appName][port]
	if !exists {
		preview = Preview{
			AppName:   appName,
			Port:      port,
			CreatedAt: now,
		}
	}
	preview.Protocol = protocol
	preview.Title = trimText(title, 256)
	preview.URLPath = fmt.Sprintf("/%s/%d/", appName, port)
	preview.UpdatedAt = now
	s.previews[appName][port] = preview
	s.touchAppLocked(appName, now)
	s.appendEventLocked(appName, "preview.registered", map[string]any{
		"port":     preview.Port,
		"protocol": preview.Protocol,
		"title":    preview.Title,
		"url_path": preview.URLPath,
	})
	return preview, nil
}

func (s *Store) UnregisterPreview(appName string, port int) error {
	appName, err := normalizeAppName(appName)
	if err != nil {
		return err
	}
	if err := validatePort(port); err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	previews := s.previews[appName]
	if _, exists := previews[port]; !exists {
		return fmt.Errorf("preview %s:%d is not registered", appName, port)
	}
	delete(previews, port)
	now := time.Now().UTC()
	s.touchAppLocked(appName, now)
	s.appendEventLocked(appName, "preview.unregistered", map[string]any{"port": port})
	return nil
}

func (s *Store) GetPreview(appName string, port int) (Preview, bool) {
	appName, err := normalizeAppName(appName)
	if err != nil {
		return Preview{}, false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	preview, ok := s.previews[appName][port]
	return preview, ok
}

func (s *Store) ListApps() []AppSummary {
	s.mu.RLock()
	defer s.mu.RUnlock()
	result := make([]AppSummary, 0, len(s.apps))
	for name, app := range s.apps {
		result = append(result, AppSummary{
			App:           app,
			PreviewCount:  len(s.previews[name]),
			LogCount:      len(s.logs[name]),
			ArtifactCount: len(s.artifacts[name]),
		})
	}
	sortAppSummaries(result)
	return result
}

func (s *Store) AppSnapshot(appName string, limit int) (AppSnapshot, bool) {
	appName, err := normalizeAppName(appName)
	if err != nil {
		return AppSnapshot{}, false
	}
	limit = normalizeLimit(limit, 50, 200)
	s.mu.RLock()
	defer s.mu.RUnlock()
	app, ok := s.apps[appName]
	if !ok {
		return AppSnapshot{}, false
	}
	previews := make([]Preview, 0, len(s.previews[appName]))
	for _, preview := range s.previews[appName] {
		previews = append(previews, preview)
	}
	sortPreviews(previews)
	return AppSnapshot{
		App:       app,
		Previews:  previews,
		Logs:      tailLogs(s.logs[appName], limit),
		Artifacts: tailArtifacts(s.artifacts[appName], limit),
	}, true
}

func (s *Store) Snapshot(limit int) ServerSnapshot {
	limit = normalizeLimit(limit, 50, 200)
	return ServerSnapshot{Apps: s.ListApps(), Events: s.Events("", "", limit)}
}

func (s *Store) Events(appName, after string, limit int) []Event {
	if appName != "" {
		if normalized, err := normalizeAppName(appName); err == nil {
			appName = normalized
		} else {
			return []Event{}
		}
	}
	limit = normalizeLimit(limit, 50, 200)

	s.mu.RLock()
	defer s.mu.RUnlock()
	start := 0
	if after != "" {
		for index, event := range s.events {
			if event.ID == after {
				start = index + 1
				break
			}
		}
	}
	result := make([]Event, 0, limit)
	for index := start; index < len(s.events) && len(result) < limit; index++ {
		event := s.events[index]
		if appName == "" || event.AppName == appName {
			result = append(result, cloneEvent(event))
		}
	}
	return result
}

func (s *Store) ensureAppLocked(name string) {
	if _, exists := s.apps[name]; exists {
		return
	}
	now := time.Now().UTC()
	s.apps[name] = App{Name: name, CreatedAt: now, UpdatedAt: now}
	s.appendEventLocked(name, "app.registered", map[string]any{"name": name})
}

func (s *Store) touchAppLocked(name string, now time.Time) {
	app := s.apps[name]
	app.UpdatedAt = now
	s.apps[name] = app
}

func (s *Store) appendEventLocked(appName, eventType string, data map[string]any) Event {
	event := Event{
		ID:        newID("event"),
		AppName:   appName,
		Type:      eventType,
		Data:      cloneAnyMap(data),
		CreatedAt: time.Now().UTC(),
	}
	s.events = appendBounded(s.events, event, s.limits.MaxEvents)
	return event
}

func newID(prefix string) string {
	return fmt.Sprintf("%s-%d-%d", prefix, time.Now().UnixNano(), nextID.Add(1))
}

func trimText(value string, maxLength int) string {
	value = strings.TrimSpace(value)
	if len(value) <= maxLength {
		return value
	}
	return value[:maxLength]
}

func appendBounded[T any](items []T, item T, maximum int) []T {
	items = append(items, item)
	if len(items) > maximum {
		items = items[len(items)-maximum:]
	}
	return items
}

func cloneAnyMap(input map[string]any) map[string]any {
	if input == nil {
		return nil
	}
	result := make(map[string]any, len(input))
	for key, value := range input {
		result[key] = cloneAnyValue(value)
	}
	return result
}

func cloneAnyValue(value any) any {
	switch typed := value.(type) {
	case map[string]any:
		return cloneAnyMap(typed)
	case []any:
		result := make([]any, len(typed))
		for index, item := range typed {
			result[index] = cloneAnyValue(item)
		}
		return result
	default:
		return value
	}
}

func cloneStringMap(input map[string]string) map[string]string {
	if input == nil {
		return nil
	}
	result := make(map[string]string, len(input))
	for key, value := range input {
		result[key] = value
	}
	return result
}

func cloneEvent(event Event) Event {
	event.Data = cloneAnyMap(event.Data)
	return event
}

func tailLogs(items []LogEntry, limit int) []LogEntry {
	start := len(items) - limit
	if start < 0 {
		start = 0
	}
	result := append([]LogEntry(nil), items[start:]...)
	for index := range result {
		result[index].Fields = cloneAnyMap(result[index].Fields)
	}
	return result
}

func tailArtifacts(items []Artifact, limit int) []Artifact {
	start := len(items) - limit
	if start < 0 {
		start = 0
	}
	result := append([]Artifact(nil), items[start:]...)
	for index := range result {
		result[index].Metadata = cloneStringMap(result[index].Metadata)
	}
	return result
}

func sortAppSummaries(items []AppSummary) {
	sort.Slice(items, func(left, right int) bool {
		return items[left].Name < items[right].Name
	})
}

func sortPreviews(items []Preview) {
	sort.Slice(items, func(left, right int) bool {
		return items[left].Port < items[right].Port
	})
}
