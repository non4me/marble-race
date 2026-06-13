package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/vt/marble-race-betting/internal/bet"
	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/live"
	"github.com/vt/marble-race-betting/internal/sim"
	"github.com/vt/marble-race-betting/internal/store"
)

// fakeGame returns a canned snapshot and, optionally, a canned round geometry.
type fakeGame struct {
	snap      live.Snapshot
	course    sim.CourseDesc
	courseRnd string // round id for which course is served; "" => none
}

func (f fakeGame) Snapshot() live.Snapshot { return f.snap }

func (f fakeGame) CourseForRound(roundID string) (sim.CourseDesc, bool) {
	if f.courseRnd != "" && f.courseRnd == roundID {
		return f.course, true
	}
	return sim.CourseDesc{}, false
}

// fakeBets returns a preset receipt or error.
type fakeBets struct {
	rec bet.Receipt
	err error
}

func (f fakeBets) Accept(context.Context, bet.Request) (bet.Receipt, error) {
	return f.rec, f.err
}

func newTestServer(game Game, bets Bets, wal Wallets) *httptest.Server {
	srv := New(game, bets, wal, NewHub(8))
	return httptest.NewServer(srv.Handler())
}

func TestStateEndpoint(t *testing.T) {
	game := fakeGame{snap: live.Snapshot{RoundID: "round-7", State: "BETTING_OPEN"}}
	ts := newTestServer(game, fakeBets{}, store.NewMemory())
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/state")
	if err != nil {
		t.Fatalf("GET state: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("status %d", resp.StatusCode)
	}
	var snap live.Snapshot
	if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if snap.RoundID != "round-7" || snap.State != "BETTING_OPEN" {
		t.Fatalf("snapshot %+v", snap)
	}
}

func TestCourseEndpointByRoundID(t *testing.T) {
	want := sim.CourseDesc{
		Gravity: [3]float64{0, -9.8, 0},
		Nodes:   []sim.NodeDesc{{Kind: "seesaw", Collider: sim.ColliderDesc{Kind: "box"}}},
	}
	game := fakeGame{course: want, courseRnd: "round-7"}
	ts := newTestServer(game, fakeBets{}, store.NewMemory())
	defer ts.Close()

	// Matching round id during reveal: geometry (incl. dynamic nodes) is served.
	resp, err := http.Get(ts.URL + "/api/course?round_id=round-7")
	if err != nil {
		t.Fatalf("GET course: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("status %d, want 200", resp.StatusCode)
	}
	var got sim.CourseDesc
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(got.Nodes) != 1 || got.Nodes[0].Kind != "seesaw" {
		t.Fatalf("course nodes = %+v, want one seesaw", got.Nodes)
	}

	// A different / not-yet-revealed round id yields 404 — the seed-derived
	// geometry is never served outside the gated current round.
	resp2, err := http.Get(ts.URL + "/api/course?round_id=round-99")
	if err != nil {
		t.Fatalf("GET course (other round): %v", err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusNotFound {
		t.Fatalf("other round status %d, want 404", resp2.StatusCode)
	}
}

func TestBetAcceptedReturns201(t *testing.T) {
	bets := fakeBets{rec: bet.Receipt{Bet: store.Bet{ID: "b1", Status: store.BetAccepted}}}
	ts := newTestServer(fakeGame{}, bets, store.NewMemory())
	defer ts.Close()

	body := `{"bettor_id":"alice","round_id":"r1","client_key":"k","stake":10,"currency":"PLN","selections":[{"selection":{"market":"WINNER","outcome":"marble_1"},"displayed_odds":650}]}`
	resp, err := http.Post(ts.URL+"/api/bets", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatalf("POST bet: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status %d, want 201", resp.StatusCode)
	}
}

func TestBetRejectionMapsToStatus(t *testing.T) {
	for _, tc := range []struct {
		reason bet.RejectionReason
		want   int
	}{
		{bet.ReasonInvalidRequest, http.StatusBadRequest},
		{bet.ReasonRoundNotAccepting, http.StatusConflict},
		{bet.ReasonSlippageExceeded, http.StatusConflict},
		{bet.ReasonUnknownSelection, http.StatusUnprocessableEntity},
		{bet.ReasonLimitExceeded, http.StatusUnprocessableEntity},
		{bet.ReasonInsufficientFunds, http.StatusPaymentRequired},
	} {
		t.Run(string(tc.reason), func(t *testing.T) {
			bets := fakeBets{err: &bet.Rejection{Reason: tc.reason, Detail: "x"}}
			ts := newTestServer(fakeGame{}, bets, store.NewMemory())
			defer ts.Close()

			body := `{"bettor_id":"a","round_id":"r","client_key":"k","stake":1,"currency":"PLN","selections":[]}`
			resp, err := http.Post(ts.URL+"/api/bets", "application/json", strings.NewReader(body))
			if err != nil {
				t.Fatalf("POST: %v", err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != tc.want {
				t.Fatalf("reason %s: status %d, want %d", tc.reason, resp.StatusCode, tc.want)
			}
			var e map[string]string
			json.NewDecoder(resp.Body).Decode(&e)
			if e["error"] != string(tc.reason) {
				t.Fatalf("error body %q, want %q", e["error"], tc.reason)
			}
		})
	}
}

func TestCreditThenWallet(t *testing.T) {
	st := store.NewMemory()
	ts := newTestServer(fakeGame{}, fakeBets{}, st)
	defer ts.Close()

	resp, err := http.Post(ts.URL+"/api/credit", "application/json",
		strings.NewReader(`{"bettor":"alice","amount":500}`))
	if err != nil {
		t.Fatalf("credit: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("credit status %d", resp.StatusCode)
	}

	resp, err = http.Get(ts.URL + "/api/wallet?bettor=alice")
	if err != nil {
		t.Fatalf("wallet: %v", err)
	}
	defer resp.Body.Close()
	var w struct{ Available domain.Money }
	json.NewDecoder(resp.Body).Decode(&w)
	if w.Available != 500 {
		t.Fatalf("available %d, want 500", w.Available)
	}
}

func TestWalletRequiresBettor(t *testing.T) {
	ts := newTestServer(fakeGame{}, fakeBets{}, store.NewMemory())
	defer ts.Close()
	resp, err := http.Get(ts.URL + "/api/wallet")
	if err != nil {
		t.Fatalf("GET: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status %d, want 400", resp.StatusCode)
	}
}

func TestStreamReceivesBroadcast(t *testing.T) {
	srv := New(fakeGame{}, fakeBets{}, store.NewMemory(), NewHub(8))
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	req, _ := http.NewRequest("GET", ts.URL+"/api/stream", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("stream connect: %v", err)
	}
	defer resp.Body.Close()
	if ct := resp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("content-type %q", ct)
	}

	// Wait for the subscriber to register, then broadcast a message.
	deadline := time.Now().Add(time.Second)
	for srv.hub.Count() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	srv.hub.Broadcast([]byte(`{"type":"state","state":"RACING"}`))

	// Read until we see the data frame.
	reader := bufio.NewReader(resp.Body)
	found := false
	for i := 0; i < 10; i++ {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			break
		}
		if bytes.HasPrefix(line, []byte("data: ")) && bytes.Contains(line, []byte("RACING")) {
			found = true
			break
		}
	}
	if !found {
		t.Fatal("did not receive broadcast data frame")
	}
}
