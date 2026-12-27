package main

import (
	"database/sql"
	"encoding/hex"
	"strings"
)

func hasOneUser(db *sql.DB) (bool, error) {
	var users int
	err := db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&users)
	return users <= 1, err
}

func heardAlbumsQuery(db *sql.DB, userID int) (string, []interface{}, error) {
	alone, err := hasOneUser(db)
	if err != nil {
		return "", nil, err
	}
	plays := `SELECT song_id, COUNT(*) AS plays, MAX(played_at) AS last_play FROM play_history WHERE user_id = ? GROUP BY song_id`
	args := []interface{}{userID}
	if alone {
		plays = `SELECT id AS song_id, play_count AS plays, COALESCE(last_played, '') AS last_play FROM songs WHERE play_count > 0`
		args = nil
	}
	return `(SELECT CASE WHEN TRIM(COALESCE(s.album_path, '')) != '' THEN TRIM(s.album_path) || '|||' || TRIM(s.album) ELSE TRIM(s.album) END AS heard_key,
			SUM(p.plays) AS heard_plays, MAX(p.last_play) AS heard_last
		FROM (` + plays + `) p JOIN songs s ON s.id = p.song_id
		WHERE s.cancelled = 0 GROUP BY heard_key)`, args, nil
}

func showOwnLastPlayed(db *sql.DB, userID int, songs []SubsonicSong) error {
	alone, err := hasOneUser(db)
	if err != nil || alone || len(songs) == 0 {
		return err
	}
	args := []interface{}{userID}
	for _, song := range songs {
		args = append(args, song.ID)
	}
	rows, err := db.Query(`SELECT song_id, MAX(played_at) FROM play_history WHERE user_id = ? AND song_id IN (?`+
		strings.Repeat(",?", len(songs)-1)+`) GROUP BY song_id`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	last := map[string]string{}
	for rows.Next() {
		var id, playedAt string
		if err := rows.Scan(&id, &playedAt); err != nil {
			return err
		}
		last[id] = playedAt
	}
	for i := range songs {
		songs[i].LastPlayed = last[songs[i].ID]
	}
	return rows.Err()
}

func lendCoreLogin(user User) (string, func(), error) {
	password, err := generateSecureApiKey()
	if err != nil {
		return "", nil, err
	}
	credential := "enc:" + hex.EncodeToString([]byte(password))
	authCacheStore(user.Username, credential, User{ID: user.ID, Username: user.Username})
	return password, func() { authCacheForget(user.Username, credential) }, nil
}
