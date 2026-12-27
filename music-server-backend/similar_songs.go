package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
)

const (
	similarSongsConfigKey = "audiomuse_ai_similar_songs"
	engineMusiCNN         = "musicnn"
	engineDCLAP           = "dclap"
	engineHyperbolic      = "hyperbolic"
	engineSemGrove        = "semgrove"
)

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

func (cl *AudioMuseClient) GetSimilarSongs(ctx context.Context, engine, itemID string, count int) ([]byte, int, error) {
	path := ""
	request := map[string]any{"item_id": itemID, "limit": count}
	switch engine {
	case engineDCLAP:
		path = "/api/clap/search_by_song"
	case engineHyperbolic:
		path = "/api/hyperbolic/similar"
		request["mode"] = "similar"
	case engineSemGrove:
		path = "/api/sem_grove/search"
		request["limit"] = count + 1
	default:
		return cl.Get(ctx, "/api/similar_tracks", url.Values{"item_id": {itemID}, "n": {strconv.Itoa(count)}})
	}
	payload, err := json.Marshal(request)
	if err != nil {
		return nil, 0, err
	}
	return cl.Post(ctx, path, bytes.NewReader(payload))
}

func parseSimilarSongIDs(body []byte, seedID string, count int) ([]string, error) {
	type similarSong struct {
		ItemID string `json:"item_id"`
		IsSeed bool   `json:"is_seed"`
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
	var ids []string
	for _, song := range songs {
		if len(ids) == count {
			break
		}
		if song.ItemID != "" && song.ItemID != seedID && !song.IsSeed {
			ids = append(ids, song.ItemID)
		}
	}
	return ids, nil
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
