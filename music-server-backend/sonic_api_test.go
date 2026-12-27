package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestSimilarSongs2UseTheChosenEngine(t *testing.T) {
	status := http.StatusOK
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		w.Write([]byte(`{"results":[{"item_id":"two","similarity":0.9}]}`))
	})
	setConfig(t, similarSongsConfigKey, engineDCLAP)
	if got := similarIDs(t, send(router, "GET", "/similar2?id=seed&f=json", "")); strings.Join(got, " ") != "two" {
		t.Fatalf("unexpected songs %v", got)
	}
	if (*calls)[0].path != "/api/clap/search_by_song" {
		t.Fatalf("unexpected Core call %+v", (*calls)[0])
	}
	if body := send(router, "GET", "/similar2?id=seed", "").Body.String(); !strings.Contains(body, `<similarSongs2><song id="two"`) {
		t.Fatalf("unexpected XML %s", body)
	}

	status = http.StatusServiceUnavailable
	if got := similarIDs(t, send(router, "GET", "/similar2?id=seed&f=json", "")); strings.Join(got, " ") != "one" {
		t.Fatalf("without AudioMuse-AI the same artist was expected, got %v", got)
	}
	if code := send(router, "GET", "/similar2?id=nothing&f=json", "").Code; code != http.StatusNotFound {
		t.Fatalf("an unknown song answered %d", code)
	}
}

func TestSimilarSongsAcceptAnArtist(t *testing.T) {
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`[{"item_id":"one"}]`)) })
	clearArtists := func() {
		artistIDCacheMu.Lock()
		artistIDCacheMap = nil
		artistIDCacheMu.Unlock()
	}
	clearArtists()
	t.Cleanup(clearArtists)
	if got := similarIDs(t, send(router, "GET", "/similar2?f=json&id="+GenerateArtistID("Artist B"), "")); strings.Join(got, " ") != "one" {
		t.Fatalf("unexpected songs %v", got)
	}
	if seed := (*calls)[0].query["item_id"][0]; seed != "two" {
		t.Fatalf("the artist started from %s", seed)
	}
}

func TestInstrumentalFilterReachesEverySearch(t *testing.T) {
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/sonic_fingerprint/generate" || r.URL.Path == "/api/similar_tracks" {
			w.Write([]byte(`[]`))
			return
		}
		w.Write([]byte(`{"results":[],"path":[]}`))
	})
	sent := func(engine, mode string) []bool {
		*calls = nil
		setConfig(t, similarSongsConfigKey, engine)
		query := "&vocal_mode=" + mode
		body := fmt.Sprintf(`{"query":"piano","targets":{"AXIS":"LABEL"},"vocal_mode":%q}`, mode)
		send(router, "GET", "/similar?id=seed"+query, "")
		send(router, "GET", "/path?startId=seed&endId=one"+query, "")
		send(router, "GET", "/fingerprint?x=1"+query, "")
		send(router, "POST", "/recording?x=1"+query, "x")
		send(router, "POST", "/clap", body)
		send(router, "POST", "/semantic", body)
		send(router, "POST", "/themes", body)
		found := []bool{}
		for _, call := range *calls {
			found = append(found, strings.Contains(call.body, `"vocal_mode":"`+mode+`"`) || strings.Join(call.query["vocal_mode"], ",") == mode)
		}
		return found
	}
	want := "[true true true true true false false]"
	for _, engine := range []string{engineMusiCNN, engineDCLAP, engineHyperbolic} {
		if got := fmt.Sprint(sent(engine, "instrumental_only")); got != want {
			t.Fatalf("engine %s sent %s", engine, got)
		}
	}
	if got := fmt.Sprint(sent(engineSemGrove, "vocals_only")); got != "[false true true true true false false]" {
		t.Fatalf("SemGrove sent %s", got)
	}
	sent(engineMusiCNN, "mixed")
	for _, call := range *calls {
		if strings.Contains(call.body, "vocal_mode") || len(call.query["vocal_mode"]) > 0 {
			t.Fatalf("a mixed request sent a vocal mode: %+v", call)
		}
	}
}

