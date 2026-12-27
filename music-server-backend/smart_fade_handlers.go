package main

import (
	"context"
	"database/sql"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

const smartFadeCorePath = "/api/recording_search"

func smartFadeAvailability(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
	defer cancel()
	_, status, err := audioMuseClient.Post(ctx, smartFadeCorePath+"/smart_fade", strings.NewReader("{}"))
	c.JSON(http.StatusOK, gin.H{"configured": err == nil && status == http.StatusBadRequest})
}

func smartFadeWarmup(c *gin.Context) {
	audioMuseClient.ProxyGin(c, http.MethodPost, smartFadeCorePath+"/smart_fade/warmup")
}

func smartFadeOrder(c *gin.Context) {
	audioMuseClient.ProxyGin(c, http.MethodPost, smartFadeCorePath+"/smart_fade")
}

func smartFadeTransition(c *gin.Context) {
	audioMuseClient.ProxyGin(c, http.MethodGet, smartFadeCorePath+"/transition")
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
	c.Request.URL.RawQuery = url.Values{
		"start":   {strconv.FormatFloat(start, 'f', -1, 64)},
		"seconds": {strconv.FormatFloat(seconds, 'f', -1, 64)},
	}.Encode()
	audioMuseClient.ProxyGin(c, http.MethodGet, smartFadeCorePath+"/play/"+url.PathEscape(id), "X-Song-Seconds")
}
