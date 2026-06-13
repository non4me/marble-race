// Command marbled is the marble-race betting server. It runs the perpetual
// round orchestrator, accepts bets, settles rounds, and serves the REST + SSE
// API (and, if configured, the built frontend) over HTTP.
//
// Configuration (environment):
//
//	ADDR          listen address (default ":8080")
//	DATABASE_URL  Postgres DSN; if empty, an in-memory store is used (demo)
//	STATIC_DIR    directory of built frontend assets to serve at "/"
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/vt/marble-race-betting/internal/api"
	"github.com/vt/marble-race-betting/internal/bet"
	"github.com/vt/marble-race-betting/internal/bus"
	"github.com/vt/marble-race-betting/internal/live"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/round"
	"github.com/vt/marble-race-betting/internal/settle"
	"github.com/vt/marble-race-betting/internal/store"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	addr := envOr("ADDR", ":8080")

	st, closeStore, err := openStore(ctx)
	if err != nil {
		return err
	}
	defer closeStore()

	// Wire the bounded contexts.
	cat := markets.DefaultCatalog()
	b := bus.New(256)
	settler := settle.New(st, cat)
	orch := live.New(cat, round.RealClock{}, settler, b, live.DefaultConfig())
	gw := bet.New(st, orch, bet.DefaultConfig())
	hub := api.NewHub(64)
	srv := api.New(orch, gw, st, hub)

	// Background loops: round cycle + SSE fan-out.
	go func() {
		if err := orch.Run(ctx); err != nil {
			log.Printf("orchestrator stopped: %v", err)
		}
	}()
	go srv.PumpBus(ctx, b)

	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           topHandler(srv.Handler(), os.Getenv("STATIC_DIR")),
		ReadHeaderTimeout: 5 * time.Second,
	}

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shutCtx)
	}()

	log.Printf("marbled listening on %s", addr)
	if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// openStore returns a Postgres store if DATABASE_URL is set, else an in-memory
// store. The returned closer releases any underlying resources.
func openStore(ctx context.Context) (store.Store, func(), error) {
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		log.Print("using in-memory store (set DATABASE_URL for Postgres)")
		return store.NewMemory(), func() {}, nil
	}
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, nil, err
	}
	pg := store.NewPostgres(pool)
	if err := pg.Migrate(ctx); err != nil {
		pool.Close()
		return nil, nil, err
	}
	log.Print("using Postgres store")
	return pg, pool.Close, nil
}

// topHandler routes /api/* to the API and, if staticDir is set, serves built
// frontend assets for everything else with SPA fallback to index.html.
func topHandler(apiHandler http.Handler, staticDir string) http.Handler {
	if staticDir == "" {
		return apiHandler
	}
	files := http.FileServer(http.Dir(staticDir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			apiHandler.ServeHTTP(w, r)
			return
		}
		// SPA fallback: serve index.html for paths without a file extension.
		if !strings.Contains(pathBase(r.URL.Path), ".") {
			http.ServeFile(w, r, staticDir+"/index.html")
			return
		}
		files.ServeHTTP(w, r)
	})
}

func pathBase(p string) string {
	if i := strings.LastIndex(p, "/"); i >= 0 {
		return p[i+1:]
	}
	return p
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