func readSonicMatches(t *testing.T, response *httptest.ResponseRecorder) string {
	t.Helper()
	var answer struct {
		Response struct {
			Status string `json:"status"`
			Match  []struct {
				Entry      SubsonicSong `json:"entry"`
				Similarity float64      `json:"similarity"`
			} `json:"sonicMatch"`
		} `json:"subsonic-response"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		t.Fatalf("invalid answer %s: %v", response.Body, err)
	}
	if answer.Response.Match == nil {
		t.Fatalf("no sonicMatch list in %s", response.Body)
	}
	found := []string{}
	for _, match := range answer.Response.Match {
		found = append(found, fmt.Sprintf("%s=%.2f", match.Entry.ID, match.Similarity))
	}
	return strings.Join(found, " ")
}

func TestSonicSimilarTracksGiveASimilarity(t *testing.T) {
	answer := ""
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(answer)) })
	for _, tc := range []struct{ engine, answer, want string }{
		{engineMusiCNN, `[{"item_id":"one","distance":0.05},{"item_id":"two","distance":1.4}]`, "one=0.95 two=0.00"},
		{engineDCLAP, `{"results":[{"item_id":"one","similarity":0.97},{"item_id":"two","similarity":-0.2}]}`, "one=0.97 two=0.00"},
		{engineHyperbolic, `{"results":[{"item_id":"one","distance":0},{"item_id":"two","distance":3}]}`, "one=1.00 two=0.25"},
		{engineSemGrove, `{"results":[{"item_id":"seed","similarity":1},{"item_id":"one","similarity":0.7}]}`, "one=0.70"},
		{engineMusiCNN, `[{"item_id":"one"}]`, "one=-1.00"},
		{engineMusiCNN, `[]`, ""},
	} {
		answer = tc.answer
		setConfig(t, similarSongsConfigKey, tc.engine)
		if got := readSonicMatches(t, send(router, "GET", "/sonic/similar?id=seed&f=json", "")); got != tc.want {
			t.Fatalf("%s gave %q, expected %q", tc.engine, got, tc.want)
		}
	}
	if (*calls)[0].query["n"][0] != "10" {
		t.Fatalf("the default count is %v", (*calls)[0].query["n"])
	}
	answer = `[{"item_id":"one","distance":0.25}]`
	body := send(router, "GET", "/sonic/similar?id=seed", "").Body.String()
	if !strings.Contains(body, `<sonicMatch similarity="0.75"><entry id="one"`) || !strings.Contains(body, `</entry></sonicMatch></subsonic-response>`) {
		t.Fatalf("unexpected XML %s", body)
	}
	if code := send(router, "GET", "/sonic/similar?f=json", "").Code; code != http.StatusBadRequest {
		t.Fatalf("a missing id answered %d", code)
	}
}

func TestSonicPathComparesWithTheStart(t *testing.T) {
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"path":[{"item_id":"seed","embedding_vector":[1,0]},{"item_id":"one","embedding_vector":[1,1]},{"item_id":"two","embedding_vector":[]}]}`))
	})
	want := fmt.Sprintf("seed=1.00 one=%.2f two=-1.00", math.Sqrt(0.5))
	if got := readSonicMatches(t, send(router, "GET", "/sonic/path?startSongId=seed&endSongId=two&f=json", "")); got != want {
		t.Fatalf("got %q, expected %q", got, want)
	}
	if got := readSonicMatches(t, send(router, "GET", "/sonic/path?startSongId=two&endSongId=one&f=json", "")); got != "seed=-1.00 one=-1.00 two=-1.00" {
		t.Fatalf("a path without its start got %q", got)
	}
	*calls = (*calls)[:1]
	send(router, "GET", "/sonic/path?startSongId=seed&endSongId=two&count=7&f=json", "")
	send(router, "GET", "/path?startId=seed&endId=two&f=json", "")
	first, second, third := (*calls)[0].query, (*calls)[1].query, (*calls)[2].query
	if first["max_steps"][0] != "25" || second["max_steps"][0] != "7" || third["max_steps"] != nil || first["end_song_id"][0] != "two" {
		t.Fatalf("unexpected Core calls %v %v %v", first, second, third)
	}
	if code := send(router, "GET", "/sonic/path?startSongId=seed&f=json", "").Code; code != http.StatusBadRequest {
		t.Fatalf("a missing end answered %d", code)
	}
}

func TestExtensionsFollowTheOpenSubsonicFormat(t *testing.T) {
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {})
	if body := send(router, "GET", "/extensions?f=json", "").Body.String(); !strings.Contains(body, `{"name":"sonicSimilarity","versions":[1]}`) {
		t.Fatalf("unexpected JSON %s", body)
	}
	if body := send(router, "GET", "/extensions", "").Body.String(); !strings.Contains(body, `<openSubsonicExtensions name="sonicSimilarity"><versions>1</versions></openSubsonicExtensions>`) {
		t.Fatalf("unexpected XML %s", body)
	}
}

