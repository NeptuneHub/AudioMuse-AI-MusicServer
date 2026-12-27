package main

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
)

const textSearchLimit = 50

type searchConcept struct {
	Term      string  `json:"term"`
	Weight    float64 `json:"weight,omitempty"`
	Direction string  `json:"direction"`
}

type textSearch struct {
	Query     string            `json:"query,omitempty"`
	Limit     int               `json:"limit"`
	VocalMode string            `json:"vocal_mode,omitempty"`
	Steering  []searchConcept   `json:"steering,omitempty"`
	Targets   map[string]string `json:"targets,omitempty"`
}

func readTextSearch(c *gin.Context) (textSearch, bool) {
	var search textSearch
	if err := c.ShouldBindJSON(&search); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
		return search, false
	}
	if search.Limit <= 0 {
		search.Limit = textSearchLimit
	}
	search.VocalMode = instrumentalFilter(search.VocalMode)
	return search, true
}

func answerTextSearch(c *gin.Context, corePath string, search textSearch) {
	payload, err := json.Marshal(search)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request body"})
		return
	}
	body, status, err := audioMuseClient.Post(c.Request.Context(), corePath, bytes.NewReader(payload))
	if err == ErrAudioMuse401 {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "AudioMuse-AI authentication failed. Please configure API token in Admin settings."})
		return
	}
	if err != nil {
		log.Printf("Error calling AudioMuse-AI %s: %v", corePath, err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "Failed to connect to AudioMuse-AI Core service"})
		return
	}
	if status != http.StatusOK {
		log.Printf("AudioMuse-AI %s returned status %d: %s", corePath, status, body)
		c.JSON(status, gin.H{"error": coreErrorText(body, status)})
		return
	}

	var answer struct {
		Query   string `json:"query"`
		Count   int    `json:"count"`
		Results []struct {
			ItemID string `json:"item_id"`
		} `json:"results"`
		Warnings []string `json:"steering_warnings"`
	}
	if err := json.Unmarshal(body, &answer); err != nil {
		log.Printf("Error reading the AudioMuse-AI %s answer: %v", corePath, err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "Failed to parse the search results"})
		return
	}

	ids := make([]string, len(answer.Results))
	for i, result := range answer.Results {
		ids[i] = result.ItemID
	}
	songs, err := getSongsByIDs(ids)
	if err != nil {
		log.Printf("Error loading the text search songs: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Database error fetching song details"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"query": answer.Query, "count": answer.Count, "songs": songs, "warnings": answer.Warnings})
}

func clapSearchHandler(c *gin.Context) {
	search, ok := readTextSearch(c)
	if !ok {
		return
	}
	if search.Query == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Query parameter is required"})
		return
	}
	search.Targets = nil
	answerTextSearch(c, "/api/clap/search", search)
}

func semanticSearchHandler(c *gin.Context) {
	search, ok := readTextSearch(c)
	if !ok {
		return
	}
	if search.Query == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Query parameter is required"})
		return
	}
	answerTextSearch(c, "/api/lyrics/search/text", textSearch{Query: search.Query, Limit: search.Limit})
}

func lyricsThemeSearchHandler(c *gin.Context) {
	search, ok := readTextSearch(c)
	if !ok {
		return
	}
	if len(search.Targets) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Choose at least one lyrics theme"})
		return
	}
	answerTextSearch(c, "/api/lyrics/search/axes", textSearch{Targets: search.Targets, Limit: search.Limit})
}

func clapTopQueriesHandler(c *gin.Context) {
	audioMuseClient.ProxyGin(c, http.MethodGet, "/api/clap/top_queries")
}

func searchConceptsHandler(c *gin.Context) {
	audioMuseClient.ProxyGin(c, http.MethodGet, "/api/clap/concepts")
}

func lyricsThemesHandler(c *gin.Context) {
	audioMuseClient.ProxyGin(c, http.MethodGet, "/api/lyrics/axes")
}
