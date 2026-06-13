// Package round owns the round lifecycle: the state machine (ROUND-1..13),
// seed commit/reveal, and the orchestrator that drives transitions on a clock.
package round

import (
	"errors"
	"fmt"
)

// State is a round lifecycle state.
type State string

// The lifecycle states (ROUND-1..13). VOID is the abort path; ARCHIVED is the
// single immutable terminal state reached from both SETTLED and VOID.
const (
	StateScheduled     State = "SCHEDULED"
	StateBettingOpen   State = "BETTING_OPEN"
	StateBettingClosed State = "BETTING_CLOSED"
	StateRacing        State = "RACING"
	StateSettled       State = "SETTLED"
	StateVoid          State = "VOID"
	StateArchived      State = "ARCHIVED"
)

// ErrIllegalTransition is returned for any transition not in the legal map.
var ErrIllegalTransition = errors.New("illegal round state transition")

// legalTransitions maps each state to the set of states it may move to.
var legalTransitions = map[State]map[State]bool{
	StateScheduled:     {StateBettingOpen: true, StateVoid: true},
	StateBettingOpen:   {StateBettingClosed: true, StateVoid: true},
	StateBettingClosed: {StateRacing: true, StateVoid: true},
	StateRacing:        {StateSettled: true, StateVoid: true},
	StateSettled:       {StateArchived: true},
	StateVoid:          {StateArchived: true},
	StateArchived:      {}, // immutable (ROUND-12)
}

// AllStates returns every defined state, for exhaustive iteration in tests.
func AllStates() []State {
	return []State{
		StateScheduled, StateBettingOpen, StateBettingClosed,
		StateRacing, StateSettled, StateVoid, StateArchived,
	}
}

// CanTransition reports whether moving from s to next is legal.
func (s State) CanTransition(next State) error {
	if legalTransitions[s][next] {
		return nil
	}
	return fmt.Errorf("%w: %s -> %s", ErrIllegalTransition, s, next)
}

// IsTerminal reports whether the round can never change state again.
func (s State) IsTerminal() bool { return s == StateArchived }

// String renders the state.
func (s State) String() string { return string(s) }

// ParseState parses a state name, rejecting unknown values.
func ParseState(v string) (State, error) {
	s := State(v)
	if _, ok := legalTransitions[s]; !ok {
		return "", fmt.Errorf("unknown round state %q", v)
	}
	return s, nil
}