func addListeners(t *testing.T) {
	t.Helper()
	for _, statement := range []string{
		`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, password_plain TEXT, is_admin BOOLEAN, api_key TEXT)`,
		`CREATE TABLE play_history (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, song_id TEXT NOT NULL, played_at TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS starred_songs (user_id INTEGER, song_id TEXT, starred_at TEXT)`,
		`INSERT INTO users VALUES (7, 'listener', '', '', 1, NULL)`,
		`UPDATE songs SET play_count = 5, last_played = '2026-01-05T10:00:00Z' WHERE id = 'one'`,
		`UPDATE songs SET play_count = 2, last_played = '2026-02-05T10:00:00Z' WHERE id = 'two'`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	ensureLibraryDerivedTables(db)
	if err := RebuildLibraryIndex(db); err != nil {
		t.Fatal(err)
	}
}

func heardAlbums(t *testing.T, router *gin.Engine, list string) string {
	t.Helper()
	var answer struct {
		Response struct {
			List struct {
				Albums []SubsonicAlbum `json:"album"`
			} `json:"albumList2"`
		} `json:"subsonic-response"`
	}
	body := send(router, "GET", list, "").Body.Bytes()
	if err := json.Unmarshal(body, &answer); err != nil {
		t.Fatalf("invalid answer %s: %v", body, err)
	}
	names := []string{}
	for _, album := range answer.Response.List.Albums {
		names = append(names, album.Name)
	}
	return strings.Join(names, ", ")
}

func TestPlayedAlbumsBelongToTheListener(t *testing.T) {
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {})
	addListeners(t)
	router.GET("/albums", subsonicGetAlbumList2)
	router.GET("/album", subsonicGetAlbum)
	router.GET("/song", subsonicGetSong)
	const frequent, recent = "/albums?type=frequent&f=json", "/albums?type=recent&f=json"

	if got := heardAlbums(t, router, frequent) + " | " + heardAlbums(t, router, recent); got != "Album 1, Album 2 | Album 2, Album 1" {
		t.Fatalf("one user got %s", got)
	}
	if _, err := db.Exec(`UPDATE songs SET play_count = 9 WHERE id = 'two'`); err != nil {
		t.Fatal(err)
	}
	if got := heardAlbums(t, router, frequent); got != "Album 2, Album 1" {
		t.Fatalf("new plays wait for a scan: %s", got)
	}

	for _, statement := range []string{
		`INSERT INTO users VALUES (8, 'other', '', '', 0, NULL)`,
		`INSERT INTO play_history (user_id, song_id, played_at) VALUES (8, 'two', '2026-02-05T10:00:00Z'), (7, 'one', '2026-01-05T10:00:00Z')`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	if got := heardAlbums(t, router, frequent) + " | " + heardAlbums(t, router, recent); got != "Album 1 | Album 1" {
		t.Fatalf("the listener got %s", got)
	}
	if got := heardAlbums(t, router, frequent+"&offset=1"); got != "" {
		t.Fatalf("the second page has %s", got)
	}
	if body := send(router, "GET", "/song?id=two&f=json", "").Body.String(); strings.Contains(body, "lastPlayed") {
		t.Fatalf("another user's play shows up: %s", body)
	}
	if body := send(router, "GET", "/album?id=one&f=json", "").Body.String(); strings.Count(body, "lastPlayed") != 1 {
		t.Fatalf("the own play is missing: %s", body)
	}
}

func TestFingerprintSignsInAsTheListener(t *testing.T) {
	gate := gin.New()
	gate.Use(SubsonicAuthMiddleware())
	gate.GET("/rest/getAlbumList2.view", subsonicGetAlbumList2)
	asked := url.Values{}
	heard := ""
	router, _ := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {})
	addListeners(t)
	if _, err := db.Exec(`INSERT INTO users VALUES (8, 'other', '', '', 0, NULL);
		INSERT INTO play_history (user_id, song_id, played_at) VALUES (8, 'two', '2026-02-05T10:00:00Z'), (7, 'one', '2026-01-05T10:00:00Z')`); err != nil {
		t.Fatal(err)
	}

	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var login map[string]string
		if err := json.NewDecoder(r.Body).Decode(&login); err != nil {
			t.Errorf("invalid request: %v", err)
		}
		asked = url.Values{"u": {login["navidrome_user"]}, "p": {fmt.Sprintf("enc:%x", login["navidrome_password"])}, "type": {"frequent"}, "f": {"json"}}
		heard = heardAlbums(t, gate, "/rest/getAlbumList2.view?"+asked.Encode())
		w.Write([]byte(`[{"item_id":"two"}]`))
	}))
	defer core.Close()
	t.Setenv("AUDIOMUSE_AI_CORE_URL", core.URL)

	response := send(router, "GET", "/fingerprint?f=json", "")
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"title":"Song 2"`) {
		t.Fatalf("unexpected answer %d %s", response.Code, response.Body)
	}
	if asked.Get("u") != "listener" || heard != "Album 1" {
		t.Fatalf("AudioMuse-AI read %q as %q", heard, asked.Get("u"))
	}
	if code := send(gate, "GET", "/rest/getAlbumList2.view?"+asked.Encode(), "").Code; code != http.StatusUnauthorized {
		t.Fatalf("the login still works afterwards: %d", code)
	}
}

func TestTheCoreLoginIsNeverAnAdmin(t *testing.T) {
	password, takeBack, err := lendCoreLogin(User{ID: 7, Username: "listener", IsAdmin: true})
	if err != nil {
		t.Fatal(err)
	}
	user, ok := authCacheLookup("listener", fmt.Sprintf("enc:%x", password))
	if !ok || user.IsAdmin || user.ID != 7 {
		t.Fatalf("unexpected login %+v %t", user, ok)
	}
	takeBack()
	if _, ok := authCacheLookup("listener", fmt.Sprintf("enc:%x", password)); ok {
		t.Fatal("the login was not taken back")
	}
}

func TestTextSearchSendsConceptsAndThemes(t *testing.T) {
	status, answer := http.StatusOK, `{"query":"piano","count":2,"results":[{"item_id":"two"},{"item_id":"one"}],"steering_warnings":["techno is weak"]}`
	router, calls := startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		w.Write([]byte(answer))
	})
	response := send(router, "POST", "/clap", `{"query":"piano","steering":[{"term":"techno","weight":5,"direction":"more"},{"term":"choir","direction":"less"}]}`)
	var found struct {
		Query    string         `json:"query"`
		Count    int            `json:"count"`
		Songs    []SubsonicSong `json:"songs"`
		Warnings []string       `json:"warnings"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &found); err != nil {
		t.Fatal(err)
	}
	if found.Query != "piano" || found.Count != 2 || len(found.Songs) != 2 || found.Songs[0].ID != "two" || len(found.Warnings) != 1 {
		t.Fatalf("unexpected answer %s", response.Body)
	}
	if want := `{"query":"piano","limit":50,"steering":[{"term":"techno","weight":5,"direction":"more"},{"term":"choir","direction":"less"}]}`; (*calls)[0].body != want {
		t.Fatalf("sent %s", (*calls)[0].body)
	}
	send(router, "POST", "/clap", `{"query":"piano","limit":5}`)
	if (*calls)[1].body != `{"query":"piano","limit":5}` {
		t.Fatalf("a plain search sent %s", (*calls)[1].body)
	}
	send(router, "POST", "/themes", `{"targets":{"AXIS_1_SETTING":"URBAN"}}`)
	if call := (*calls)[2]; call.path != "/api/lyrics/search/axes" || call.body != `{"limit":50,"targets":{"AXIS_1_SETTING":"URBAN"}}` {
		t.Fatalf("unexpected Core call %+v", call)
	}
	for _, target := range []string{"/clap", "/semantic", "/themes"} {
		if code := send(router, "POST", target, `{}`).Code; code != http.StatusBadRequest {
			t.Fatalf("%s accepted an empty search with %d", target, code)
		}
	}
	status, answer = http.StatusNotFound, `{"error":"No lyrics found."}`
	if response := send(router, "POST", "/themes", `{"targets":{"A":"B"}}`); response.Code != http.StatusNotFound || response.Body.String() != `{"error":"No lyrics found."}` {
		t.Fatalf("unexpected answer %d %s", response.Code, response.Body)
	}
}

func TestPlayedAlbumsStayQuickWithALongHistory(t *testing.T) {
	startFakeCore(t, func(w http.ResponseWriter, r *http.Request) {})
	addListeners(t)
	if _, err := db.Exec(`INSERT INTO users VALUES (8, 'other', '', '', 0, NULL);
		CREATE INDEX history_song ON play_history (user_id, song_id, played_at);
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000)
		INSERT INTO play_history (user_id, song_id, played_at) SELECT 7, CASE i % 3 WHEN 0 THEN 'one' WHEN 1 THEN 'two' ELSE 'seed' END, '2026-01-05T10:00:00Z' FROM n`); err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	query, args, err := heardAlbumsQuery(db, 7)
	if err != nil {
		t.Fatal(err)
	}
	var albums int
	if err := db.QueryRow(`SELECT COUNT(*) FROM albums JOIN `+query+` ON heard_key = group_key`, args...).Scan(&albums); err != nil {
		t.Fatal(err)
	}
	if took := time.Since(started); albums != 2 || took > 2*time.Second {
		t.Fatalf("%d albums in %v", albums, took)
	}
}
