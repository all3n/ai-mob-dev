package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/all3n/ai-mob-dev/server/internal/server"
)

func main() {
	var (
		apiAddr       string
		mcpAddr       string
		agentAddr     string
		legacyDshAddr string
		apiToken      string
		mcpToken      string
		maxEvents     int
		maxLogs       int
		maxArtifacts  int
	)
	flag.StringVar(&apiAddr, "api-addr", "127.0.0.1:12541", "API and preview proxy listen address")
	flag.StringVar(&mcpAddr, "mcp-addr", "127.0.0.1:12542", "local MCP HTTP listen address; empty disables MCP")
	flag.StringVar(&agentAddr, "agent-addr", "", "unified agent API gateway HTTP address")
	flag.StringVar(&legacyDshAddr, "dsh-addr", "", "deprecated alias for --agent-addr")
	flag.StringVar(&apiToken, "api-token", "", "optional bearer token required by the API")
	flag.StringVar(&mcpToken, "mcp-token", "", "optional bearer token required by MCP")
	flag.IntVar(&maxEvents, "max-events", 1000, "maximum retained events")
	flag.IntVar(&maxLogs, "max-logs", 200, "maximum retained logs per app")
	flag.IntVar(&maxArtifacts, "max-artifacts", 100, "maximum retained artifacts per app")
	flag.Parse()

	if agentAddr == "" {
		agentAddr = legacyDshAddr
	}
	if agentAddr == "" {
		agentAddr = server.DefaultAgentAddr
	}

	store := server.NewStore(server.StoreLimits{
		MaxEvents:    maxEvents,
		MaxLogs:      maxLogs,
		MaxArtifacts: maxArtifacts,
	})

	servers := make([]*http.Server, 0, 2)
	if apiAddr != "" {
		servers = append(servers, &http.Server{
			Addr:              apiAddr,
			Handler:           server.NewAPIWithAgent(store, apiToken, agentAddr).Handler(),
			ReadHeaderTimeout: 5 * time.Second,
			IdleTimeout:       2 * time.Minute,
		})
	}
	if mcpAddr != "" {
		servers = append(servers, &http.Server{
			Addr:              mcpAddr,
			Handler:           server.NewMCP(store, mcpToken).Handler(),
			ReadHeaderTimeout: 5 * time.Second,
			IdleTimeout:       2 * time.Minute,
		})
	}
	if len(servers) == 0 {
		log.Fatal("at least one of api-addr or mcp-addr must be set")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errCh := make(chan error, len(servers))
	for _, httpServer := range servers {
		go func(httpServer *http.Server) {
			log.Printf("listening on http://%s", httpServer.Addr)
			if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				errCh <- fmt.Errorf("listen %s: %w", httpServer.Addr, err)
			}
		}(httpServer)
	}

	select {
	case <-ctx.Done():
		log.Println("shutting down")
	case err := <-errCh:
		log.Fatal(err)
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, httpServer := range servers {
		if err := httpServer.Shutdown(shutdownCtx); err != nil {
			log.Printf("shutdown %s: %v", httpServer.Addr, err)
		}
	}
}
