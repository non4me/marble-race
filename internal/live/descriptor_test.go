package live

import "testing"

func TestDefaultConfigOddsNDefault(t *testing.T) {
	t.Setenv("MARBLE_ODDS_N", "")
	if got := DefaultConfig().OddsN; got != 1200 {
		t.Errorf("default OddsN = %d, want 1200", got)
	}
}

func TestDefaultConfigOddsNEnvOverride(t *testing.T) {
	t.Setenv("MARBLE_ODDS_N", "600")
	if got := DefaultConfig().OddsN; got != 600 {
		t.Errorf("OddsN = %d, want 600 from env", got)
	}
}

func TestDefaultConfigOddsNIgnoresJunk(t *testing.T) {
	t.Setenv("MARBLE_ODDS_N", "not-a-number")
	if got := DefaultConfig().OddsN; got != 1200 {
		t.Errorf("OddsN = %d, want 1200 fallback on junk", got)
	}
}

func TestDefaultDescriptorDefaultsToOval(t *testing.T) {
	t.Setenv("MARBLE_TRACK", "")
	t.Setenv("MARBLE_VERSION", "")
	d := DefaultDescriptor()
	if d.TrackID != "oval" || d.TrackVersion != "v1" {
		t.Errorf("default track = %s@%s, want oval@v1", d.TrackID, d.TrackVersion)
	}
	if d.MarbleCount != 8 || len(d.Forms) != 8 {
		t.Errorf("marble count/forms = %d/%d, want 8/8", d.MarbleCount, len(d.Forms))
	}
}

func TestDefaultDescriptorEnvOverrideToRegisteredCourse(t *testing.T) {
	t.Setenv("MARBLE_TRACK", "vertical")
	t.Setenv("MARBLE_VERSION", "v1")
	d := DefaultDescriptor()
	if d.TrackID != "vertical" || d.TrackVersion != "v1" {
		t.Errorf("override track = %s@%s, want vertical@v1", d.TrackID, d.TrackVersion)
	}
}

func TestDefaultDescriptorEnvVersionDefaultsToV1(t *testing.T) {
	t.Setenv("MARBLE_TRACK", "vertical")
	t.Setenv("MARBLE_VERSION", "")
	d := DefaultDescriptor()
	if d.TrackID != "vertical" || d.TrackVersion != "v1" {
		t.Errorf("override track = %s@%s, want vertical@v1 (version default)", d.TrackID, d.TrackVersion)
	}
}

func TestDefaultDescriptorUnknownOverrideFallsBackToOval(t *testing.T) {
	t.Setenv("MARBLE_TRACK", "nope")
	t.Setenv("MARBLE_VERSION", "v9")
	d := DefaultDescriptor()
	if d.TrackID != "oval" || d.TrackVersion != "v1" {
		t.Errorf("unknown override track = %s@%s, want oval@v1 fallback", d.TrackID, d.TrackVersion)
	}
}
