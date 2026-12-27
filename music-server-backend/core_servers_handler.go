package main

import (
	"encoding/json"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
)

func coreServersHandler(c *gin.Context) {
	body, status, err := audioMuseClient.Get(c.Request.Context(), "/api/servers", nil)
	if err == ErrAudioMuse401 {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "AudioMuse-AI authentication failed. Check the API token."})
		return
	}
	if err != nil {
		log.Printf("Error listing the AudioMuse-AI servers: %v", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "Failed to contact AudioMuse-AI Core"})
		return
	}
	if status != http.StatusOK {
		c.JSON(http.StatusBadGateway, gin.H{"error": coreErrorText(body, status)})
		return
	}
	var answer struct {
		Servers []struct {
			Name       string `json:"name"`
			ServerType string `json:"server_type"`
			IsDefault  bool   `json:"is_default"`
		} `json:"servers"`
	}
	if err := json.Unmarshal(body, &answer); err != nil {
		log.Printf("Error parsing the AudioMuse-AI servers: %v", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "Failed to parse the AudioMuse-AI servers"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"servers": answer.Servers})
}
