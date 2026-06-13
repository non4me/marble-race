package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHandleCourse(t *testing.T) {
	s := &Server{}
	h := s.Handler()

	t.Run("ok", func(t *testing.T) {
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest("GET", "/api/course?track=vertical&version=v1&n=8", nil))
		if rr.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200; body=%s", rr.Code, rr.Body.String())
		}
		var body struct {
			Gravity   [3]float64 `json:"gravity"`
			Colliders []struct {
				Kind string `json:"kind"`
			} `json:"colliders"`
			Centerline [][3]float64 `json:"centerline"`
			Spawns     [][3]float64 `json:"spawns"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
			t.Fatalf("bad json: %v", err)
		}
		if body.Gravity[1] >= 0 || len(body.Colliders) < 5 || len(body.Spawns) != 8 {
			t.Errorf("unexpected course: %+v", body)
		}
	})
	t.Run("unknown track", func(t *testing.T) {
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest("GET", "/api/course?track=nope&version=v9&n=8", nil))
		if rr.Code != http.StatusNotFound {
			t.Errorf("status = %d, want 404", rr.Code)
		}
	})
	t.Run("bad n", func(t *testing.T) {
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest("GET", "/api/course?track=vertical&version=v1&n=0", nil))
		if rr.Code != http.StatusBadRequest {
			t.Errorf("status = %d, want 400", rr.Code)
		}
	})
}
