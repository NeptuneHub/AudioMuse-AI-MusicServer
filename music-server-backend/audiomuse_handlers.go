// Suggested path: music-server-backend/audiomuse_handlers.go
package main

import (
	"encoding/json"
	"log"

	"github.com/gin-gonic/gin"
)

// getSongsByIDs is a helper function to fetch song details from a list of IDs, preserving order.
func getSongsByIDs(ids []string) ([]SubsonicSong, error) {
	results, err := QuerySongsByIDs(db, ids)
	if err != nil {
		return nil, err
	}

	found := make(map[string]SongResult, len(results))
	for _, result := range results {
		found[result.ID] = result
	}
	songs := make([]SubsonicSong, 0, len(results))
	for _, id := range ids {
		if result, ok := found[id]; ok {
			songs = append(songs, buildSubsonicSong(result))
			delete(found, id)
		}
	}

	return songs, nil
}

func subsonicGetSimilarSongs(c *gin.Context) {
	seed, ok := wantedSeed(c)
	if !ok {
		return
	}
	matches, err := findSimilarSongs(c.Request.Context(), seed, wantedCount(c, 20), instrumentalFilter(c.Query("vocal_mode")))
	if err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, err.Error()))
		return
	}
	songs, err := getSongsByIDs(matchIDs(matches))
	if err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, "Database error fetching song details."))
		return
	}
	subsonicRespond(c, newSubsonicResponse(&SubsonicSimilarSongs{Songs: songs}))
}

func subsonicGetSongPath(c *gin.Context) {
	startId := c.Query("startId")
	endId := c.Query("endId")

	if startId == "" || endId == "" {
		subsonicRespond(c, newSubsonicErrorResponse(10, "Parameters 'startId' and 'endId' are required."))
		return
	}

	matches, err := findSongPath(c.Request.Context(), startId, endId, 0, instrumentalFilter(c.Query("vocal_mode")))
	if err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, err.Error()))
		return
	}
	songs, err := getSongsByIDs(matchIDs(matches))
	if err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, "Database error fetching song details for path."))
		return
	}

	response := newSubsonicResponse(&SubsonicDirectory{
		Name:      "Song Path",
		SongCount: len(songs),
		Songs:     songs,
	})
	subsonicRespond(c, response)
}

func subsonicGetSonicFingerprint(c *gin.Context) {
	user := c.MustGet("user").(User)

	password, takeBack, err := lendCoreLogin(user)
	if err != nil {
		log.Printf("Error preparing the sonic fingerprint login: %v", err)
		subsonicRespond(c, newSubsonicErrorResponse(0, "Could not prepare the Sonic Fingerprint."))
		return
	}
	defer takeBack()

	body, err := checkCoreAnswer(audioMuseClient.GetSonicFingerprint(c.Request.Context(), user.Username, password, instrumentalFilter(c.Query("vocal_mode"))))
	if err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, err.Error()))
		return
	}

	var fingerprintTracks []struct {
		ItemID string `json:"item_id"`
	}
	if err := json.Unmarshal(body, &fingerprintTracks); err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, "Failed to parse sonic fingerprint from AudioMuse-AI Core."))
		return
	}

	var songIDs []string
	for _, track := range fingerprintTracks {
		songIDs = append(songIDs, track.ItemID)
	}

	songs, err := getSongsByIDs(songIDs)
	if err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, "Database error fetching song details for fingerprint."))
		return
	}

	response := newSubsonicResponse(&SubsonicDirectory{
		Name:      "Sonic Fingerprint",
		SongCount: len(songs),
		Songs:     songs,
	})
	subsonicRespond(c, response)
}
