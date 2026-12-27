package main

import (
	"encoding/json"
	"log"
	"net/http"
	"net/url"
	"time"

	"github.com/gin-gonic/gin"
)

type recordingSong struct {
	SubsonicSong
	Score      float64 `json:"score"`
	Identified bool    `json:"identified"`
}

func recordingWarmupHandler(c *gin.Context) {
	audioMuseClient.ProxyGin(c, http.MethodPost, smartFadeCorePath+"/warmup")
}

func recordingSearchHandler(c *gin.Context) {
	deadline := time.Now().Add(recordingCoreTimeout + 30*time.Second)
	control := http.NewResponseController(c.Writer)
	if err := control.SetReadDeadline(deadline); err != nil {
		log.Printf("Could not extend the recording upload time: %v", err)
	}
	if err := control.SetWriteDeadline(deadline); err != nil {
		log.Printf("Could not extend the recording answer time: %v", err)
	}

	query := url.Values{}
	if mode := instrumentalFilter(c.Query("vocal_mode")); mode != "" {
		query.Set("vocal_mode", mode)
	}
	body, status, err := audioMuseClient.PostUpload(c.Request.Context(), smartFadeCorePath+"/search", query,
		c.GetHeader("Content-Type"), c.Request.ContentLength, c.Request.Body)
	if err == ErrAudioMuse401 {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "AudioMuse-AI authentication failed. Please configure API token in Admin settings."})
		return
	}
	if err != nil {
		log.Printf("Error calling AudioMuse-AI for the recording search: %v", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "Failed to contact AudioMuse-AI Core"})
		return
	}
	if status != http.StatusOK {
		log.Printf("AudioMuse-AI returned status %d for the recording search", status)
		c.JSON(status, gin.H{"error": coreErrorText(body, status)})
		return
	}

	var answer struct {
		ClipSeconds float64 `json:"clip_seconds"`
		Results     []struct {
			ItemID     string  `json:"item_id"`
			Score      float64 `json:"score"`
			Identified bool    `json:"identified"`
		} `json:"results"`
	}
	if err := json.Unmarshal(body, &answer); err != nil {
		log.Printf("Error parsing the recording search answer: %v", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "Failed to parse the recording search results"})
		return
	}

	ids := make([]string, len(answer.Results))
	for i, result := range answer.Results {
		ids[i] = result.ItemID
	}
	found, err := getSongsByIDs(ids)
	if err != nil {
		log.Printf("Error loading the recording search songs: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Database error fetching song details"})
		return
	}
	details := make(map[string]SubsonicSong, len(found))
	for _, song := range found {
		details[song.ID] = song
	}
	songs := []recordingSong{}
	for _, result := range answer.Results {
		if song, ok := details[result.ItemID]; ok {
			songs = append(songs, recordingSong{SubsonicSong: song, Score: result.Score, Identified: result.Identified})
		}
	}
	c.JSON(http.StatusOK, gin.H{"clip_seconds": answer.ClipSeconds, "count": len(songs), "songs": songs})
}
