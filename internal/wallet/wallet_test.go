package wallet

import (
	"errors"
	"testing"

	"github.com/vt/marble-race-betting/internal/domain"
)

func TestReserve(t *testing.T) {
	w := Wallet{Available: 100, Reserved: 0}
	nw, e, err := w.Reserve(40, "bet1")
	if err != nil {
		t.Fatalf("Reserve: %v", err)
	}
	if nw.Available != 60 || nw.Reserved != 40 {
		t.Fatalf("got %+v, want {60,40}", nw)
	}
	if e.Kind != LedgerReserve || e.DeltaAvailable != -40 || e.DeltaReserved != 40 {
		t.Fatalf("ledger entry wrong: %+v", e)
	}
}

func TestReserveInsufficient(t *testing.T) {
	w := Wallet{Available: 30, Reserved: 0}
	if _, _, err := w.Reserve(31, "x"); !errors.Is(err, ErrInsufficient) {
		t.Fatalf("want ErrInsufficient, got %v", err)
	}
}

func TestSettleMutations(t *testing.T) {
	// Start with stake 10 already reserved.
	base := Wallet{Available: 90, Reserved: 10}
	tests := []struct {
		name      string
		apply     func(Wallet) (Wallet, Entry, error)
		wantAvail domain.Money
		wantRes   domain.Money
		wantKind  LedgerKind
	}{
		{"win", func(w Wallet) (Wallet, Entry, error) { return w.SettleWin(10, 65, "b") }, 155, 0, LedgerSettleWin},
		{"loss", func(w Wallet) (Wallet, Entry, error) { return w.SettleLoss(10, "b") }, 90, 0, LedgerSettleLoss},
		{"void", func(w Wallet) (Wallet, Entry, error) { return w.SettleVoid(10, "b") }, 100, 0, LedgerSettleVoid},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			nw, e, err := tc.apply(base)
			if err != nil {
				t.Fatalf("%s: %v", tc.name, err)
			}
			if nw.Available != tc.wantAvail || nw.Reserved != tc.wantRes {
				t.Fatalf("%s: got %+v, want {%d,%d}", tc.name, nw, tc.wantAvail, tc.wantRes)
			}
			if e.Kind != tc.wantKind {
				t.Fatalf("%s: kind %s, want %s", tc.name, e.Kind, tc.wantKind)
			}
			if e.Available != nw.Available || e.Reserved != nw.Reserved {
				t.Fatalf("%s: ledger balances %d/%d != wallet %d/%d", tc.name, e.Available, e.Reserved, nw.Available, nw.Reserved)
			}
		})
	}
}

func TestSettleMoreThanReservedRejected(t *testing.T) {
	w := Wallet{Available: 0, Reserved: 5}
	if _, _, err := w.SettleWin(10, 50, "b"); !errors.Is(err, ErrInsufficient) {
		t.Fatalf("want ErrInsufficient settling more than reserved, got %v", err)
	}
}

func TestCreditAndTotal(t *testing.T) {
	w := Wallet{Available: 10, Reserved: 5}
	if w.Total() != 15 {
		t.Fatalf("Total=%d, want 15", w.Total())
	}
	nw, e, err := w.Credit(100, "topup")
	if err != nil {
		t.Fatalf("Credit: %v", err)
	}
	if nw.Available != 110 || e.Kind != LedgerCredit {
		t.Fatalf("credit wrong: %+v %+v", nw, e)
	}
}
