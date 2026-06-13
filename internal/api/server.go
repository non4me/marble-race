package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/vt/marble-race-betting/internal/bet"
	"github.com/vt/marble-race-betting/internal/bus"
	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/live"
	"github.com/vt/marble-race-betting/internal/round"
	"github.com/vt/marble-race-betting/internal/sim"
	"github.com/vt/marble-race-betting/internal/store"
	"github.com/vt/marble-race-betting/internal/wallet"
)

// Game is the live view the API reads from (satisfied by *live.Orchestrator).
type Game interface {
	Snapshot() live.Snapshot
	// CourseForRound returns a round's seed-derived geometry (geometry only, never
	// the seed), gated to the current round from RACING onward. False otherwise.
	CourseForRound(roundID string) (sim.CourseDesc, bool)
}

// Bets accepts wagers (satisfied by *bet.Gateway).
type Bets interface {
	Accept(ctx context.Context, req bet.Request) (bet.Receipt, error)
}

// Wallets exposes per-bettor money state (satisfied by store.Store).
type Wallets interface {
	Wallet(ctx context.Context, bettorID string) (wallet.Wallet, error)
	Credit(ctx context.Context, bettorID string, amount domain.Money, ref string) (wallet.Wallet, error)
	BetsForBettor(ctx context.Context, bettorID string) ([]store.Bet, error)
}

// Server is the HTTP surface. It is constructed with the live game, the bet
// gateway, the wallet store, and an SSE hub.
type Server struct {
	game Game
	bets Bets
	wal  Wallets
	hub  *Hub
}

// New builds the API server.
func New(game Game, bets Bets, wal Wallets, hub *Hub) *Server {
	return &Server{game: game, bets: bets, wal: wal, hub: hub}
}

// Handler returns the routed http.Handler for the API.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", s.handleState)
	mux.HandleFunc("GET /api/course", s.handleCourse)
	mux.HandleFunc("POST /api/bets", s.handleBets)
	mux.HandleFunc("GET /api/wallet", s.handleWallet)
	mux.HandleFunc("GET /api/history", s.handleHistory)
	mux.HandleFunc("POST /api/credit", s.handleCredit)
	mux.HandleFunc("GET /api/stream", s.handleStream)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	return mux
}

// PumpBus subscribes to round state changes (and in-running reprices) and
// forwards them to SSE clients. Run it in a goroutine for the server's lifetime.
// In-running ticks are re-broadcast as a RACING "state" event so the existing
// client refetch path picks up the repriced board with no client-side change.
func (s *Server) PumpBus(ctx context.Context, b *bus.Bus) {
	stateSub := b.Subscribe(round.EvRoundStateChanged)
	inRunSub := b.Subscribe(live.EvInRunning)
	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-stateSub:
			if !ok {
				return
			}
			sc, ok := ev.Payload.(round.StateChange)
			if !ok {
				continue
			}
			s.broadcastLive(liveEvent{
				Type:    "state",
				RoundID: string(sc.RoundID),
				State:   sc.To.String(),
				Commit:  sc.Commit,
				Seed:    sc.Seed,
			})
		case ev, ok := <-inRunSub:
			if !ok {
				return
			}
			s.broadcastLive(liveEvent{
				Type:    "state",
				RoundID: string(ev.RoundID),
				State:   round.StateRacing.String(),
			})
		}
	}
}

// broadcastLive marshals and fans out one SSE event, dropping it on a marshal
// error rather than killing the pump.
func (s *Server) broadcastLive(e liveEvent) {
	msg, err := json.Marshal(e)
	if err != nil {
		return
	}
	s.hub.Broadcast(msg)
}

// liveEvent is the SSE payload for a round state change.
type liveEvent struct {
	Type    string `json:"type"`
	RoundID string `json:"round_id"`
	State   string `json:"state"`
	Commit  string `json:"commit,omitempty"`
	Seed    string `json:"seed,omitempty"`
}

func (s *Server) handleState(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.game.Snapshot())
}

