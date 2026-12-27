package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// AudioMuseClient is the centralized client for all AudioMuse-AI API calls.
// It handles URL resolution, authentication token management, HTTP client lifecycle,
// and consistent 401 error handling across all endpoints.
type AudioMuseClient struct {
	db           *sql.DB
	httpClient   *http.Client
	uploadClient *http.Client
}

const (
	coreServerConfigKey  = "audiomuse_ai_server_name"
	recordingCoreTimeout = 3 * time.Minute
)

// ErrAudioMuse401 is returned by Get and Post when AudioMuse-AI responds with 401.
// Callers should handle this by returning a 503 or appropriate error response.
var ErrAudioMuse401 = errors.New("audiomuse-ai: authentication failed (401)")

// NewAudioMuseClient creates a new AudioMuse-AI client with a single HTTP client
// (30-second timeout for all calls).
func NewAudioMuseClient(db *sql.DB) *AudioMuseClient {
	return &AudioMuseClient{
		db: db,
		httpClient: &http.Client{
			Timeout: 30 * time.Second,
		},
		uploadClient: &http.Client{
			Timeout: recordingCoreTimeout,
		},
	}
}

// baseURL resolves the AudioMuse-AI base URL from environment variables or database config.
// Priority: env AUDIOMUSE_AI_CORE_URL > env AUDIO_MUSE_AI_URL > DB key "audiomuse_ai_core_url"
// Always trims trailing slash. Returns error if no URL is configured.
func (cl *AudioMuseClient) baseURL() (string, error) {
	// Check first env var (from audiomuse_admin_handlers.go's getAudioMuseURL)
	if url, ok := os.LookupEnv("AUDIOMUSE_AI_CORE_URL"); ok && url != "" {
		log.Printf("Using AudioMuse-AI URL from AUDIOMUSE_AI_CORE_URL env var")
		return strings.TrimSuffix(url, "/"), nil
	}

	// Check second env var (from map_handlers.go, alchemy_handlers.go, cleaning_handlers.go)
	if url, ok := os.LookupEnv("AUDIO_MUSE_AI_URL"); ok && url != "" {
		log.Printf("Using AudioMuse-AI URL from AUDIO_MUSE_AI_URL env var")
		return strings.TrimSuffix(url, "/"), nil
	}

	// Fall back to database config
	url, err := GetConfig(cl.db, "audiomuse_ai_core_url")
	if err == sql.ErrNoRows {
		return "", errors.New("AudioMuse-AI Core URL not configured (set AUDIOMUSE_AI_CORE_URL or AUDIO_MUSE_AI_URL env var, or 'audiomuse_ai_core_url' in database config)")
	}
	if err != nil {
		return "", err
	}
	if url == "" {
		return "", errors.New("AudioMuse-AI Core URL is empty")
	}

	log.Printf("Using AudioMuse-AI URL from database config")
	return strings.TrimSuffix(url, "/"), nil
}

func (cl *AudioMuseClient) serverName() (string, error) {
	for _, key := range []string{"AUDIOMUSE_AI_SERVER", "AUDIOMUSE_AI_SMART_FADE_SERVER"} {
		if name := strings.TrimSpace(os.Getenv(key)); name != "" {
			return name, nil
		}
	}
	name, err := GetConfig(cl.db, coreServerConfigKey)
	if err == sql.ErrNoRows {
		return "", nil
	}
	return strings.TrimSpace(name), err
}

func (cl *AudioMuseClient) requestURL(path string, queryParams url.Values) (string, error) {
	baseURL, err := cl.baseURL()
	if err != nil {
		return "", err
	}
	query := url.Values{}
	for key, values := range queryParams {
		query[key] = values
	}
	server, err := cl.serverName()
	if err != nil {
		log.Printf("Error reading the AudioMuse-AI server name: %v", err)
	}
	if server != "" {
		query.Set("server", server)
	}
	if len(query) == 0 {
		return baseURL + path, nil
	}
	return baseURL + path + "?" + query.Encode(), nil
}

// token resolves the AudioMuse-AI API token from environment variables or database config.
// Priority: env AUDIO_MUSE_AI_TOKEN > DB key "audiomuse_ai_api_token"
// Returns ("", nil) if no token is configured — that is not an error.
func (cl *AudioMuseClient) token() (string, error) {
	// Check environment variable
	if token, ok := os.LookupEnv("AUDIO_MUSE_AI_TOKEN"); ok && token != "" {
		log.Printf("Using AudioMuse-AI API token from AUDIO_MUSE_AI_TOKEN env var")
		return token, nil
	}

	// Fall back to database config
	token, err := GetConfig(cl.db, "audiomuse_ai_api_token")
	if err == sql.ErrNoRows {
		// Not configured; return empty string, not an error
		return "", nil
	}
	if err != nil {
		return "", err
	}

	if token != "" {
		log.Printf("Using AudioMuse-AI API token from database config")
	}
	return token, nil
}

