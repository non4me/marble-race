GO ?= go
PKGS := ./...

# The sim package runs multi-hundred-seed property sweeps (containment, ≥60 s
# duration, fairness, anti-crawl) across every track version — each version adds
# ~7–8 min of full-length 3D sims, so v4 + v5 together exceed Go's default 10 min
# per-package timeout. v7 adds another ~7 min (Contained 40 + Duration 120 +
# FasterThanV6 120 simulations), so the budget needed to grow from 30m → 45m.
# These sweeps are the provably-fair/quality contract, not a hang, so the suite
# is given the headroom it genuinely needs. (-short skips them.)
TIMEOUT := -timeout 45m

# Provably-fair determinism contract: the native build must reproduce race
# outcomes bit-identically to the GOOS=js/GOARCH=wasm verifier the public runs.
# arm64 (and amd64-v3) fuse `a*b+c` into a single-rounding FMA, while wasm has no
# FMA and rounds twice — so the sim's sums-of-products diverge by ~1 ULP between
# native and wasm. That divergence is masked for the static courses (their finish
# orderings are robust to it) but flips finish orders on vertical@v4, whose
# open-ended containment tube has a discontinuous wall the ~1 ULP tips on/off.
# Disabling FMA on every native build that runs the sim makes native == wasm
# bit-for-bit, the strongest provably-fair guarantee. fmahash gates FMA emission
# to call sites whose position-hash ends in the given bit pattern; an all-ones
# pattern longer than any hash matches none, disabling all FMA. `make fma-check`
# asserts the sim package actually emits zero FMA, so a toolchain change can never
# silently re-enable it (and `wasm-verify` is the end-to-end backstop). This must
# stay in sync with deploy/Dockerfile, which builds the production server.
NOFMA := -gcflags=all=-d=fmahash=1111111111111111111111111111111111111111111111111111111111111111
SIMPKG := github.com/vt/marble-race-betting/internal/sim

.PHONY: all test fmt vet tidy golden race replay build clean wasm-verify fma-check

all: fmt vet test wasm-verify

## test: run the full test suite
test:
	$(GO) test $(TIMEOUT) $(NOFMA) $(PKGS)

## race: run tests under the race detector
race:
	$(GO) test -race $(TIMEOUT) $(NOFMA) $(PKGS)

## fmt: format all Go sources and fail if anything changed
fmt:
	@out=$$(gofmt -l .); if [ -n "$$out" ]; then echo "unformatted files:"; echo "$$out"; exit 1; fi

## vet: static analysis
vet:
	$(GO) vet $(PKGS)

## tidy: sync go.mod/go.sum
tidy:
	$(GO) mod tidy

## golden: regenerate the simulator golden files (use only on an intentional, reviewed determinism change).
##
## SP9 #147 (2026-05-27): MUST run on linux/amd64 with NOFMA. Production marbled
## runs on linux/amd64 and the wasm verifier rounds the same way Linux amd64 NOFMA
## does — so goldens captured on Mac arm64 NOFMA drift by ~1 ULP on some
## trajectories (vertical_v3 finish flipped between Mac and Linux: cross-arch
## divergence inside vector/scalar lowering even with FMA suppressed).
##
## On linux/amd64 host this just runs go test -update directly. On any other host
## (Mac arm64, Linux arm64, etc.) it re-invokes itself inside a linux/amd64 Docker
## container so the captured golden is canonically the prod-platform output.
## Requires Docker Desktop / docker engine when running off-platform.
GOLDEN_IMAGE := golang:1.26-bookworm
golden:
	@if [ "$$(go env GOOS)/$$(go env GOARCH)" = "linux/amd64" ]; then \
		echo "golden: native linux/amd64 — running directly"; \
		$(GO) test $(NOFMA) ./internal/sim -run Golden -update; \
	else \
		echo "golden: host=$$(go env GOOS)/$$(go env GOARCH), re-invoking in linux/amd64 Docker (provably-fair canonical platform)"; \
		docker run --platform linux/amd64 --rm -v "$(PWD):/src" -w /src $(GOLDEN_IMAGE) \
			bash -c "go test $(NOFMA) ./internal/sim -run Golden -update"; \
	fi

## fma-check: assert the native sim build emits zero FMA, so it stays bit-identical to the wasm verifier (see NOFMA above)
fma-check:
	@n=$$($(GO) build -gcflags="$(SIMPKG)=-d=fmahash=1111111111111111111111111111111111111111111111111111111111111111 -S" ./internal/sim 2>&1 >/dev/null | grep -cE 'FMADD|FMSUB|FNMADD|FNMSUB'); \
	if [ "$$n" -ne 0 ]; then echo "fma-check FAILED: $$n fused multiply-add(s) in internal/sim — native will diverge from the wasm verifier (provably-fair break)"; exit 1; fi; \
	echo "fma-check: internal/sim emits 0 FMA — native == wasm op-set ✓"

## wasm-verify: assert the WASM build reproduces the native 3D golden outcomes bit-for-bit
wasm-verify: fma-check
	scripts/verify-wasm-determinism.sh

## replay: re-run a race from public inputs.
##   By raw seed:   make replay SEED=<hex> MARBLES=8
##   By commit hex: make replay COMMIT=<prefix> LOG=/path/to/rounds.jsonl
##                  (LOG defaults to $$MARBLE_ROUND_LOG when unset)
## SP9 #103: COMMIT-mode loads the persisted descriptor from the orchestrator's
## JSONL audit log and asserts the recomputed finish matches the persisted one
## byte-for-byte. NOFMA is critical here — without it native Go fuses a*b+c
## into one rounding (~1 ULP drift) and the 3D finish order can flip, falsely
## tripping REPRO MISMATCH. The flag MUST be threaded into `go run` exactly as
## the production Dockerfile threads it into `go build`. Hitting this footgun
## interactively (forgetting -gcflags) is the #103 friction this rule exists
## to remove.
replay:
ifneq ($(COMMIT),)
	$(GO) run $(NOFMA) ./cmd/mr-replay -commit $(COMMIT) $(if $(LOG),-log $(LOG))
else
	$(GO) run $(NOFMA) ./cmd/mr-replay -seed $(SEED) -marbles $(or $(MARBLES),8)
endif

## build: compile all binaries into ./bin
build:
	$(GO) build $(NOFMA) -o bin/mr-replay ./cmd/mr-replay

clean:
	rm -rf bin