// handleCourse serves course geometry for the renderer in one of two modes:
//
//   - ?round_id=… resolves the live round's seed-derived geometry (procedural
//     tracks differ every race), served only from RACING onward and carrying
//     geometry only — never the seed. This is the path the 3D renderer uses.
//   - ?track=…&version=…&n=… returns a static course's geometry. It is pure (a
//     deterministic function of the three params) and cacheable, kept for static
//     tracks and tooling.
func (s *Server) handleCourse(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if roundID := q.Get("round_id"); roundID != "" {
		course, ok := s.game.CourseForRound(roundID)
		if !ok {
			writeErr(w, http.StatusNotFound, "UNKNOWN_COURSE", "no revealed geometry for round "+roundID)
			return
		}
		// Geometry is immutable per round_id, so it is safe to cache hard.
		w.Header().Set("Cache-Control", "public, max-age=300")
		writeJSON(w, http.StatusOK, course)
		return
	}

	track := q.Get("track")
	version := q.Get("version")
	n, err := strconv.Atoi(q.Get("n"))
	if err != nil || n < 2 || n > 64 {
		writeErr(w, http.StatusBadRequest, "INVALID_REQUEST", "n must be an integer in [2,64]")
		return
	}
	course, ok := sim.LookupCourse(track, version, n)
	if !ok {
		writeErr(w, http.StatusNotFound, "UNKNOWN_COURSE", "no course "+track+"@"+version)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	writeJSON(w, http.StatusOK, course.Describe())
}

func (s *Server) handleBets(w http.ResponseWriter, r *http.Request) {
	var req bet.Request
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_REQUEST", "malformed body")
		return
	}
	rec, err := s.bets.Accept(r.Context(), req)
	if err != nil {
		reason := bet.ReasonOf(err)
		writeErr(w, statusForReason(reason), string(reason), err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, rec)
}

func (s *Server) handleWallet(w http.ResponseWriter, r *http.Request) {
	bettor := r.URL.Query().Get("bettor")
	if bettor == "" {
		writeErr(w, http.StatusBadRequest, "INVALID_REQUEST", "missing bettor")
		return
	}
	wlt, err := s.wal.Wallet(r.Context(), bettor)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, wlt)
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	bettor := r.URL.Query().Get("bettor")
	if bettor == "" {
		writeErr(w, http.StatusBadRequest, "INVALID_REQUEST", "missing bettor")
		return
	}
	bets, err := s.wal.BetsForBettor(r.Context(), bettor)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, bets)
}

func (s *Server) handleCredit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Bettor string       `json:"bettor"`
		Amount domain.Money `json:"amount"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "INVALID_REQUEST", "malformed body")
		return
	}
	if req.Bettor == "" || req.Amount <= 0 {
		writeErr(w, http.StatusBadRequest, "INVALID_REQUEST", "bettor and positive amount required")
		return
	}
	wlt, err := s.wal.Credit(r.Context(), req.Bettor, req.Amount, "demo-topup")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, wlt)
}

func (s *Server) handleStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	ch, cancel := s.hub.Subscribe()
	defer cancel()

	// Prime the connection so EventSource fires onopen immediately.
	_, _ = w.Write([]byte(": connected\n\n"))
	flusher.Flush()

	for {
		select {
		case <-r.Context().Done():
			return
		case msg, ok := <-ch:
			if !ok {
				return
			}
			_, _ = w.Write([]byte("data: "))
			_, _ = w.Write(msg)
			_, _ = w.Write([]byte("\n\n"))
			flusher.Flush()
		}
	}
}

// statusForReason maps a typed rejection to an HTTP status.
func statusForReason(reason bet.RejectionReason) int {
	switch reason {
	case bet.ReasonInvalidRequest:
		return http.StatusBadRequest
	case bet.ReasonRoundNotAccepting, bet.ReasonSlippageExceeded, bet.ReasonMarketAlreadyBet:
		return http.StatusConflict
	case bet.ReasonUnknownSelection, bet.ReasonLimitExceeded:
		return http.StatusUnprocessableEntity
	case bet.ReasonInsufficientFunds:
		return http.StatusPaymentRequired
	default:
		return http.StatusInternalServerError
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, code, detail string) {
	writeJSON(w, status, map[string]string{"error": code, "detail": detail})
}