// buildRequest creates an HTTP request to AudioMuse-AI with the Authorization header attached.
func (cl *AudioMuseClient) buildRequest(ctx context.Context, method, targetURL string, body io.Reader) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, targetURL, body)
	if err != nil {
		return nil, err
	}

	// Set Content-Type for POST/PUT requests with body
	if (method == "POST" || method == "PUT") && body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	// Attach authorization if a token is configured
	token, err := cl.token()
	if err != nil {
		log.Printf("Error retrieving AudioMuse-AI token: %v", err)
		return nil, err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}

	return req, nil
}

// Get performs a GET request to the given path with optional query parameters.
// Returns (body, statusCode, error). On 401 from AudioMuse-AI, returns ErrAudioMuse401.
func (cl *AudioMuseClient) Get(ctx context.Context, path string, queryParams url.Values) ([]byte, int, error) {
	fullURL, err := cl.requestURL(path, queryParams)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to resolve AudioMuse-AI base URL: %v", err)
	}

	req, err := cl.buildRequest(ctx, "GET", fullURL, nil)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to build request: %v", err)
	}

	resp, err := cl.httpClient.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to contact AudioMuse-AI: %v", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, resp.StatusCode, fmt.Errorf("failed to read response: %v", err)
	}

	// Translate 401 to a sentinel error
	if resp.StatusCode == http.StatusUnauthorized {
		return body, resp.StatusCode, ErrAudioMuse401
	}

	return body, resp.StatusCode, nil
}

// Post performs a POST request with the given body.
// Returns (body, statusCode, error). On 401 from AudioMuse-AI, returns ErrAudioMuse401.
func (cl *AudioMuseClient) Post(ctx context.Context, path string, body io.Reader) ([]byte, int, error) {
	return cl.post(ctx, cl.httpClient, path, "", -1, body)
}

func (cl *AudioMuseClient) PostUpload(ctx context.Context, path, contentType string, length int64, body io.Reader) ([]byte, int, error) {
	return cl.post(ctx, cl.uploadClient, path, contentType, length, body)
}

func (cl *AudioMuseClient) post(ctx context.Context, client *http.Client, path, contentType string, length int64, body io.Reader) ([]byte, int, error) {
	fullURL, err := cl.requestURL(path, nil)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to resolve AudioMuse-AI base URL: %v", err)
	}

	req, err := cl.buildRequest(ctx, "POST", fullURL, body)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to build request: %v", err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if length > 0 {
		req.ContentLength = length
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to contact AudioMuse-AI: %v", err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, resp.StatusCode, fmt.Errorf("failed to read response: %v", err)
	}

	// Translate 401 to a sentinel error
	if resp.StatusCode == http.StatusUnauthorized {
		return respBody, resp.StatusCode, ErrAudioMuse401
	}

	return respBody, resp.StatusCode, nil
}

// ProxyGin forwards the current gin request to AudioMuse-AI and writes the response back.
// This is a full pass-through proxy that copies Content-Type and Accept headers from the
// incoming request. On 401 from AudioMuse-AI, writes HTTP 503 with an error message and
// returns immediately (never proxies the 401 to the frontend).
// When response headers are requested, successful responses are streamed with those headers.
func (cl *AudioMuseClient) ProxyGin(c *gin.Context, method, path string, responseHeaders ...string) {
	fullURL, err := cl.requestURL(path, c.Request.URL.Query())
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	req, err := cl.buildRequest(c.Request.Context(), method, fullURL, c.Request.Body)
	if err != nil {
		log.Printf("Error creating request to AudioMuse-AI: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to create request"})
		return
	}

	// Copy Content-Type and Accept headers from the incoming request (only if present)
	if contentType := c.GetHeader("Content-Type"); contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	if accept := c.GetHeader("Accept"); accept != "" {
		req.Header.Set("Accept", accept)
	}
	if c.Request.ContentLength > 0 {
		req.ContentLength = c.Request.ContentLength
	}
	if slices.Contains(responseHeaders, "Content-Encoding") {
		req.Header.Set("Accept-Encoding", c.GetHeader("Accept-Encoding"))
	}

	resp, err := cl.httpClient.Do(req)
	if err != nil {
		log.Printf("Error calling AudioMuse-AI: %v", err)
		c.JSON(http.StatusBadGateway, gin.H{"error": "Failed to contact AudioMuse-AI Core"})
		return
	}
	defer resp.Body.Close()

	if len(responseHeaders) > 0 && resp.StatusCode == http.StatusOK {
		c.Header("Content-Type", resp.Header.Get("Content-Type"))
		for _, name := range responseHeaders {
			if value := resp.Header.Get(name); value != "" {
				c.Header(name, value)
			}
		}
		if _, err := io.Copy(c.Writer, resp.Body); err != nil {
			log.Printf("Error streaming AudioMuse-AI response: %v", err)
		}
		return
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		log.Printf("Error reading response from AudioMuse-AI: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to read response from AudioMuse-AI Core"})
		return
	}

	// CRITICAL: Do NOT proxy 401 errors from AudioMuse-AI back to frontend
	// A 401 from AudioMuse-AI (third-party service) does NOT mean the user's session is invalid
	if resp.StatusCode == http.StatusUnauthorized {
		log.Printf("AudioMuse-AI returned 401 - API token likely not configured or invalid")
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "AudioMuse-AI authentication failed. Please configure API token in Admin settings."})
		return
	}

	if encoding := resp.Header.Get("Content-Encoding"); encoding != "" {
		c.Header("Content-Encoding", encoding)
	}
	// Pass through the response with all original headers
	c.Data(resp.StatusCode, resp.Header.Get("Content-Type"), body)
}

