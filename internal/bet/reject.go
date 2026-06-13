package bet

import "fmt"

// RejectionReason is a typed, machine-readable reason a bet was not accepted
// (BET-5). It is returned to the client so the UI can react precisely.
type RejectionReason string

const (
	ReasonInvalidRequest    RejectionReason = "INVALID_REQUEST"
	ReasonRoundNotAccepting RejectionReason = "ROUND_NOT_ACCEPTING"
	ReasonUnknownSelection  RejectionReason = "UNKNOWN_SELECTION"
	ReasonSlippageExceeded  RejectionReason = "SLIPPAGE_EXCEEDED"
	ReasonLimitExceeded     RejectionReason = "LIMIT_EXCEEDED"
	ReasonInsufficientFunds RejectionReason = "INSUFFICIENT_FUNDS"
	// ReasonMarketAlreadyBet (Vlad msg 1653) — bettor already has an active
	// bet on this market in this round. Outcomes within a market are
	// mutually exclusive (e.g. ODD/EVEN, WINNER:marble_N), so allowing two
	// bets on the same market is incoherent. The user must wait out the
	// round or void the existing bet before placing a new one.
	ReasonMarketAlreadyBet RejectionReason = "MARKET_ALREADY_BET"
)

// Rejection is the error type carrying a typed rejection reason. No monetary
// state changes when a Rejection is returned (BET-5).
type Rejection struct {
	Reason RejectionReason
	Detail string
}

func (r *Rejection) Error() string {
	if r.Detail == "" {
		return string(r.Reason)
	}
	return fmt.Sprintf("%s: %s", r.Reason, r.Detail)
}

// reject builds a Rejection error.
func reject(reason RejectionReason, format string, args ...any) *Rejection {
	return &Rejection{Reason: reason, Detail: fmt.Sprintf(format, args...)}
}

// ReasonOf returns the rejection reason of err, or "" if err is not a Rejection.
func ReasonOf(err error) RejectionReason {
	if r, ok := err.(*Rejection); ok {
		return r.Reason
	}
	return ""
}
