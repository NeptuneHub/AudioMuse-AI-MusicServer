package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

type coreCall struct {
	method, path, contentType, body string
	query                           map[string][]string
}

func startFakeCore(t *testing.T, answer http.HandlerFunc) (*gin.Engine, *[]coreCall) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	calls := &[]coreCall{}
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		*calls = append(*calls, coreCall{r.Method, r.URL.Path, r.Header.Get("Content-Type"), string(body), r.URL.Query()})
		answer(w, r)
	}))
	t.Setenv("AUDIOMUSE_AI_CORE_URL", core.URL)
	t.Setenv("AUDIO_MUSE_AI_TOKEN", "")
	t.Setenv("AUDIOMUSE_AI_SERVER", "")
	t.Setenv("AUDIOMUSE_AI_SMART_FADE_SERVER", "")

	oldDB, oldClient := db, audioMuseClient
	db = setupTestDB(t)
	db.SetMaxOpenConns(1)
	audioMuseClient = NewAudioMuseClient(db)
	t.Cleanup(func() {
		core.Close()
		db.Close()
		db, audioMuseClient = oldDB, oldClient
	})
	for _, statement := range []string{
		`CREATE TABLE IF NOT EXISTS configuration (key TEXT PRIMARY KEY, value TEXT)`,
		`CREATE TABLE IF NOT EXISTS radio_stations (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL,
			seed_songs TEXT NOT NULL, temperature REAL NOT NULL, subtract_distance REAL NOT NULL, vocal_mode TEXT NOT NULL DEFAULT 'mixed',
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`INSERT INTO songs (id, title, artist, album, album_path, path, duration, play_count) VALUES
			('seed', 'Song 0', 'Artist A', 'Album 1', '/a', '/a/0', 180, 0),
			('one', 'Song 1', 'Artist A', 'Album 1', '/a', '/a/1', 180, 0),
			('two', 'Song 2', 'Artist B', 'Album 2', '/b', '/b/2', 180, 0)`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("setup failed: %v", err)
		}
	}

	router := gin.New()
	router.Use(func(c *gin.Context) {
		c.Set("user", User{ID: 7, Username: "listener"})
		c.Set("userID", 7)
		c.Set("username", "listener")
	})
	router.GET("/similar", subsonicGetSimilarSongs)
	router.GET("/similar2", subsonicGetSimilarSongs2)
	router.GET("/sonic/similar", subsonicGetSonicSimilarTracks)
	router.GET("/sonic/path", subsonicFindSonicPath)
	router.GET("/path", subsonicGetSongPath)
	router.GET("/fingerprint", subsonicGetSonicFingerprint)
	router.GET("/extensions", subsonicGetOpenSubsonicExtensions)
	router.POST("/clap", clapSearchHandler)
	router.POST("/semantic", semanticSearchHandler)
	router.POST("/themes", lyricsThemeSearchHandler)
	router.GET("/api/map", MapHandler)
	router.GET("/api/map/path", MapPathHandler)
	router.GET("/smart-fade", smartFadeAvailability)
	router.POST("/smart-fade/order", smartFadeOrder)
	router.GET("/configuration", subsonicGetConfiguration)
	router.GET("/servers", coreServersHandler)
	router.POST("/recording", recordingSearchHandler)
	router.POST("/api/alchemy", AlchemyHandler)
	router.POST("/api/radios", createRadioHandler)
	router.GET("/api/radios", getRadiosHandler)
	router.GET("/api/radios/:id/seed", getRadioSeedHandler)
	router.PUT("/api/radios/:id", updateRadioHandler)
	return router, calls
}

func send(router *gin.Engine, method, target, body string, headers ...string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, target, strings.NewReader(body))
	for i := 0; i+1 < len(headers); i += 2 {
		request.Header.Set(headers[i], headers[i+1])
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func setConfig(t *testing.T, key, value string) {
	t.Helper()
	if err := SetConfig(db, key, value); err != nil {
		t.Fatalf("could not save %s: %v", key, err)
	}
}

func similarIDs(t *testing.T, response *httptest.ResponseRecorder) []string {
	t.Helper()
	var answer struct {
		Response struct {
			Status  string `json:"status"`
			Similar struct {
				Songs []SubsonicSong `json:"song"`
			} `json:"similarSongs"`
			Similar2 struct {
				Songs []SubsonicSong `json:"song"`
			} `json:"similarSongs2"`
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		} `json:"subsonic-response"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		t.Fatalf("invalid answer %s: %v", response.Body, err)
	}
	if answer.Response.Status != "ok" {
		return []string{"error: " + answer.Response.Error.Message}
	}
	ids := []string{}
	for _, song := range append(answer.Response.Similar.Songs, answer.Response.Similar2.Songs...) {
		ids = append(ids, song.ID)
	}
	return ids
}