// GetSongPath finds a path between two songs.
func (cl *AudioMuseClient) GetSongPath(ctx context.Context, startSongID, endSongID string) ([]byte, int, error) {
	params := url.Values{
		"start_song_id": []string{startSongID},
		"end_song_id":   []string{endSongID},
	}
	return cl.Get(ctx, "/api/find_path", params)
}

// GetSonicFingerprint generates a sonic fingerprint.
func (cl *AudioMuseClient) GetSonicFingerprint(ctx context.Context) ([]byte, int, error) {
	return cl.Get(ctx, "/api/sonic_fingerprint/generate", nil)
}

// ClapSearch performs a CLAP-based text search for songs.
func (cl *AudioMuseClient) ClapSearch(ctx context.Context, body io.Reader) ([]byte, int, error) {
	return cl.Post(ctx, "/api/clap/search", body)
}

// ClapTopQueries retrieves the top CLAP queries.
func (cl *AudioMuseClient) ClapTopQueries(ctx context.Context) ([]byte, int, error) {
	return cl.Get(ctx, "/api/clap/top_queries", nil)
}

// GetVoyagerSearchTracks searches tracks for the map UI's autocomplete.
func (cl *AudioMuseClient) GetVoyagerSearchTracks(ctx context.Context, queryParams url.Values) ([]byte, int, error) {
	// AudioMuse-AI Core registers voyager_bp without a url_prefix, so the real
	// endpoint is /api/search_tracks (not /api/voyager/search_tracks).
	return cl.Get(ctx, "/api/search_tracks", queryParams)
}

// Alchemy performs alchemy operations on tracks/artists.
func (cl *AudioMuseClient) Alchemy(ctx context.Context, body io.Reader) ([]byte, int, error) {
	return cl.Post(ctx, "/api/alchemy", body)
}

// CleaningStart initiates a cleaning operation.
func (cl *AudioMuseClient) CleaningStart(ctx context.Context) ([]byte, int, error) {
	return cl.Post(ctx, "/api/cleaning/start", nil)
}

// GetSimilarArtists returns artists similar to a given artist.
func (cl *AudioMuseClient) GetSimilarArtists(ctx context.Context, artist, n string) ([]byte, int, error) {
	params := url.Values{
		"artist": []string{artist},
		"n":      []string{n},
	}
	return cl.Get(ctx, "/api/similar_artists", params)
}

// StartAnalysis initiates a sonic analysis operation.
func (cl *AudioMuseClient) StartAnalysis(ctx context.Context) ([]byte, int, error) {
	return cl.Post(ctx, "/api/analysis/start", nil)
}

// CancelAnalysis cancels an analysis task.
func (cl *AudioMuseClient) CancelAnalysis(ctx context.Context, taskID string) ([]byte, int, error) {
	return cl.Post(ctx, fmt.Sprintf("/api/cancel/%s", taskID), nil)
}

// GetAnalysisStatus returns the status of the last analysis task.
func (cl *AudioMuseClient) GetAnalysisStatus(ctx context.Context) ([]byte, int, error) {
	return cl.Get(ctx, "/api/last_task", nil)
}

// StartClustering initiates a clustering operation.
func (cl *AudioMuseClient) StartClustering(ctx context.Context) ([]byte, int, error) {
	return cl.Post(ctx, "/api/clustering/start", nil)
}

// SemanticSearch performs a semantic text search for songs.
func (cl *AudioMuseClient) SemanticSearch(ctx context.Context, body io.Reader) ([]byte, int, error) {
	return cl.Post(ctx, "/api/lyrics/search/text", body)
}
