package main

import (
	"database/sql"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

const smartFadeCorePath = "/api/recording_search"

func smartFadeAvailability(c *gin.Context) {
	_, err := audioMuseClient.baseURL()
	c.JSON(http.StatusOK, gin.H{"configured": err == nil})
}

func smartFadeOrder(c *gin.Context) {
	proxySmartFade(c, http.MethodPost, "/smart_fade", c.Request.URL.Query())
}

func smartFadeTransition(c *gin.Context) {
	proxySmartFade(c, http.MethodGet, "/transition", c.Request.URL.Query())
}

func smartFadeAudio(c *gin.Context) {
	id := c.Param("id")
	if id == "." || id == ".." || strings.ContainsAny(id, "/\\") {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid song ID."})
		return
	}
	start, startErr := strconv.ParseFloat(c.Query("start"), 64)
	seconds, secondsErr := strconv.ParseFloat(c.Query("seconds"), 64)
	if startErr != nil || math.IsNaN(start) || math.IsInf(start, 0) || start < 0 ||
		secondsErr != nil || math.IsNaN(seconds) || seconds <= 0 || seconds > 120 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Provide a nonnegative start and a clip length up to 120 seconds."})
		return
	}
	if _, err := QuerySongPath(db, id); err != nil {
		if err == sql.ErrNoRows {
			c.JSON(http.StatusNotFound, gin.H{"error": "Song not found."})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Could not look up the song."})
		return
	}
	proxySmartFade(c, http.MethodGet, "/play/"+url.PathEscape(id), url.Values{
		"start":   {strconv.FormatFloat(start, 'f', -1, 64)},
		"seconds": {strconv.FormatFloat(seconds, 'f', -1, 64)},
	}, "X-Song-Seconds")
}

func proxySmartFade(c *gin.Context, method, path string, query url.Values, responseHeaders ...string) {
	// Core may have multiple media providers. Match the MusicServer queue against its provider.
	if server := getEnv("AUDIOMUSE_AI_SMART_FADE_SERVER", ""); server != "" {
		query.Set("server", server)
	}
	c.Request.URL.RawQuery = query.Encode()
	audioMuseClient.ProxyGin(c, method, smartFadeCorePath+path, responseHeaders...)
}
