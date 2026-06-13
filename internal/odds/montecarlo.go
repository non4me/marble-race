// Package odds turns race probabilities into published decimal odds. Priors are
// estimated by Monte-Carlo simulation (ODDS-2): sample many races, resolve every
// selection, and take win frequencies. The same estimator serves both the
// boot-time form-marginal priors and the per-race priors conditioned on the
// realized Forms (ODDS-3).
package odds

import (
	"encoding/binary"
	"math/rand/v2"
	"os"
	"runtime"
	"strconv"
	"sync"

	"github.com/vt/marble-race-betting/internal/domain"
	"github.com/vt/marble-race-betting/internal/markets"
	"github.com/vt/marble-race-betting/internal/sim"
)

// maxWorkers caps how many cores the Monte-Carlo fan-out may occupy. The 3D sim
// is CPU-heavy enough that an uncapped run pegs every core, which on a shared
// host starves co-tenant services during the per-round pricing burst (it tripped
// a load alert on the deploy box). Because the per-worker tallies are summed as
// order-independent integers, capping workers leaves the estimate bit-identical
// — it only trades a lower CPU peak for a slightly longer (off the betting path)
// pricing pass. Default reserves 4 cores for everything else; MARBLE_ODDS_WORKERS
// overrides it for hosts with a different core budget.
func maxWorkers() int {
	if v := os.Getenv("MARBLE_ODDS_WORKERS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	if w := runtime.NumCPU() - 4; w >= 1 {
		return w
	}
	return 1
}

// FormDist describes how a marble's Form rating is drawn for boot-time priors.
// It is an inclusive integer range identified by ID (cache key component).
type FormDist struct {
	ID  string
	Min int
	Max int
}

// DefaultFormDist matches the demo track's expected form spread.
func DefaultFormDist() FormDist { return FormDist{ID: "uniform-2..2", Min: -2, Max: 2} }

// sample draws one form value in [Min,Max] from rng.
func (d FormDist) sample(rng *rand.Rand) int {
	return d.Min + rng.IntN(d.Max-d.Min+1)
}

// FormsFn produces the per-marble Forms for one Monte-Carlo sample. Boot priors
// draw fresh forms each call; per-race conditioning returns the fixed realized
// forms every call.
type FormsFn func(rng *rand.Rand) []int

// raceSeed derives a 32-byte server seed from the Monte-Carlo rng.
func raceSeed(rng *rand.Rand) domain.Seed {
	b := make([]byte, 32)
	for i := 0; i < 32; i += 8 {
		binary.LittleEndian.PutUint64(b[i:], rng.Uint64())
	}
	return domain.Seed{ServerSeed: b}
}

// Estimate runs n simulations and returns the win frequency of every selection
// in the catalog. forms supplies the Forms per sample; samplerSeed makes the
// estimate fully reproducible (same seed -> identical map), independent of any
// race's own server seed.
//
// The RNG-dependent inputs (forms + race seed) are drawn sequentially up front
// from the single sampler stream, so the result is identical to a serial run;
// only the expensive simulation/resolution is fanned out across CPU cores. This
// matters for the 3D course sim, which is ~1000x heavier per sample than the 1D
// oval — 5000 serial 3D samples take ~85s, far longer than a betting window.
func Estimate(cat *markets.Catalog, track, version string, marbleCount, n int, forms FormsFn, samplerSeed uint64) (map[domain.Selection]float64, error) {
	rng := rand.New(rand.NewPCG(samplerSeed, samplerSeed^0x9e3779b97f4a7c15))
	selections := cat.AllSelections(marbleCount)

	// Draw all per-sample inputs sequentially so the sample set is independent
	// of worker scheduling (and bit-identical to the old serial loop).
	descs := make([]sim.RaceDescriptor, n)
	seeds := make([]domain.Seed, n)
	for s := 0; s < n; s++ {
		descs[s] = sim.RaceDescriptor{
			TrackID:      track,
			TrackVersion: version,
			MarbleCount:  marbleCount,
			Forms:        forms(rng),
		}
		seeds[s] = raceSeed(rng)
	}

	// Win counts per selection index; integer sums are order-independent, so the
	// merged total is identical regardless of how samples split across workers.
	totals := make([]int, len(selections))
	workers := min(maxWorkers(), n)
	if workers < 1 {
		workers = 1
	}
	var (
		mu       sync.Mutex
		wg       sync.WaitGroup
		firstErr error
		errOnce  sync.Once
	)
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(start int) {
			defer wg.Done()
			local := make([]int, len(selections))
			for s := start; s < n; s += workers {
				out, err := sim.SimulateAny(descs[s], seeds[s])
				if err != nil {
					errOnce.Do(func() { firstErr = err })
					return
				}
				for i, sel := range selections {
					res, err := cat.Resolve(sel, out)
					if err != nil {
						errOnce.Do(func() { firstErr = err })
						return
					}
					if res == markets.Win {
						local[i]++
					}
				}
			}
			mu.Lock()
			for i, c := range local {
				totals[i] += c
			}
			mu.Unlock()
		}(w)
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}

	priors := make(map[domain.Selection]float64, len(selections))
	for i, sel := range selections {
		priors[sel] = float64(totals[i]) / float64(n)
	}
	return priors, nil
}

// BootPriors estimates form-marginal priors (ODDS-2): forms drawn from dist each
// sample. The result is suitable for caching per (version, dist.ID).
func BootPriors(cat *markets.Catalog, track, version string, marbleCount, n int, dist FormDist, samplerSeed uint64) (map[domain.Selection]float64, error) {
	forms := func(rng *rand.Rand) []int {
		f := make([]int, marbleCount)
		for i := range f {
			f[i] = dist.sample(rng)
		}
		return f
	}
	return Estimate(cat, track, version, marbleCount, n, forms, samplerSeed)
}

// PriorCache memoizes boot priors per (version, formDistID).
type PriorCache struct {
	entries map[string]map[domain.Selection]float64
}

// NewPriorCache creates an empty cache.
func NewPriorCache() *PriorCache {
	return &PriorCache{entries: make(map[string]map[domain.Selection]float64)}
}

// GetOrCompute returns cached priors for the key, computing and storing them on
// a miss.
func (c *PriorCache) GetOrCompute(cat *markets.Catalog, track, version string, marbleCount, n int, dist FormDist, samplerSeed uint64) (map[domain.Selection]float64, error) {
	key := version + "|" + dist.ID
	if p, ok := c.entries[key]; ok {
		return p, nil
	}
	p, err := BootPriors(cat, track, version, marbleCount, n, dist, samplerSeed)
	if err != nil {
		return nil, err
	}
	c.entries[key] = p
	return p, nil
}
