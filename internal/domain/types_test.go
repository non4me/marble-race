package domain

import (
	"errors"
	"testing"
)

func TestMoneySub(t *testing.T) {
	tests := []struct {
		name    string
		a, b    Money
		want    Money
		wantErr bool
	}{
		{"simple", 100, 40, 60, false},
		{"to zero", 50, 50, 0, false},
		{"would go negative", 30, 31, 0, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := tc.a.Sub(tc.b)
			if tc.wantErr {
				if !errors.Is(err, ErrNegativeBalance) {
					t.Fatalf("want ErrNegativeBalance, got %v", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.want {
				t.Fatalf("got %d, want %d", got, tc.want)
			}
		})
	}
}

func TestNewOddsRoundingAndFloor(t *testing.T) {
	tests := []struct {
		in   float64
		want OddsValue
		str  string
	}{
		{6.50, 650, "6.50"},
		{2.345, 235, "2.35"}, // rounds half away from zero
		{1.00, 101, "1.01"},  // floor
		{1.004, 101, "1.01"}, // below floor after rounding
		{1.019, 102, "1.02"},
	}
	for _, tc := range tests {
		got := NewOdds(tc.in)
		if got != tc.want {
			t.Errorf("NewOdds(%v)=%d, want %d", tc.in, got, tc.want)
		}
		if got.String() != tc.str {
			t.Errorf("NewOdds(%v).String()=%q, want %q", tc.in, got.String(), tc.str)
		}
	}
}

func TestOddsPayout(t *testing.T) {
	o := NewOdds(6.50)
	if got := o.Payout(10); got != 65 {
		t.Errorf("Payout(10)=%d, want 65", got)
	}
}

func TestSelectionRoundTrip(t *testing.T) {
	s, err := ParseSelection("WINNER:marble_3")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if s.Market != "WINNER" || s.Outcome != "marble_3" {
		t.Fatalf("parsed wrong: %+v", s)
	}
	if s.String() != "WINNER:marble_3" {
		t.Fatalf("round-trip failed: %q", s.String())
	}
}

func TestSelectionParseErrors(t *testing.T) {
	for _, in := range []string{"", "WINNER", ":x", "x:", "nocolon"} {
		if _, err := ParseSelection(in); err == nil {
			t.Errorf("ParseSelection(%q) expected error", in)
		}
	}
}
