package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"net/url"
	"strconv"
)

const (
	similarSongsConfigKey = "audiomuse_ai_similar_songs"
	engineMusiCNN         = "musicnn"
	engineDCLAP           = "dclap"
	engineHyperbolic      = "hyperbolic"
	engineSemGrove        = "semgrove"

	unknownSimilarity = -1
)

type songMatch struct {
	ID         string
	Similarity float64
}

func similarSongsEngine(db *sql.DB) (string, error) {
	engine, err := GetConfig(db, similarSongsConfigKey)
	if err != nil && err != sql.ErrNoRows {
		return engineMusiCNN, err
	}
	switch engine {
	case engineDCLAP, engineHyperbolic, engineSemGrove:
		return engine, nil
	}
	return engineMusiCNN, nil
}

func instrumentalFilter(mode string) string {
	if mode == "instrumental_only" || mode == "vocals_only" {
		return mode
	}
	return ""
}

func (cl *AudioMuseClient) GetSimilarSongs(ctx context.Context, engine, itemID string, count int, vocalMode string) ([]byte, int, error) {
	path := ""
	request := map[string]any{"item_id": itemID, "limit": count}
	if vocalMode != "" {
		request["vocal_mode"] = vocalMode
	}
	switch engine {
	case engineDCLAP:
		path = "/api/clap/search_by_song"
	case engineHyperbolic:
		path = "/api/hyperbolic/similar"
		request["mode"] = "similar"
	case engineSemGrove:
		path = "/api/sem_grove/search"
		request["limit"] = count + 1
		delete(request, "vocal_mode")
	default:
		query := url.Values{"item_id": {itemID}, "n": {strconv.Itoa(count)}}
		if vocalMode != "" {
			query.Set("vocal_mode", vocalMode)
		}
		return cl.Get(ctx, "/api/similar_tracks", query)
	}
	payload, err := json.Marshal(request)
	if err != nil {
		return nil, 0, err
	}
	return cl.Post(ctx, path, bytes.NewReader(payload))
}

func shareOfOne(value float64) float64 {
	if math.IsNaN(value) {
		return unknownSimilarity
	}
	return math.Min(1, math.Max(0, value))
}

func parseSimilarSongs(body []byte, engine, seedID string, count int) ([]songMatch, error) {
	type similarSong struct {
		ItemID     string   `json:"item_id"`
		IsSeed     bool     `json:"is_seed"`
		Distance   *float64 `json:"distance"`
		Similarity *float64 `json:"similarity"`
	}
	var songs []similarSong
	if trimmed := bytes.TrimSpace(body); len(trimmed) > 0 && trimmed[0] == '[' {
		if err := json.Unmarshal(trimmed, &songs); err != nil {
			return nil, err
		}
	} else {
		var answer struct {
			Results []similarSong `json:"results"`
		}
		if err := json.Unmarshal(trimmed, &answer); err != nil {
			return nil, err
		}
		songs = answer.Results
	}
	var matches []songMatch
	for _, song := range songs {
		if len(matches) == count {
			break
		}
		if song.ItemID == "" || song.ItemID == seedID || song.IsSeed {
			continue
		}
		match := songMatch{ID: song.ItemID, Similarity: unknownSimilarity}
		switch {
		case song.Similarity != nil:
			match.Similarity = shareOfOne(*song.Similarity)
		case song.Distance != nil && engine == engineHyperbolic:
			match.Similarity = shareOfOne(1 / (1 + math.Max(0, *song.Distance)))
		case song.Distance != nil:
			match.Similarity = shareOfOne(1 - *song.Distance)
		}
		matches = append(matches, match)
	}
	return matches, nil
}

func coreErrorText(body []byte, status int) string {
	var answer struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(body, &answer); err == nil && answer.Error != "" {
		return answer.Error
	}
	return fmt.Sprintf("AudioMuse-AI Core returned HTTP %d.", status)
}

func checkCoreAnswer(body []byte, status int, err error) ([]byte, error) {
	if err == ErrAudioMuse401 {
		return nil, errors.New("AudioMuse-AI authentication failed.")
	}
	if err != nil {
		log.Printf("Error calling AudioMuse-AI: %v", err)
		return nil, errors.New("Failed to connect to AudioMuse-AI Core service.")
	}
	if status != http.StatusOK {
		log.Printf("AudioMuse-AI returned status %d: %s", status, body)
		return nil, errors.New(coreErrorText(body, status))
	}
	return body, nil
}

func findSimilarSongs(ctx context.Context, songID string, count int, vocalMode string) ([]songMatch, error) {
	engine, err := similarSongsEngine(db)
	if err != nil {
		log.Printf("Error reading the similar songs setting: %v", err)
	}
	body, err := checkCoreAnswer(audioMuseClient.GetSimilarSongs(ctx, engine, songID, count, vocalMode))
	if err != nil {
		return nil, err
	}
	matches, err := parseSimilarSongs(body, engine, songID, count)
	if err != nil {
		log.Printf("Error reading the similar songs: %v", err)
		return nil, errors.New("Failed to parse similar tracks from AudioMuse-AI Core.")
	}
	return matches, nil
}

func findSongPath(ctx context.Context, startID, endID string, maxSongs int, vocalMode string) ([]songMatch, error) {
	body, err := checkCoreAnswer(audioMuseClient.GetSongPath(ctx, startID, endID, maxSongs, vocalMode))
	if err != nil {
		return nil, err
	}
	var answer struct {
		Path []struct {
			ItemID    string    `json:"item_id"`
			Embedding []float64 `json:"embedding_vector"`
		} `json:"path"`
	}
	if err := json.Unmarshal(body, &answer); err != nil {
		log.Printf("Error reading the song path: %v", err)
		return nil, errors.New("Failed to parse song path from AudioMuse-AI Core.")
	}
	var start []float64
	if len(answer.Path) > 0 && answer.Path[0].ItemID == startID {
		start = answer.Path[0].Embedding
	}
	matches := make([]songMatch, len(answer.Path))
	for i, song := range answer.Path {
		matches[i] = songMatch{ID: song.ItemID, Similarity: cosineSimilarity(start, song.Embedding)}
	}
	return matches, nil
}

func cosineSimilarity(a, b []float64) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return unknownSimilarity
	}
	var product, lengthA, lengthB float64
	for i := range a {
		product += a[i] * b[i]
		lengthA += a[i] * a[i]
		lengthB += b[i] * b[i]
	}
	if lengthA == 0 || lengthB == 0 {
		return unknownSimilarity
	}
	return shareOfOne(product / math.Sqrt(lengthA*lengthB))
}

func matchIDs(matches []songMatch) []string {
	ids := make([]string, len(matches))
	for i, match := range matches {
		ids[i] = match.ID
	}
	return ids
}

func similarSongsSeed(db *sql.DB, id string) (string, error) {
	var seed string
	err := db.QueryRow(`SELECT id FROM songs WHERE id = ? AND cancelled = 0`, id).Scan(&seed)
	if err != sql.ErrNoRows {
		return seed, err
	}
	artist, ok := resolveArtistIDToName(db, id)
	if !ok {
		return "", sql.ErrNoRows
	}
	err = db.QueryRow(`SELECT id FROM songs WHERE (artist = ? OR album_artist = ?) AND cancelled = 0 ORDER BY RANDOM() LIMIT 1`,
		artist, artist).Scan(&seed)
	return seed, err
}
