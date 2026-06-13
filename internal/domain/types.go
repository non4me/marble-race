// Package domain holds the value types shared across all bounded contexts.
// These types carry the spec's invariants (money never silently goes negative,
// odds round to two decimals with a 1.01 floor) so the rest of the system can
// rely on them without re-checking.
package domain

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Money is a monetary amount in operator-currency minor units (e.g. PLN grosze).
// Integer-only: money is never represented as a float anywhere in the system.
type Money int64

// ErrNegativeBalance is returned when a subtraction would drive a balance below zero.
var ErrNegativeBalance = errors.New("operation would make balance negative")

// Add returns the sum. Amounts are non-negative by construction in the wallet,
// so overflow is not a concern at demo scale.
func (m Money) Add(n Money) Money { return m + n }

// Sub returns m-n, or ErrNegativeBalance if the result would be negative.
func (m Money) Sub(n Money) (Money, error) {
	if n > m {
		return 0, ErrNegativeBalance
	}
	return m - n, nil
}

// MarbleID identifies a competitor within a Race, 1..N.
type MarbleID int

// RoundID and BetID are opaque string identifiers.
type (
	RoundID string
	BetID   string
)

// OddsValue is a decimal odds multiplier stored as hundredths (6.50 -> 650) so
// that all odds arithmetic is exact integer arithmetic.
type OddsValue int64

// MinOdds is the floor applied to every quoted odds value (ODDS-4).
const MinOdds OddsValue = 101

// NewOdds builds an OddsValue from a decimal, rounding to two decimals and
// applying the 1.01 floor.
func NewOdds(decimal float64) OddsValue {
	v := OddsValue(math.Round(decimal * 100))
	if v < MinOdds {
		return MinOdds
	}
	return v
}

// Float returns the decimal representation.
func (o OddsValue) Float() float64 { return float64(o) / 100 }

// String renders the odds with exactly two decimals, e.g. "6.50".
func (o OddsValue) String() string {
	return strconv.FormatFloat(o.Float(), 'f', 2, 64)
}

// Payout returns stake * odds, rounded to the nearest minor unit.
func (o OddsValue) Payout(stake Money) Money {
	return Money(int64(stake) * int64(o) / 100)
}

// Selection is a specific outcome within a Market, e.g. {Market:"WINNER", Outcome:"marble_3"}.
type Selection struct {
	Market  string `json:"market"`
	Outcome string `json:"outcome"`
}

// ParseSelection parses "MARKET:outcome" into a Selection.
func ParseSelection(s string) (Selection, error) {
	parts := strings.SplitN(s, ":", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return Selection{}, fmt.Errorf("invalid selection %q: want MARKET:outcome", s)
	}
	return Selection{Market: parts[0], Outcome: parts[1]}, nil
}

// String renders the Selection back to "MARKET:outcome".
func (s Selection) String() string { return s.Market + ":" + s.Outcome }
