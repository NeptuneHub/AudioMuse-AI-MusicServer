package main

import (
	"database/sql"
	"encoding/xml"
	"log"
	"strconv"

	"github.com/gin-gonic/gin"
)

const maxSonicSongs = 500

type SonicMatch struct {
	Entry      SubsonicSong `json:"entry"`
	Similarity float64      `json:"similarity"`
}

type SonicMatches []SonicMatch

func (m SonicMatch) MarshalXML(e *xml.Encoder, start xml.StartElement) error {
	start.Name = xml.Name{Local: "sonicMatch"}
	start.Attr = []xml.Attr{{Name: xml.Name{Local: "similarity"}, Value: strconv.FormatFloat(m.Similarity, 'f', -1, 64)}}
	if err := e.EncodeToken(start); err != nil {
		return err
	}
	if err := e.EncodeElement(m.Entry, xml.StartElement{Name: xml.Name{Local: "entry"}}); err != nil {
		return err
	}
	return e.EncodeToken(start.End())
}

func wantedCount(c *gin.Context, fallback int) int {
	count, err := strconv.Atoi(c.Query("count"))
	if err != nil || count < 1 {
		count = fallback
	}
	return min(count, maxSonicSongs)
}

func wantedSeed(c *gin.Context) (string, bool) {
	id := c.Query("id")
	if id == "" {
		subsonicRespond(c, newSubsonicErrorResponse(10, "Parameter 'id' is required."))
		return "", false
	}
	seed, err := similarSongsSeed(db, id)
	if err == sql.ErrNoRows {
		subsonicRespond(c, newSubsonicErrorResponse(70, "Song not found."))
		return "", false
	}
	if err != nil {
		log.Printf("Error looking up %s for similar songs: %v", id, err)
		subsonicRespond(c, newSubsonicErrorResponse(0, "Database error fetching song details."))
		return "", false
	}
	return seed, true
}

func respondSonicMatches(c *gin.Context, matches []songMatch, err error) {
	if err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, err.Error()))
		return
	}
	songs, err := getSongsByIDs(matchIDs(matches))
	if err != nil {
		subsonicRespond(c, newSubsonicErrorResponse(0, "Database error fetching song details."))
		return
	}
	similarity := make(map[string]float64, len(matches))
	for _, match := range matches {
		similarity[match.ID] = match.Similarity
	}
	answer := make(SonicMatches, len(songs))
	for i, song := range songs {
		answer[i] = SonicMatch{Entry: song, Similarity: similarity[song.ID]}
	}
	subsonicRespond(c, newSubsonicResponse(answer))
}

func subsonicGetSonicSimilarTracks(c *gin.Context) {
	seed, ok := wantedSeed(c)
	if !ok {
		return
	}
	matches, err := findSimilarSongs(c.Request.Context(), seed, wantedCount(c, 10), instrumentalFilter(c.Query("vocal_mode")))
	respondSonicMatches(c, matches, err)
}

func subsonicFindSonicPath(c *gin.Context) {
	startID, endID := c.Query("startSongId"), c.Query("endSongId")
	if startID == "" || endID == "" {
		subsonicRespond(c, newSubsonicErrorResponse(10, "Parameters 'startSongId' and 'endSongId' are required."))
		return
	}
	matches, err := findSongPath(c.Request.Context(), startID, endID, max(2, wantedCount(c, 25)), instrumentalFilter(c.Query("vocal_mode")))
	respondSonicMatches(c, matches, err)
}