func TestEveryCoreRequestNamesTheConfiguredServer(t *testing.T) {
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{"results":[]}`)) })
	requests := func() {
		send(router, "GET", "/similar?id=seed&f=json", "")
		send(router, "GET", "/api/map?percent=50", "")
		send(router, "POST", "/smart-fade/order", `{"item_ids":["seed"]}`)
		send(router, "POST", "/api/alchemy", `{"items":[{"id":"seed","op":"ADD","type":"song"}]}`)
	}

	requests()
	for _, call := range *calls {
		if _, named := call.query["server"]; named {
			t.Fatalf("%s names a server although none is configured", call.path)
		}
	}
	*calls = nil
	setConfig(t, coreServerConfigKey, " Music Server ")
	requests()
	if len(*calls) != 4 {
		t.Fatalf("expected 4 calls, got %d", len(*calls))
	}
	for _, call := range *calls {
		if got := call.query["server"]; len(got) != 1 || got[0] != "Music Server" {
			t.Fatalf("%s names server %q", call.path, got)
		}
	}
	if got := (*calls)[1].query["percent"]; len(got) != 1 || got[0] != "50" {
		t.Fatalf("the map size was lost: %q", got)
	}

	t.Setenv("AUDIOMUSE_AI_SMART_FADE_SERVER", "From Old Variable")
	if name, _ := audioMuseClient.serverName(); name != "From Old Variable" {
		t.Fatalf("unexpected server %q", name)
	}
	t.Setenv("AUDIOMUSE_AI_SERVER", "From Variable")
	if name, _ := audioMuseClient.serverName(); name != "From Variable" {
		t.Fatalf("unexpected server %q", name)
	}
}

func TestSimilarSongsUseTheChosenEngine(t *testing.T) {
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/similar_tracks" {
			w.Write([]byte(`[{"item_id":"two"},{"item_id":"one"}]`))
			return
		}
		w.Write([]byte(`{"results":[{"item_id":"seed","is_seed":true},{"item_id":"one"},{"item_id":"two"}],"count":3}`))
	})
	cases := []struct {
		engine, path, order string
		limit               float64
	}{
		{"", "/api/similar_tracks", "two one", 0},
		{"unknown", "/api/similar_tracks", "two one", 0},
		{engineMusiCNN, "/api/similar_tracks", "two one", 0},
		{engineDCLAP, "/api/clap/search_by_song", "one two", 2},
		{engineHyperbolic, "/api/hyperbolic/similar", "one two", 2},
		{engineSemGrove, "/api/sem_grove/search", "one two", 3},
	}
	for _, tc := range cases {
		*calls = nil
		setConfig(t, similarSongsConfigKey, tc.engine)
		got := strings.Join(similarIDs(t, send(router, "GET", "/similar?id=seed&count=2&f=json", "")), " ")
		if got != tc.order {
			t.Fatalf("engine %q returned %q", tc.engine, got)
		}
		call := (*calls)[0]
		if call.path != tc.path {
			t.Fatalf("engine %q called %s", tc.engine, call.path)
		}
		if tc.limit == 0 {
			if call.query["n"][0] != "2" || call.query["item_id"][0] != "seed" {
				t.Fatalf("engine %q sent %v", tc.engine, call.query)
			}
			continue
		}
		var sent map[string]any
		if err := json.Unmarshal([]byte(call.body), &sent); err != nil {
			t.Fatalf("engine %q sent %q", tc.engine, call.body)
		}
		if sent["item_id"] != "seed" || sent["limit"] != tc.limit {
			t.Fatalf("engine %q sent %v", tc.engine, sent)
		}
	}
}

func TestSimilarSongsShowTheCoreError(t *testing.T) {
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		w.Write([]byte(`{"error":"This song is not in the index yet.","error_code":1004}`))
	})
	if got := similarIDs(t, send(router, "GET", "/similar?id=seed&f=json", ""))[0]; got != "error: This song is not in the index yet." {
		t.Fatalf("unexpected answer %q", got)
	}
}

func TestMapStaysCompressedForBrowsersThatAcceptIt(t *testing.T) {
	const content = `{"items":[],"genres":[]}`
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			w.Write([]byte(content))
			return
		}
		w.Header().Set("Content-Encoding", "gzip")
		packed := gzip.NewWriter(w)
		packed.Write([]byte(content))
		packed.Close()
	})
	response := send(router, "GET", "/api/map?percent=25", "", "Accept-Encoding", "gzip, br")
	if response.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("the map lost its compression: %v", response.Header())
	}
	unpacked, err := gzip.NewReader(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if body, _ := io.ReadAll(unpacked); string(body) != content {
		t.Fatalf("unexpected map %s", body)
	}
	response = send(router, "GET", "/api/map?percent=25", "")
	if response.Header().Get("Content-Encoding") != "" || response.Body.String() != content {
		t.Fatalf("a client without gzip got %v %s", response.Header(), response.Body)
	}
}

func TestMapPathKeepsTheMapPositions(t *testing.T) {
	path := `{"path":[{"item_id":"seed","embedding_2d":[0.1,0.2]},{"item_id":"one","embedding_2d":[0.3,0.4]}]}`
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(path)) })
	setConfig(t, coreServerConfigKey, "Server B")
	response := send(router, "GET", "/api/map/path?start_song_id=seed&end_song_id=one&max_steps=5", "")
	if response.Code != http.StatusOK || response.Body.String() != path {
		t.Fatalf("unexpected answer %d %s", response.Code, response.Body)
	}
	call := (*calls)[0]
	if call.path != "/api/find_path" || call.query["start_song_id"][0] != "seed" || call.query["max_steps"][0] != "5" || call.query["server"][0] != "Server B" {
		t.Fatalf("unexpected Core call %+v", call)
	}
}

func TestSmartFadeIsAvailableOnlyWhenCoreOffersIt(t *testing.T) {
	status := http.StatusBadRequest
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(status) })
	for code, want := range map[int]string{
		http.StatusBadRequest:         `{"configured":true}`,
		http.StatusServiceUnavailable: `{"configured":false}`,
		http.StatusNotFound:           `{"configured":false}`,
		http.StatusUnauthorized:       `{"configured":false}`,
	} {
		status = code
		if got := send(router, "GET", "/smart-fade", "").Body.String(); got != want {
			t.Fatalf("Core status %d gave %s", code, got)
		}
	}
}

func TestCoreServersNeverShowCredentials(t *testing.T) {
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"servers":[{"name":"Main","server_type":"jellyfin","is_default":true,"creds":{"token":"private-value"}}]}`))
	})
	body := send(router, "GET", "/servers", "").Body.String()
	if body != `{"servers":[{"name":"Main","server_type":"jellyfin","is_default":true}]}` {
		t.Fatalf("unexpected servers %s", body)
	}
}

