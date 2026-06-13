package sim

// Checkpoint is a named position along the track at which positional ranking is
// recorded. Position is a fraction of the track length in [0,1]; the last
// checkpoint is always FINISH at 1.0.
type Checkpoint struct {
	Name     string  `json:"name"`
	Position float64 `json:"position"`
}

// Track is the geometry and rules governing how marbles move. Same ID+Version
// means mechanically identical races.
type Track struct {
	ID          string       `json:"id"`
	Version     string       `json:"version"`
	Length      float64      `json:"length"` // arbitrary distance units
	Checkpoints []Checkpoint `json:"checkpoints"`
	BaseSpeed   float64      `json:"base_speed"` // units per virtual second
	FormScale   float64      `json:"form_scale"` // speed bonus per Form point

	// MomentumKick and MomentumDecay define an AR(1) "streak" term added to each
	// marble's velocity: momentum = momentum*decay + (2r-1)*kick. Autocorrelated
	// noise (rather than independent per-step jitter) produces sustained hot/cold
	// streaks whose amplitude does not wash out over the race, so lead changes
	// and overtakes actually occur — the property the positional markets rely on.
	MomentumKick  float64 `json:"momentum_kick"`
	MomentumDecay float64 `json:"momentum_decay"`
}

// ovalV1 is the single built-in track for the demo.
var ovalV1 = Track{
	ID:            "oval",
	Version:       "v1",
	Length:        1000,
	BaseSpeed:     100,
	FormScale:     6,
	MomentumKick:  25,
	MomentumDecay: 0.97,
	Checkpoints: []Checkpoint{
		{Name: "CP1", Position: 0.25},
		{Name: "CP2", Position: 0.50},
		{Name: "CP3", Position: 0.75},
		{Name: "FINISH", Position: 1.00},
	},
}

// tracks is the registry of certified tracks keyed by "id@version".
var tracks = map[string]Track{
	"oval@v1": ovalV1,
}

// LookupTrack returns the track for an id+version, or false if unknown.
func LookupTrack(id, version string) (Track, bool) {
	t, ok := tracks[id+"@"+version]
	return t, ok
}