func TestRecordingSearchSendsTheClipAndReturnsLibrarySongs(t *testing.T) {
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"clip_seconds":12.5,"results":[{"item_id":"two","score":0.91,"identified":true},{"item_id":"gone","score":0.5},{"item_id":"one","score":0.4}]}`))
	})
	var form bytes.Buffer
	writer := multipart.NewWriter(&form)
	part, _ := writer.CreateFormFile("clip", "clip.webm")
	part.Write([]byte("audio bytes"))
	writer.WriteField("n_results", "5")
	writer.Close()

	response := send(router, "POST", "/recording", form.String(), "Content-Type", writer.FormDataContentType())
	if response.Code != http.StatusOK {
		t.Fatalf("status %d: %s", response.Code, response.Body)
	}
	call := (*calls)[0]
	if call.path != "/api/recording_search/search" || call.contentType != writer.FormDataContentType() || call.body != form.String() {
		t.Fatalf("the clip changed on its way: %+v", call)
	}
	var answer struct {
		ClipSeconds float64         `json:"clip_seconds"`
		Count       int             `json:"count"`
		Songs       []recordingSong `json:"songs"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if answer.Count != 2 || answer.ClipSeconds != 12.5 || answer.Songs[0].ID != "two" || !answer.Songs[0].Identified ||
		answer.Songs[0].Title != "Song 2" || answer.Songs[1].ID != "one" || answer.Songs[1].Score != 0.4 {
		t.Fatalf("unexpected answer %s", response.Body)
	}
}

func TestRecordingSearchKeepsTheCoreReason(t *testing.T) {
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		w.Write([]byte(`{"error":"Search by Recording is disabled."}`))
	})
	response := send(router, "POST", "/recording", "x")
	if response.Code != http.StatusServiceUnavailable || response.Body.String() != `{"error":"Search by Recording is disabled."}` {
		t.Fatalf("unexpected answer %d %s", response.Code, response.Body)
	}
}

func TestAlchemySendsTheVocalMode(t *testing.T) {
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{}`)) })
	send(router, "POST", "/api/alchemy", `{"items":[{"id":"rock:1","op":"ADD","type":"mood"}],"vocal_mode":"vocals_only"}`)
	send(router, "POST", "/api/alchemy", `{"items":[{"id":"seed","op":"ADD","type":"song"}]}`)
	if !strings.Contains((*calls)[0].body, `"vocal_mode":"vocals_only"`) || !strings.Contains((*calls)[0].body, `"type":"mood"`) {
		t.Fatalf("unexpected request %s", (*calls)[0].body)
	}
	if strings.Contains((*calls)[1].body, "vocal_mode") {
		t.Fatalf("a mixed request sent a vocal mode: %s", (*calls)[1].body)
	}
}

func TestRadioKeepsItsItemsAndVocalMode(t *testing.T) {
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {})
	station := func(name, seeds, mode string) string {
		body, _ := json.Marshal(map[string]any{"name": name, "seed_songs": seeds, "temperature": 1.5, "subtract_distance": 0.2, "vocal_mode": mode})
		return string(body)
	}
	const seeds = `[{"id":"seed","op":"ADD","type":"song","label":"Song 0"}]`
	for _, bad := range []string{
		station("", seeds, ""), station("Station", "[]", ""), station("Station", "not json", ""),
		station("Station", `[{"id":"seed","op":"SUBTRACT"}]`, ""), station("Station", seeds, "loud"),
	} {
		if response := send(router, "POST", "/api/radios", bad); response.Code != http.StatusBadRequest {
			t.Fatalf("%s was accepted with %d", bad, response.Code)
		}
	}
	if response := send(router, "POST", "/api/radios", station("Station", seeds, "")); response.Code != http.StatusOK {
		t.Fatalf("create failed: %s", response.Body)
	}
	read := func() RadioStation {
		var radio RadioStation
		if err := json.Unmarshal(send(router, "GET", "/api/radios/1/seed", "").Body.Bytes(), &radio); err != nil {
			t.Fatal(err)
		}
		return radio
	}
	if radio := read(); radio.VocalMode != "mixed" || radio.SeedSongs != seeds {
		t.Fatalf("unexpected station %+v", radio)
	}

	const changed = `[{"id":"3","op":"ADD","type":"playlist","label":"Playlist 1"}]`
	if response := send(router, "PUT", "/api/radios/1", station("Renamed", changed, "instrumental_only")); response.Code != http.StatusOK {
		t.Fatalf("update failed: %s", response.Body)
	}
	if radio := read(); radio.Name != "Renamed" || radio.VocalMode != "instrumental_only" || radio.SeedSongs != changed || radio.Temperature != 1.5 {
		t.Fatalf("unexpected station %+v", radio)
	}
	if _, err := db.Exec(`UPDATE radio_stations SET user_id = 8`); err != nil {
		t.Fatal(err)
	}
	if response := send(router, "PUT", "/api/radios/1", station("Taken", seeds, "")); response.Code != http.StatusNotFound {
		t.Fatalf("another user's station answered %d", response.Code)
	}
}

func TestListenersReadOnlyTheSettingsOfTheWebPage(t *testing.T) {
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {})
	setConfig(t, "audiomuse_ai_core_url", "http://core")
	setConfig(t, similarSongsConfigKey, "semgrove")
	setConfig(t, "audiomuse_ai_api_token", "hidden")
	body := send(router, "GET", "/configuration?f=json", "").Body.String()
	if !strings.Contains(body, "http://core") || !strings.Contains(body, "semgrove") || strings.Contains(body, "hidden") {
		t.Fatalf("unexpected settings: %s", body)
	}
}
